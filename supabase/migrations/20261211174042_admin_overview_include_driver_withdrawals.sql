create or replace function public.admin_overview_counts()
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare v jsonb;
begin
  if not private.is_admin() then raise exception 'not_authorized'; end if;
  select jsonb_build_object(
    'users', (select count(*) from auth.users),
    'profiles', (select count(*) from public.profiles),
    'role_requests_pending', (select count(*) from public.user_roles where role <> 'admin' and status='pending'),
    'admins_approved', (select count(*) from public.user_roles where role='admin' and status='approved'),
    'establishments_total', (select count(*) from public.establishments),
    'establishments_pending', (select count(*) from public.establishments where status='pending'),
    'drivers_total', (select count(*) from public.driver_profiles),
    'drivers_public', (select count(*) from public.driver_profiles where driver_type='public'),
    'drivers_private', (select count(*) from public.driver_profiles where driver_type='private'),
    'withdrawals_pending', (
      (select count(*) from public.withdrawal_requests where status='pending_authorization') +
      (select count(*) from public.driver_withdrawal_requests where status='pending_authorization')
    ),
    'withdrawals_approved', (select count(*) from public.withdrawal_requests where status='approved'),
    'withdrawals_payout_processing', (select count(*) from public.withdrawal_requests where status='payout_processing'),
    'driver_withdrawals_pending', (select count(*) from public.driver_withdrawal_requests where status='pending_authorization'),
    'driver_withdrawals_approved', (select count(*) from public.driver_withdrawal_requests where status='approved'),
    'driver_withdrawals_paid', (select count(*) from public.driver_withdrawal_requests where status='paid'),
    'orders_total', (select count(*) from public.coligo_payment_orders),
    'orders_paid', (select count(*) from public.coligo_payment_orders where status='paid')
  ) into v;
  return v;
end;
$function$;
