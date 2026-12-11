-- Ensure merchant wallet exists for current user (idempotent). No balance mutation.
create or replace function public.ensure_merchant_wallet(p_merchant_space text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_id uuid;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if p_merchant_space not in ('boutique','restaurant') then raise exception 'invalid_merchant_space'; end if;
  insert into public.merchant_wallets(owner_user_id, merchant_space, available_xof, reserved_xof)
  values (v_uid, p_merchant_space, 0, 0)
  on conflict (owner_user_id, merchant_space) do update set updated_at = now()
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.ensure_merchant_wallet(text) from public;
grant execute on function public.ensure_merchant_wallet(text) to authenticated;
