-- Secure driver earnings, wallet and admin-approved withdrawals.
create table public.driver_wallets (
 id uuid primary key default gen_random_uuid(),
 owner_user_id uuid not null unique references auth.users(id) on delete restrict,
 available_xof bigint not null default 0 check(available_xof>=0),
 reserved_xof bigint not null default 0 check(reserved_xof>=0),
 currency text not null default 'XOF' check(currency='XOF'),
 created_at timestamptz not null default now(),updated_at timestamptz not null default now()
);
create table public.driver_wallet_transactions (
 id uuid primary key default gen_random_uuid(),
 wallet_id uuid not null references public.driver_wallets(id) on delete restrict,
 driver_user_id uuid not null references auth.users(id) on delete restrict,
 mission_id uuid references public.delivery_missions(id) on delete restrict,
 withdrawal_id uuid,
 transaction_type text not null check(transaction_type in ('earning','withdrawal_requested','withdrawal_rejected','withdrawal_paid')),
 gross_delivery_fee_xof integer,commission_percent numeric(5,2),commission_xof integer,
 amount_xof bigint not null check(amount_xof<>0),
 available_after_xof bigint not null,reserved_after_xof bigint not null,
 metadata jsonb not null default '{}'::jsonb,created_at timestamptz not null default now()
);
create unique index driver_wallet_transactions_mission_earning_uidx on public.driver_wallet_transactions(mission_id) where transaction_type='earning';
create index driver_wallet_transactions_driver_created_idx on public.driver_wallet_transactions(driver_user_id,created_at desc);
create table public.driver_withdrawal_requests (
 id uuid primary key default gen_random_uuid(),
 wallet_id uuid not null references public.driver_wallets(id) on delete restrict,
 driver_user_id uuid not null references auth.users(id) on delete restrict,
 amount_xof bigint not null check(amount_xof>0),currency text not null default 'XOF' check(currency='XOF'),
 status text not null default 'pending_authorization' check(status in ('pending_authorization','approved','rejected','paid')),
 requested_at timestamptz not null default now(),reviewed_by uuid references auth.users(id),reviewed_at timestamptz,
 review_reason text,payout_reference text,paid_at timestamptz,created_at timestamptz not null default now(),updated_at timestamptz not null default now(),
 check(status<>'rejected' or coalesce(trim(review_reason),'')<>'')
);
create index driver_withdrawal_requests_status_created_idx on public.driver_withdrawal_requests(status,requested_at desc);
create index driver_withdrawal_requests_driver_created_idx on public.driver_withdrawal_requests(driver_user_id,requested_at desc);
alter table public.driver_wallets enable row level security;
alter table public.driver_wallet_transactions enable row level security;
alter table public.driver_withdrawal_requests enable row level security;
create policy driver_wallets_select_owner_or_admin on public.driver_wallets for select to authenticated using(owner_user_id=(select auth.uid()) or private.is_admin());
create policy driver_wallet_transactions_select_owner_or_admin on public.driver_wallet_transactions for select to authenticated using(driver_user_id=(select auth.uid()) or private.is_admin());
create policy driver_withdrawals_select_owner_or_admin on public.driver_withdrawal_requests for select to authenticated using(driver_user_id=(select auth.uid()) or private.is_admin());
revoke all on public.driver_wallets,public.driver_wallet_transactions,public.driver_withdrawal_requests from anon,public;
grant select on public.driver_wallets,public.driver_wallet_transactions,public.driver_withdrawal_requests to authenticated;

