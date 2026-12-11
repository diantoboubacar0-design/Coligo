-- Allow an approved driver payout to be marked failed and safely release reserved funds.
alter table public.driver_withdrawal_requests
  drop constraint if exists driver_withdrawal_requests_status_check;
alter table public.driver_withdrawal_requests
  add constraint driver_withdrawal_requests_status_check
  check (status in ('pending_authorization','approved','rejected','paid','payout_failed'));
alter table public.driver_withdrawal_requests
  drop constraint if exists driver_withdrawal_payout_failed_reason;
alter table public.driver_withdrawal_requests
  add constraint driver_withdrawal_payout_failed_reason
  check (status <> 'payout_failed' or coalesce(trim(review_reason),'') <> '');

alter table public.driver_wallet_transactions
  drop constraint if exists driver_wallet_transactions_transaction_type_check;
alter table public.driver_wallet_transactions
  add constraint driver_wallet_transactions_transaction_type_check
  check (transaction_type in ('earning','withdrawal_requested','withdrawal_rejected','withdrawal_paid','withdrawal_payout_failed'));

create or replace function public.admin_mark_driver_withdrawal_failed(
  p_withdrawal_id uuid,
  p_reason text,
  p_payout_reference text default null
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin uuid := auth.uid();
  v_req public.driver_withdrawal_requests%rowtype;
  v_available bigint;
  v_reserved bigint;
begin
  if not private.is_admin() then raise exception 'not_authorized'; end if;
  if coalesce(trim(p_reason),'') = '' then raise exception 'failure_reason_required'; end if;

  select * into v_req
  from public.driver_withdrawal_requests
  where id = p_withdrawal_id
  for update;
  if not found then raise exception 'withdrawal_not_found'; end if;
  if v_req.status <> 'approved' then raise exception 'withdrawal_must_be_approved_first'; end if;

  update public.driver_wallets
  set reserved_xof = reserved_xof - v_req.amount_xof,
      available_xof = available_xof + v_req.amount_xof,
      updated_at = now()
  where id = v_req.wallet_id
    and reserved_xof >= v_req.amount_xof
  returning available_xof,reserved_xof into v_available,v_reserved;
  if not found then raise exception 'reserved_balance_inconsistent'; end if;

  update public.driver_withdrawal_requests
  set status = 'payout_failed',
      review_reason = trim(p_reason),
      payout_reference = nullif(trim(coalesce(p_payout_reference,'')),''),
      updated_at = now()
  where id = v_req.id;

  insert into public.driver_wallet_transactions(
    wallet_id,driver_user_id,withdrawal_id,transaction_type,amount_xof,
    available_after_xof,reserved_after_xof,metadata
  ) values (
    v_req.wallet_id,v_req.driver_user_id,v_req.id,'withdrawal_payout_failed',v_req.amount_xof,
    v_available,v_reserved,jsonb_build_object(
      'reason',trim(p_reason),
      'payout_reference',nullif(trim(coalesce(p_payout_reference,'')),'')
    )
  );

  perform private.audit(
    'driver.withdrawal.payout_failed',
    'driver_withdrawal_request',
    v_req.id::text,
    trim(p_reason),
    to_jsonb(v_req),
    jsonb_build_object('status','payout_failed','amount_returned_to_available_xof',v_req.amount_xof)
  );
end;
$$;

revoke all on function public.admin_mark_driver_withdrawal_failed(uuid,text,text) from public,anon;
grant execute on function public.admin_mark_driver_withdrawal_failed(uuid,text,text) to authenticated;
