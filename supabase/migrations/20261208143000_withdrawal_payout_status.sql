-- Admin-only withdrawal payout status transitions (no money movement). Additive.
create or replace function public.admin_mark_withdrawal_payout(p_withdrawal_id uuid, p_status text, p_reason text default null, p_payout_reference text default null)
returns void language plpgsql security definer set search_path = public as $$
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
    update public.withdrawal_requests set status='payout_processing', payout_reference = coalesce(p_payout_reference, payout_reference), metadata = metadata || jsonb_build_object('payout_processing_at', now(), 'payout_processing_by', v_admin) where id=v_req.id;
  elsif p_status = 'paid' then
    if v_req.status <> 'payout_processing' then raise exception 'invalid_status_transition'; end if;
    if coalesce(trim(p_payout_reference),'') = '' and coalesce(trim(v_req.payout_reference),'') = '' then raise exception 'payout_reference_required'; end if;
    if v_wallet.reserved_xof < v_req.amount_xof then raise exception 'reserved_balance_inconsistent'; end if;
    update public.merchant_wallets set reserved_xof = reserved_xof - v_req.amount_xof where id=v_wallet.id;
    update public.withdrawal_requests set status='paid', paid_at=now(), payout_reference=coalesce(p_payout_reference,payout_reference), payout_status='paid', metadata = metadata || jsonb_build_object('paid_marked_by', v_admin) where id=v_req.id;
  elsif p_status = 'payout_failed' then
    if v_req.status <> 'payout_processing' then raise exception 'invalid_status_transition'; end if;
    if coalesce(trim(p_reason),'') = '' then raise exception 'failure_reason_required'; end if;
    if v_wallet.reserved_xof < v_req.amount_xof then raise exception 'reserved_balance_inconsistent'; end if;
    update public.merchant_wallets set reserved_xof = reserved_xof - v_req.amount_xof, available_xof = available_xof + v_req.amount_xof where id=v_wallet.id;
    update public.withdrawal_requests set status='payout_failed', failed_at=now(), review_reason=coalesce(p_reason,review_reason), payout_status='failed', payout_reference=coalesce(p_payout_reference,payout_reference) where id=v_req.id;
  end if;

  perform private.audit('withdrawal.'||p_status,'withdrawal_request', v_req.id::text, p_reason, to_jsonb(v_req), jsonb_build_object('new_status',p_status,'payout_reference',coalesce(p_payout_reference,v_req.payout_reference)));
end;
$$;
revoke all on function public.admin_mark_withdrawal_payout(uuid, text, text, text) from public;
grant execute on function public.admin_mark_withdrawal_payout(uuid, text, text, text) to authenticated;
