-- A suspended account must not be able to withdraw merchant funds.
create or replace function public.request_withdrawal(
  p_merchant_space text,
  p_amount_xof integer
) returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_wallet public.merchant_wallets%rowtype;
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  if p_merchant_space not in ('boutique','restaurant') then
    raise exception 'invalid_merchant_space';
  end if;

  if p_amount_xof is null or p_amount_xof <= 0 then
    raise exception 'invalid_amount';
  end if;

  -- private.has_role also rejects suspended profiles.
  if not private.has_role(v_uid, 'commerce'::public.app_role) then
    raise exception 'approved_merchant_role_required';
  end if;

  if not exists (
    select 1
    from public.establishments e
    where e.owner_user_id = v_uid
      and e.kind = p_merchant_space
      and e.status = 'approved'
  ) then
    raise exception 'approved_establishment_required';
  end if;

  select *
  into v_wallet
  from public.merchant_wallets
  where owner_user_id = v_uid
    and merchant_space = p_merchant_space
  for update;

  if not found then
    raise exception 'wallet_not_found';
  end if;

  if v_wallet.available_xof < p_amount_xof then
    raise exception 'insufficient_available_balance';
  end if;

  update public.merchant_wallets
  set available_xof = available_xof - p_amount_xof,
      reserved_xof = reserved_xof + p_amount_xof
  where id = v_wallet.id;

  insert into public.withdrawal_requests(
    wallet_id, owner_user_id, merchant_space, amount_xof, requested_by, status
  )
  values (
    v_wallet.id, v_uid, p_merchant_space, p_amount_xof, v_uid, 'pending_authorization'
  )
  returning id into v_id;

  perform private.audit(
    'withdrawal.requested',
    'withdrawal_request',
    v_id::text,
    null,
    null,
    pg_catalog.jsonb_build_object(
      'amount_xof', p_amount_xof,
      'merchant_space', p_merchant_space,
      'owner_user_id', v_uid
    )
  );

  return v_id;
end;
$function$;

revoke all on function public.request_withdrawal(text,integer) from public, anon;
grant execute on function public.request_withdrawal(text,integer) to authenticated;
