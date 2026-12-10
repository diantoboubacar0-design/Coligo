-- ColiGo withdrawals workflow (additive, compatible with existing schema). No DROP/DELETE/TRUNCATE.
do $$ begin
  create type public.coligo_withdrawal_status as enum ('pending_authorization','approved','rejected','payout_processing','paid','payout_failed');
exception when duplicate_object then null; end $$;

create table if not exists public.merchant_wallets (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  merchant_space text not null check (merchant_space in ('boutique','restaurant')),
  available_xof integer not null default 0 check (available_xof >= 0),
  reserved_xof integer not null default 0 check (reserved_xof >= 0),
  currency text not null default 'XOF' check (currency='XOF'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_user_id, merchant_space)
);

create table if not exists public.withdrawal_requests (
  id uuid primary key default gen_random_uuid(),
  wallet_id uuid not null references public.merchant_wallets(id) on delete restrict,
  owner_user_id uuid not null references auth.users(id) on delete restrict,
  merchant_space text not null check (merchant_space in ('boutique','restaurant')),
  amount_xof integer not null check (amount_xof > 0),
  currency text not null default 'XOF' check (currency='XOF'),
  status public.coligo_withdrawal_status not null default 'pending_authorization',
  requested_by uuid not null references auth.users(id),
  requested_at timestamptz not null default now(),
  reviewed_by uuid references auth.users(id),
  reviewed_at timestamptz,
  review_reason text,
  payout_provider text,
  payout_reference text,
  payout_status text,
  paid_at timestamptz,
  failed_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint withdrawal_review_reason check ((status <> 'rejected') or (coalesce(trim(review_reason),'') <> ''))
);

create index if not exists withdrawal_requests_owner_idx on public.withdrawal_requests(owner_user_id, created_at desc);
create index if not exists withdrawal_requests_status_idx on public.withdrawal_requests(status, created_at desc);

create or replace function public.coligo_set_updated_at()
returns trigger language plpgsql as $$ begin new.updated_at = now(); return new; end $$;

drop trigger if exists trg_merchant_wallets_updated_at on public.merchant_wallets;
create trigger trg_merchant_wallets_updated_at before update on public.merchant_wallets
for each row execute function public.coligo_set_updated_at();
drop trigger if exists trg_withdrawal_requests_updated_at on public.withdrawal_requests;
create trigger trg_withdrawal_requests_updated_at before update on public.withdrawal_requests
for each row execute function public.coligo_set_updated_at();

alter table public.merchant_wallets enable row level security;
alter table public.withdrawal_requests enable row level security;

drop policy if exists merchant_wallets_select on public.merchant_wallets;
create policy merchant_wallets_select on public.merchant_wallets for select
using (owner_user_id = auth.uid() or private.is_admin());
drop policy if exists merchant_wallets_insert_owner on public.merchant_wallets;
create policy merchant_wallets_insert_owner on public.merchant_wallets for insert
with check (owner_user_id = auth.uid() or private.is_admin());
drop policy if exists merchant_wallets_update_admin on public.merchant_wallets;
create policy merchant_wallets_update_admin on public.merchant_wallets for update
using (private.is_admin());

drop policy if exists withdrawal_requests_select on public.withdrawal_requests;
create policy withdrawal_requests_select on public.withdrawal_requests for select
using (owner_user_id = auth.uid() or private.is_admin());

create or replace function public.request_withdrawal(p_merchant_space text, p_amount_xof integer)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_wallet public.merchant_wallets%rowtype;
  v_id uuid;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if p_merchant_space not in ('boutique','restaurant') then raise exception 'invalid_merchant_space'; end if;
  if p_amount_xof is null or p_amount_xof <= 0 then raise exception 'invalid_amount'; end if;
  select * into v_wallet from public.merchant_wallets where owner_user_id = v_uid and merchant_space = p_merchant_space for update;
  if not found then raise exception 'wallet_not_found'; end if;
  if v_wallet.available_xof < p_amount_xof then raise exception 'insufficient_available_balance'; end if;
  update public.merchant_wallets set available_xof = available_xof - p_amount_xof, reserved_xof = reserved_xof + p_amount_xof where id = v_wallet.id;
  insert into public.withdrawal_requests(wallet_id, owner_user_id, merchant_space, amount_xof, requested_by, status)
  values (v_wallet.id, v_uid, p_merchant_space, p_amount_xof, v_uid, 'pending_authorization') returning id into v_id;
  perform private.audit('withdrawal.requested','withdrawal_request', v_id::text, null, null,
    jsonb_build_object('amount_xof', p_amount_xof, 'merchant_space', p_merchant_space, 'owner_user_id', v_uid));
  return v_id;
end; $$;

create or replace function public.admin_review_withdrawal(p_withdrawal_id uuid, p_decision text, p_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_admin uuid := auth.uid();
  v_req public.withdrawal_requests%rowtype;
  v_wallet public.merchant_wallets%rowtype;
begin
  if not private.is_admin() then raise exception 'not_authorized'; end if;
  if p_decision not in ('approved','rejected') then raise exception 'invalid_decision'; end if;
  select * into v_req from public.withdrawal_requests where id = p_withdrawal_id for update;
  if not found then raise exception 'withdrawal_not_found'; end if;
  if v_req.status <> 'pending_authorization' then raise exception 'invalid_status_transition'; end if;
  if v_req.owner_user_id = v_admin then raise exception 'self_approval_forbidden'; end if;
  if p_decision = 'rejected' and coalesce(trim(p_reason),'') = '' then raise exception 'rejection_reason_required'; end if;
  select * into v_wallet from public.merchant_wallets where id = v_req.wallet_id for update;
  if not found then raise exception 'wallet_not_found'; end if;
  if p_decision = 'approved' then
    update public.withdrawal_requests set status='approved', reviewed_by=v_admin, reviewed_at=now(), review_reason=null where id = v_req.id;
    perform private.audit('withdrawal.approved','withdrawal_request', v_req.id::text, null, to_jsonb(v_req), jsonb_build_object('status','approved'));
  else
    if v_wallet.reserved_xof < v_req.amount_xof then raise exception 'reserved_balance_inconsistent'; end if;
    update public.merchant_wallets set reserved_xof = reserved_xof - v_req.amount_xof, available_xof = available_xof + v_req.amount_xof where id = v_wallet.id;
    update public.withdrawal_requests set status='rejected', reviewed_by=v_admin, reviewed_at=now(), review_reason=p_reason where id = v_req.id;
    perform private.audit('withdrawal.rejected','withdrawal_request', v_req.id::text, p_reason, to_jsonb(v_req), jsonb_build_object('status','rejected'));
  end if;
end; $$;

revoke all on function public.request_withdrawal(text, integer) from public;
grant execute on function public.request_withdrawal(text, integer) to authenticated;
revoke all on function public.admin_review_withdrawal(uuid, text, text) from public;
grant execute on function public.admin_review_withdrawal(uuid, text, text) to authenticated;
