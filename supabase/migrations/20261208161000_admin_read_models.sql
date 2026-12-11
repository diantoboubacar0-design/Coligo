-- Admin ops read model (additive). Exposes only fields needed for admin dashboard.
-- SECURITY DEFINER but hard-gated by private.is_admin().

create or replace function public.admin_list_users()
returns table(
  user_id uuid,
  email text,
  email_confirmed_at timestamptz,
  phone text,
  last_sign_in_at timestamptz,
  display_name text,
  suspended_at timestamptz,
  suspended_reason text,
  created_at timestamptz,
  roles jsonb
)
language plpgsql security definer set search_path = ''
as $function$
begin
  if not private.is_admin() then raise exception 'not_authorized'; end if;
  return query
  select
    u.id as user_id,
    u.email::text,
    u.email_confirmed_at,
    u.phone::text,
    u.last_sign_in_at,
    p.display_name,
    p.suspended_at,
    p.suspended_reason,
    u.created_at,
    coalesce((
      select jsonb_agg(jsonb_build_object('role', ur.role, 'status', ur.status, 'requested_at', ur.requested_at, 'decided_at', ur.decided_at, 'decision_reason', ur.decision_reason)
        order by ur.role)
      from public.user_roles ur where ur.user_id = u.id
    ), '[]'::jsonb) as roles
  from auth.users u
  left join public.profiles p on p.id = u.id
  order by u.created_at desc
  limit 200;
end;
$function$;

create or replace function public.admin_overview_counts()
returns jsonb
language plpgsql security definer set search_path = ''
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
    'withdrawals_pending', (select count(*) from public.withdrawal_requests where status='pending_authorization'),
    'withdrawals_approved', (select count(*) from public.withdrawal_requests where status='approved'),
    'withdrawals_payout_processing', (select count(*) from public.withdrawal_requests where status='payout_processing'),
    'orders_total', (select count(*) from public.coligo_payment_orders),
    'orders_paid', (select count(*) from public.coligo_payment_orders where status='paid')
  ) into v;
  return v;
end;
$function$;