create or replace function public.driver_wallet_credit_completed_mission()
returns trigger language plpgsql security definer set search_path='' as $$
declare r public.delivery_requests%rowtype; fee integer; pct numeric(5,2); base text; commission integer; net integer; wid uuid; balance bigint;
begin
 if new.status<>'completed' or old.status='completed' then return new; end if;
 select * into r from public.delivery_requests where id=new.request_id for share;
 if not found or r.assigned_driver_user_id<>new.driver_user_id or not r.fee_locked or r.accepted_fee_xof is null or r.accepted_fee_xof<=0 or r.order_id is null then return new; end if;
 if not exists(select 1 from public.coligo_payment_orders p where p.order_id=r.order_id and p.status='paid' and p.paid_at is not null and p.currency='XOF' and p.delivery_fee_xof=r.accepted_fee_xof) then return new; end if;
 select coalesce(coligo_commission_percent,20),coalesce(commission_base,'delivery_fee_only') into pct,base from public.coligo_finance_config where id='default';
 if pct is null then pct:=20; end if;
 if base is distinct from 'delivery_fee_only' then raise exception 'invalid_driver_commission_base'; end if;
 if pct<0 or pct>100 then raise exception 'invalid_driver_commission_configuration'; end if;
 fee:=r.accepted_fee_xof; commission:=round(fee*pct/100.0)::integer; net:=fee-commission;
 insert into public.driver_wallets(owner_user_id) values(new.driver_user_id) on conflict(owner_user_id) do update set updated_at=now() returning id into wid;
 if exists(select 1 from public.driver_wallet_transactions where mission_id=new.id and transaction_type='earning') then return new; end if;
 update public.driver_wallets set available_xof=available_xof+net,updated_at=now() where id=wid returning available_xof into balance;
 insert into public.driver_wallet_transactions(wallet_id,driver_user_id,mission_id,transaction_type,gross_delivery_fee_xof,commission_percent,commission_xof,amount_xof,available_after_xof,reserved_after_xof,metadata)
 select wid,new.driver_user_id,new.id,'earning',fee,pct,commission,net,balance,w.reserved_xof,jsonb_build_object('order_id',r.order_id,'payment_verified',true,'currency','XOF') from public.driver_wallets w where w.id=wid;
 insert into public.user_notifications(user_id,event_key,title,body,deep_link) values(new.driver_user_id,'driver-wallet:earning:'||new.id,'Gain crédité','Votre livraison est terminée. Votre gain net a été ajouté à votre portefeuille.','/livreur/#retraits') on conflict do nothing;
 return new;
end; $$;
create trigger driver_wallet_credit_after_mission_completed after update of status on public.delivery_missions for each row execute function public.driver_wallet_credit_completed_mission();

create or replace function public.request_driver_withdrawal(p_amount_xof bigint) returns uuid language plpgsql security definer set search_path='' as $$
declare uid uuid:=auth.uid(); w public.driver_wallets%rowtype; wid uuid; rid uuid; av bigint; res bigint;
begin
 if uid is null then raise exception 'not_authenticated'; end if;
 if not private.has_role(uid,'livreur'::public.app_role) then raise exception 'driver_role_required'; end if;
 if not exists(select 1 from public.driver_profiles where user_id=uid and status='approved') then raise exception 'driver_profile_not_approved'; end if;
 if p_amount_xof is null or p_amount_xof<=0 then raise exception 'invalid_amount'; end if;
 select * into w from public.driver_wallets where owner_user_id=uid for update;
 if not found then raise exception 'driver_wallet_not_found'; end if;
 if w.available_xof<p_amount_xof then raise exception 'insufficient_available_balance'; end if;
 update public.driver_wallets set available_xof=available_xof-p_amount_xof,reserved_xof=reserved_xof+p_amount_xof,updated_at=now() where id=w.id returning available_xof,reserved_xof into av,res;
 insert into public.driver_withdrawal_requests(wallet_id,driver_user_id,amount_xof) values(w.id,uid,p_amount_xof) returning id into rid;
 insert into public.driver_wallet_transactions(wallet_id,driver_user_id,withdrawal_id,transaction_type,amount_xof,available_after_xof,reserved_after_xof,metadata) values(w.id,uid,rid,'withdrawal_requested',-p_amount_xof,av,res,jsonb_build_object('status','pending_authorization'));
 perform private.audit('driver.withdrawal.requested','driver_withdrawal_request',rid::text,null,null,jsonb_build_object('amount_xof',p_amount_xof,'driver_user_id',uid));
 return rid;
end; $$;

