create or replace function public.set_driver_withdrawal_payout_phone(
  p_withdrawal_id uuid,
  p_payout_phone text
)
returns void
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_phone text;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  v_phone := pg_catalog.regexp_replace(coalesce(p_payout_phone,''), '[[:space:]-]', '', 'g');
  if v_phone !~ '^(\+226)?[0-9]{8}$' then raise exception 'invalid_payout_phone'; end if;
  if pg_catalog.left(v_phone,1) <> '+' then v_phone := '+226' || v_phone; end if;

  update public.driver_withdrawal_requests
  set payout_phone=v_phone, updated_at=now()
  where id=p_withdrawal_id
    and driver_user_id=v_uid
    and status='pending_authorization'
    and payout_phone is null;
  if not found then raise exception 'withdrawal_not_editable'; end if;
end;
$function$;

revoke all on function public.set_driver_withdrawal_payout_phone(uuid,text) from public, anon;
grant execute on function public.set_driver_withdrawal_payout_phone(uuid,text) to authenticated;
