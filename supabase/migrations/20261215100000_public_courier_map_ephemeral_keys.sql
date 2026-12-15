-- Return a short-lived pseudonymous key so the public map can animate
-- courier movement without exposing names, account IDs, or profile details.
create or replace function public.driver_list_public_positions()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_result jsonb;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if not private.has_role(v_uid,'client'::public.app_role) and not private.is_admin() then
    raise exception 'not_authorized';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'courier_key',md5(pos.driver_user_id::text || to_char(now() at time zone 'UTC','YYYY-MM-DD')),
    'latitude',pos.latitude,
    'longitude',pos.longitude,
    'accuracy_m',pos.accuracy_m,
    'updated_at',pos.updated_at
  ) order by pos.updated_at desc),'[]'::jsonb)
  into v_result
  from public.driver_public_positions pos
  join public.driver_profiles dp on dp.user_id=pos.driver_user_id
  join public.profiles p on p.id=pos.driver_user_id
  where dp.status='approved'
    and dp.driver_type='public'
    and p.suspended_at is null
    and pos.updated_at >= now()-interval '60 seconds'
    and not exists (
      select 1 from public.delivery_missions m
      where m.driver_user_id=pos.driver_user_id
        and m.status in ('assigned','pickup_started','picked_up','in_transit')
    );

  return v_result;
end;
$function$;

revoke all on function public.driver_list_public_positions() from public,anon;
grant execute on function public.driver_list_public_positions() to authenticated;

comment on function public.driver_list_public_positions() is
  'Returns anonymous current coordinates and a daily rotating pseudonymous key for approved available public couriers; hides assigned couriers.';
