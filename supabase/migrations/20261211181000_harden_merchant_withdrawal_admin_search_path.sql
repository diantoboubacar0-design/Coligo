-- Harden SECURITY DEFINER merchant withdrawal administration RPCs.
-- Preserve all business rules and data; only pin search_path to an empty path.
create or replace function public.admin_review_withdrawal(
  p_withdrawal_id uuid,
  p_decision text,
  p_reason text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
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
    update public.withdrawal_requests set status='approved', reviewed_by=v_admin, reviewed_at=pg_catalog.now(), review_reason=null where id = v_req.id;
    perform private.audit('withdrawal.approved','withdrawal_request', v_req.id::text, null, pg_catalog.to_jsonb(v_req), pg_catalog.jsonb_build_object('status','approved'));
  else
    if v_wallet.reserved_xof < v_req.amount_xof then raise exception 'reserved_balance_inconsistent'; end if;
    update public.merchant_wallets set reserved_xof = reserved_xof - v_req.amount_xof, available_xof = available_xof + v_req.amount_xof where id = v_wallet.id;
    update public.withdrawal_requests set status='rejected', reviewed_by=v_admin, reviewed_at=pg_catalog.now(), review_reason=p_reason where id = v_req.id;
    perform private.audit('withdrawal.rejected','withdrawal_request', v_req.id::text, p_reason, pg_catalog.to_jsonb(v_req), pg_catalog.jsonb_build_object('status','rejected'));
  end if;
end;
$function$;

create or replace function public.admin_mark_withdrawal_payout(
  p_withdrawal_id uuid,
  p_status text,
  p_reason text default null,
  p_payout_reference text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_admin uuid := auth.uid();
  v_req public.withdrawal_requests%rowtype;
  v_wallet public.merchant_wallets%rowtype;
begin
  if not private.is_admin() then raise exception 'not_authorized'; end if;
  if p_status not in ('payout_processing','paid','payout_failed') then raise exception 'invalid_status'; end if;
  select * into v_req from public.withdrawal_requests where id = p_withdrawal_id for update;
  if not found then raise exception 'withdrawal_not_found'; end if;
  select * into v_wallet from public.merchant_wallets where id = v_req.wallet_id for update;
  if not found then raise exception 'wallet_not_found'; end if;

  if p_status = 'payout_processing' then
    if v_req.status <> 'approved' then raise exception 'invalid_status_transition'; end if;
    update public.withdrawal_requests
      set status='payout_processing',
          payout_reference = coalesce(p_payout_reference, payout_reference),
          metadata = metadata || pg_catalog.jsonb_build_object('payout_processing_at', pg_catalog.now(), 'payout_processing_by', v_admin)
      where id=v_req.id;
  elsif p_status = 'paid' then
    if v_req.status <> 'payout_processing' then raise exception 'invalid_status_transition'; end if;
    if coalesce(pg_catalog.trim(p_payout_reference),'') = '' and coalesce(pg_catalog.trim(v_req.payout_reference),'') = '' then raise exception 'payout_reference_required'; end if;
    if v_wallet.reserved_xof < v_req.amount_xof then raise exception 'reserved_balance_inconsistent'; end if;
    update public.merchant_wallets set reserved_xof = reserved_xof - v_req.amount_xof where id=v_wallet.id;
    update public.withdrawal_requests
      set status='paid', paid_at=pg_catalog.now(),
          payout_reference=coalesce(p_payout_reference,payout_reference),
          payout_status='paid',
          metadata = metadata || pg_catalog.jsonb_build_object('paid_marked_by', v_admin)
      where id=v_req.id;
  elsif p_status = 'payout_failed' then
    if v_req.status <> 'payout_processing' then raise exception 'invalid_status_transition'; end if;
    if coalesce(pg_catalog.trim(p_reason),'') = '' then raise exception 'failure_reason_required'; end if;
    if v_wallet.reserved_xof < v_req.amount_xof then raise exception 'reserved_balance_inconsistent'; end if;
    update public.merchant_wallets
      set reserved_xof = reserved_xof - v_req.amount_xof,
          available_xof = available_xof + v_req.amount_xof
      where id=v_wallet.id;
    update public.withdrawal_requests
      set status='payout_failed', failed_at=pg_catalog.now(),
          review_reason=coalesce(p_reason,review_reason),
          payout_status='failed',
          payout_reference=coalesce(p_payout_reference,payout_reference)
      where id=v_req.id;
  end if;

  perform private.audit(
    'withdrawal.'||p_status,
    'withdrawal_request',
    v_req.id::text,
    p_reason,
    pg_catalog.to_jsonb(v_req),
    pg_catalog.jsonb_build_object('new_status',p_status,'payout_reference',coalesce(p_payout_reference,v_req.payout_reference))
  );
end;
$function$;
