create table if not exists public.coligo_commission_withdrawals (
  id uuid primary key default gen_random_uuid(),
  requested_by uuid not null references auth.users(id) on delete restrict,
  amount_xof integer not null check (amount_xof > 0),
  currency text not null default 'XOF' check (currency = 'XOF'),
  payout_phone text not null check (payout_phone ~ '^\+?[0-9]{8,15}$'),
  payout_method text not null default 'mobile_money' check (payout_method = 'mobile_money'),
  status text not null default 'pending_authorization'
    check (status in ('pending_authorization','approved','rejected','payout_processing','paid','payout_failed')),
  requested_at timestamptz not null default now(),
  reviewed_by uuid references auth.users(id) on delete restrict,
  reviewed_at timestamptz,
  review_reason text,
  payout_reference text,
  paid_at timestamptz,
  failed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists coligo_commission_withdrawals_requested_at_idx
  on public.coligo_commission_withdrawals (requested_at desc);
create index if not exists coligo_commission_withdrawals_status_idx
  on public.coligo_commission_withdrawals (status);

alter table public.coligo_commission_withdrawals enable row level security;
revoke all on public.coligo_commission_withdrawals from anon, authenticated;
grant usage on schema public to authenticated;

create or replace function public.admin_get_coligo_commission_wallet()
returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_earned bigint;
  v_reserved bigint;
  v_paid_out bigint;
  v_commissions jsonb;
  v_withdrawals jsonb;
begin
  if not private.is_admin() then raise exception 'not_authorized'; end if;
  select coalesce(sum(p.coligo_commission_amount_xof),0)::bigint into v_earned
  from public.coligo_payment_orders p
  where p.status='paid' and p.paid_at is not null
    and p.coligo_commission_base='delivery_fee_only'
    and p.coligo_commission_amount_xof > 0;
  select coalesce(sum(w.amount_xof),0)::bigint into v_reserved
  from public.coligo_commission_withdrawals w
  where w.status in ('pending_authorization','approved','payout_processing');
  select coalesce(sum(w.amount_xof),0)::bigint into v_paid_out
  from public.coligo_commission_withdrawals w where w.status='paid';
  select coalesce(jsonb_agg(x.item order by x.paid_at desc),'[]'::jsonb) into v_commissions
  from (
    select jsonb_build_object('id',p.id,'reference',p.reference,
      'delivery_fee_xof',p.delivery_fee_xof,'commission_percent',p.coligo_commission_percent,
      'commission_xof',p.coligo_commission_amount_xof,'paid_at',p.paid_at) as item,p.paid_at
    from public.coligo_payment_orders p
    where p.status='paid' and p.paid_at is not null
      and p.coligo_commission_base='delivery_fee_only' and p.coligo_commission_amount_xof > 0
    order by p.paid_at desc limit 100
  ) x;
  select coalesce(jsonb_agg(x.item order by x.requested_at desc),'[]'::jsonb) into v_withdrawals
  from (
    select jsonb_build_object('id',w.id,'amount_xof',w.amount_xof,'currency',w.currency,
      'payout_phone',w.payout_phone,'status',w.status,'requested_at',w.requested_at,
      'review_reason',w.review_reason,'payout_reference',w.payout_reference,'paid_at',w.paid_at) as item,
      w.requested_at
    from public.coligo_commission_withdrawals w
    order by w.requested_at desc limit 100
  ) x;
  return jsonb_build_object('earned_total_xof',v_earned,'reserved_xof',v_reserved,
    'paid_out_xof',v_paid_out,'available_xof',greatest(v_earned-v_reserved-v_paid_out,0),
    'commissions',v_commissions,'withdrawals',v_withdrawals);
end;
$function$;

create or replace function public.admin_request_coligo_commission_withdrawal(p_amount_xof integer,p_payout_phone text)
returns uuid language plpgsql security definer set search_path to ''
as $function$
declare
  v_admin uuid := auth.uid();
  v_phone text := regexp_replace(coalesce(p_payout_phone,''),'[[:space:]().-]','','g');
  v_earned bigint;
  v_reserved bigint;
  v_paid_out bigint;
  v_id uuid;
begin
  if not private.is_admin() then raise exception 'not_authorized'; end if;
  if p_amount_xof is null or p_amount_xof <= 0 then raise exception 'invalid_amount'; end if;
  if v_phone !~ '^\+?[0-9]{8,15}$' then raise exception 'invalid_payout_phone'; end if;
  select coalesce(sum(p.coligo_commission_amount_xof),0)::bigint into v_earned
  from public.coligo_payment_orders p
  where p.status='paid' and p.paid_at is not null
    and p.coligo_commission_base='delivery_fee_only' and p.coligo_commission_amount_xof > 0;
  select
    coalesce(sum(w.amount_xof) filter (where w.status in ('pending_authorization','approved','payout_processing')),0)::bigint,
    coalesce(sum(w.amount_xof) filter (where w.status='paid'),0)::bigint
  into v_reserved,v_paid_out from public.coligo_commission_withdrawals w;
  if p_amount_xof::bigint > v_earned-v_reserved-v_paid_out then
    raise exception 'insufficient_available_commission_balance';
  end if;
  insert into public.coligo_commission_withdrawals(requested_by,amount_xof,payout_phone)
  values(v_admin,p_amount_xof,v_phone) returning id into v_id;
  perform private.audit('coligo_commission_withdrawal.requested','coligo_commission_withdrawal',
    v_id::text,null,null,jsonb_build_object('amount_xof',p_amount_xof,'payout_phone',v_phone,'status','pending_authorization'));
  return v_id;
end;
$function$;

create or replace function public.admin_review_coligo_commission_withdrawal(
  p_withdrawal_id uuid,p_decision text,p_reason text default null)
returns void language plpgsql security definer set search_path to ''
as $function$
declare v_admin uuid := auth.uid(); v_req public.coligo_commission_withdrawals%rowtype;
begin
  if not private.is_admin() then raise exception 'not_authorized'; end if;
  if p_decision not in ('approved','rejected') then raise exception 'invalid_decision'; end if;
  select * into v_req from public.coligo_commission_withdrawals where id=p_withdrawal_id for update;
  if not found then raise exception 'withdrawal_not_found'; end if;
  if v_req.status <> 'pending_authorization' then raise exception 'invalid_status_transition'; end if;
  if v_req.requested_by=v_admin then raise exception 'self_approval_forbidden'; end if;
  if p_decision='rejected' and coalesce(btrim(p_reason),'')='' then raise exception 'rejection_reason_required'; end if;
  update public.coligo_commission_withdrawals
  set status=p_decision,reviewed_by=v_admin,reviewed_at=now(),
    review_reason=case when p_decision='rejected' then btrim(p_reason) else null end,updated_at=now()
  where id=v_req.id;
  perform private.audit('coligo_commission_withdrawal.'||p_decision,'coligo_commission_withdrawal',
    v_req.id::text,p_reason,to_jsonb(v_req),jsonb_build_object('status',p_decision,'reviewed_by',v_admin));
end;
$function$;

create or replace function public.admin_mark_coligo_commission_withdrawal_payout(
  p_withdrawal_id uuid,p_status text,p_reason text default null,p_payout_reference text default null)
returns void language plpgsql security definer set search_path to ''
as $function$
declare v_admin uuid := auth.uid(); v_req public.coligo_commission_withdrawals%rowtype;
begin
  if not private.is_admin() then raise exception 'not_authorized'; end if;
  if p_status not in ('payout_processing','paid','payout_failed') then raise exception 'invalid_status'; end if;
  select * into v_req from public.coligo_commission_withdrawals where id=p_withdrawal_id for update;
  if not found then raise exception 'withdrawal_not_found'; end if;
  if p_status='payout_processing' then
    if v_req.status <> 'approved' then raise exception 'invalid_status_transition'; end if;
    update public.coligo_commission_withdrawals
    set status='payout_processing',payout_reference=coalesce(nullif(btrim(p_payout_reference),''),payout_reference),updated_at=now()
    where id=v_req.id;
  elsif p_status='paid' then
    if v_req.status <> 'payout_processing' then raise exception 'invalid_status_transition'; end if;
    if coalesce(btrim(p_payout_reference),btrim(v_req.payout_reference),'')='' then raise exception 'payout_reference_required'; end if;
    update public.coligo_commission_withdrawals
    set status='paid',payout_reference=coalesce(nullif(btrim(p_payout_reference),''),payout_reference),paid_at=now(),updated_at=now()
    where id=v_req.id;
  else
    if v_req.status <> 'payout_processing' then raise exception 'invalid_status_transition'; end if;
    if coalesce(btrim(p_reason),'')='' then raise exception 'failure_reason_required'; end if;
    update public.coligo_commission_withdrawals
    set status='payout_failed',review_reason=btrim(p_reason),failed_at=now(),updated_at=now()
    where id=v_req.id;
  end if;
  perform private.audit('coligo_commission_withdrawal.'||p_status,'coligo_commission_withdrawal',
    v_req.id::text,p_reason,to_jsonb(v_req),
    jsonb_build_object('new_status',p_status,'payout_reference',coalesce(p_payout_reference,v_req.payout_reference)));
end;
$function$;

revoke all on function public.admin_get_coligo_commission_wallet() from public,anon;
revoke all on function public.admin_request_coligo_commission_withdrawal(integer,text) from public,anon;
revoke all on function public.admin_review_coligo_commission_withdrawal(uuid,text,text) from public,anon;
revoke all on function public.admin_mark_coligo_commission_withdrawal_payout(uuid,text,text,text) from public,anon;
grant execute on function public.admin_get_coligo_commission_wallet() to authenticated;
grant execute on function public.admin_request_coligo_commission_withdrawal(integer,text) to authenticated;
grant execute on function public.admin_review_coligo_commission_withdrawal(uuid,text,text) to authenticated;
grant execute on function public.admin_mark_coligo_commission_withdrawal_payout(uuid,text,text,text) to authenticated;
