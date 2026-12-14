alter table public.driver_withdrawal_requests
  add column if not exists payout_phone text;

create or replace function public.request_driver_withdrawal(
  p_amount_xof bigint,
  p_payout_phone text
)
returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_wallet public.driver_wallets%rowtype;
  v_id uuid;
  v_available bigint;
  v_reserved bigint;
  v_phone text;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if not private.has_role(v_uid,'livreur'::public.app_role) then raise exception 'driver_role_required'; end if;
  if not exists(select 1 from public.driver_profiles dp where dp.user_id=v_uid and dp.status='approved') then
    raise exception 'driver_profile_not_approved';
  end if;
  if p_amount_xof is null or p_amount_xof <= 0 then raise exception 'invalid_amount'; end if;

  v_phone := pg_catalog.regexp_replace(coalesce(p_payout_phone,''), '[[:space:]-]', '', 'g');
  if v_phone !~ '^(\+226)?[0-9]{8}$' then
    raise exception 'invalid_payout_phone';
  end if;
  if pg_catalog.left(v_phone,1) <> '+' then
    v_phone := '+226' || v_phone;
  end if;

  select * into v_wallet from public.driver_wallets where owner_user_id=v_uid for update;
  if not found then raise exception 'driver_wallet_not_found'; end if;
  if v_wallet.available_xof < p_amount_xof then raise exception 'insufficient_available_balance'; end if;

  update public.driver_wallets
    set available_xof=available_xof-p_amount_xof,
        reserved_xof=reserved_xof+p_amount_xof,
        updated_at=now()
    where id=v_wallet.id
    returning available_xof,reserved_xof into v_available,v_reserved;

  insert into public.driver_withdrawal_requests(wallet_id,driver_user_id,amount_xof,payout_phone)
  values(v_wallet.id,v_uid,p_amount_xof,v_phone) returning id into v_id;

  insert into public.driver_wallet_transactions(
    wallet_id,driver_user_id,withdrawal_id,transaction_type,amount_xof,
    available_after_xof,reserved_after_xof,metadata
  ) values(v_wallet.id,v_uid,v_id,'withdrawal_requested',-p_amount_xof,v_available,v_reserved,
    jsonb_build_object('status','pending_authorization','payout_phone',v_phone));

  perform private.audit('driver.withdrawal.requested','driver_withdrawal_request',v_id::text,null,null,
    jsonb_build_object('amount_xof',p_amount_xof,'driver_user_id',v_uid));
  return v_id;
end;
$function$;

revoke all on function public.request_driver_withdrawal(bigint) from public, anon, authenticated;
grant execute on function public.request_driver_withdrawal(bigint,text) to authenticated;