create or replace function public.admin_review_driver_withdrawal(p_withdrawal_id uuid,p_decision text,p_reason text default null) returns void language plpgsql security definer set search_path='' as $$
declare admin_id uuid:=auth.uid(); r public.driver_withdrawal_requests%rowtype; av bigint; res bigint;
begin
 if not private.is_admin() then raise exception 'not_authorized'; end if;
 if p_decision not in ('approved','rejected') then raise exception 'invalid_decision'; end if;
 select * into r from public.driver_withdrawal_requests where id=p_withdrawal_id for update;
 if not found then raise exception 'withdrawal_not_found'; end if;
 if r.status<>'pending_authorization' then raise exception 'invalid_status_transition'; end if;
 if r.driver_user_id=admin_id then raise exception 'self_approval_forbidden'; end if;
 if p_decision='rejected' and coalesce(trim(p_reason),'')='' then raise exception 'rejection_reason_required'; end if;
 if p_decision='rejected' then
  update public.driver_wallets set reserved_xof=reserved_xof-r.amount_xof,available_xof=available_xof+r.amount_xof,updated_at=now() where id=r.wallet_id and reserved_xof>=r.amount_xof returning available_xof,reserved_xof into av,res;
  if not found then raise exception 'reserved_balance_inconsistent'; end if;
  update public.driver_withdrawal_requests set status='rejected',reviewed_by=admin_id,reviewed_at=now(),review_reason=p_reason,updated_at=now() where id=r.id;
  insert into public.driver_wallet_transactions(wallet_id,driver_user_id,withdrawal_id,transaction_type,amount_xof,available_after_xof,reserved_after_xof,metadata) values(r.wallet_id,r.driver_user_id,r.id,'withdrawal_rejected',r.amount_xof,av,res,jsonb_build_object('reason',p_reason));
  perform private.audit('driver.withdrawal.rejected','driver_withdrawal_request',r.id::text,p_reason,to_jsonb(r),jsonb_build_object('status','rejected'));
 else
  update public.driver_withdrawal_requests set status='approved',reviewed_by=admin_id,reviewed_at=now(),review_reason=null,updated_at=now() where id=r.id;
  perform private.audit('driver.withdrawal.approved','driver_withdrawal_request',r.id::text,null,to_jsonb(r),jsonb_build_object('status','approved'));
 end if;
end; $$;

create or replace function public.admin_mark_driver_withdrawal_paid(p_withdrawal_id uuid,p_payout_reference text) returns void language plpgsql security definer set search_path='' as $$
declare admin_id uuid:=auth.uid(); r public.driver_withdrawal_requests%rowtype; av bigint; res bigint;
begin
 if not private.is_admin() then raise exception 'not_authorized'; end if;
 if coalesce(trim(p_payout_reference),'')='' then raise exception 'payout_reference_required'; end if;
 select * into r from public.driver_withdrawal_requests where id=p_withdrawal_id for update;
 if not found then raise exception 'withdrawal_not_found'; end if;
 if r.status<>'approved' then raise exception 'withdrawal_must_be_approved_first'; end if;
 update public.driver_wallets set reserved_xof=reserved_xof-r.amount_xof,updated_at=now() where id=r.wallet_id and reserved_xof>=r.amount_xof returning available_xof,reserved_xof into av,res;
 if not found then raise exception 'reserved_balance_inconsistent'; end if;
 update public.driver_withdrawal_requests set status='paid',payout_reference=trim(p_payout_reference),paid_at=now(),updated_at=now() where id=r.id;
 insert into public.driver_wallet_transactions(wallet_id,driver_user_id,withdrawal_id,transaction_type,amount_xof,available_after_xof,reserved_after_xof,metadata) values(r.wallet_id,r.driver_user_id,r.id,'withdrawal_paid',-r.amount_xof,av,res,jsonb_build_object('payout_reference',trim(p_payout_reference)));
 perform private.audit('driver.withdrawal.paid','driver_withdrawal_request',r.id::text,null,to_jsonb(r),jsonb_build_object('status','paid','payout_reference',trim(p_payout_reference)));
end; $$;

revoke all on function public.driver_wallet_credit_completed_mission() from public,anon,authenticated;
revoke all on function public.request_driver_withdrawal(bigint) from public,anon;
revoke all on function public.admin_review_driver_withdrawal(uuid,text,text) from public,anon;
revoke all on function public.admin_mark_driver_withdrawal_paid(uuid,text) from public,anon;
grant execute on function public.request_driver_withdrawal(bigint) to authenticated;
grant execute on function public.admin_review_driver_withdrawal(uuid,text,text) to authenticated;
grant execute on function public.admin_mark_driver_withdrawal_paid(uuid,text) to authenticated;
