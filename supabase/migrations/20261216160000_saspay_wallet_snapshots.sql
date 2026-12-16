-- Manual SasPay BF/XOF wallet balance snapshots for admin reconciliation.
-- This records a verified dashboard balance; it does not call SasPay or move money.
create table if not exists public.saspay_wallet_snapshots (
  id uuid primary key default gen_random_uuid(),
  country_code text not null default 'BF' check (country_code = 'BF'),
  currency text not null default 'XOF' check (currency = 'XOF'),
  balance_xof bigint not null check (balance_xof >= 0),
  checked_at timestamptz not null default now(),
  note text,
  created_by uuid not null default auth.uid(),
  created_at timestamptz not null default now()
);
alter table public.saspay_wallet_snapshots enable row level security;
revoke all on public.saspay_wallet_snapshots from anon, authenticated;

create or replace function public.admin_get_saspay_wallet_snapshot()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare v_latest jsonb;
declare v_history jsonb;
begin
  if not private.is_admin() or coalesce(auth.jwt()->>'aal','') <> 'aal2' then
    raise exception 'not_authorized';
  end if;
  select to_jsonb(s) into v_latest
  from public.saspay_wallet_snapshots s
  where s.country_code='BF' and s.currency='XOF'
  order by s.checked_at desc, s.created_at desc limit 1;
  select coalesce(jsonb_agg(to_jsonb(h) order by h.checked_at desc, h.created_at desc),'[]'::jsonb)
    into v_history
  from (select * from public.saspay_wallet_snapshots
        where country_code='BF' and currency='XOF'
        order by checked_at desc, created_at desc limit 20) h;
  return jsonb_build_object('latest',v_latest,'history',v_history);
end;
$$;

create or replace function public.admin_record_saspay_wallet_snapshot(
  p_balance_xof bigint,
  p_checked_at timestamptz default now(),
  p_note text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare v_id uuid;
begin
  if not private.is_admin() or coalesce(auth.jwt()->>'aal','') <> 'aal2' then
    raise exception 'not_authorized';
  end if;
  if p_balance_xof is null or p_balance_xof < 0 then raise exception 'invalid_balance'; end if;
  if p_checked_at is null or p_checked_at > now() + interval '5 minutes' then raise exception 'invalid_checked_at'; end if;
  insert into public.saspay_wallet_snapshots(country_code,currency,balance_xof,checked_at,note,created_by)
  values ('BF','XOF',p_balance_xof,p_checked_at,nullif(left(trim(coalesce(p_note,'')),500),''),auth.uid())
  returning id into v_id;
  perform private.audit(
    'saspay.wallet_snapshot.recorded',
    'saspay_wallet_snapshot',
    v_id::text,
    p_note,
    null,
    jsonb_build_object('country_code','BF','currency','XOF','balance_xof',p_balance_xof,'checked_at',p_checked_at)
  );
  return v_id;
end;
$$;
revoke all on function public.admin_get_saspay_wallet_snapshot() from public;
revoke all on function public.admin_record_saspay_wallet_snapshot(bigint,timestamptz,text) from public;
grant execute on function public.admin_get_saspay_wallet_snapshot() to authenticated;
grant execute on function public.admin_record_saspay_wallet_snapshot(bigint,timestamptz,text) to authenticated;
