-- Live GPS tracking for every approved ColiGo courier.
-- Coordinates are temporary: retain only the latest point per active mission.
-- Browser clients cannot read/write the positions table directly; access is through RPCs.

create or replace function public.delivery_record_position(
  p_mission_id uuid,
  p_latitude double precision,
  p_longitude double precision,
  p_accuracy_m double precision
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_mission public.delivery_missions%rowtype;
  v_position_id bigint;
  v_recorded_at timestamptz := now();
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if p_latitude is null or p_latitude not between -90 and 90
     or p_longitude is null or p_longitude not between -180 and 180
     or p_accuracy_m is null or p_accuracy_m not between 0 and 1000 then
    raise exception 'invalid_position';
  end if;

  select * into v_mission
  from public.delivery_missions
  where id = p_mission_id
  for update;

  if not found then raise exception 'mission_not_found'; end if;
  if v_mission.driver_user_id <> v_uid then raise exception 'not_authorized'; end if;
  if v_mission.status not in ('assigned','pickup_started','picked_up','in_transit') then
    raise exception 'mission_not_active';
  end if;
  if not exists (
    select 1 from public.driver_profiles dp
    where dp.user_id = v_uid and dp.status = 'approved'
  ) then raise exception 'driver_not_approved'; end if;

  -- Keep only the latest coordinate; do not build a permanent location history.
  delete from public.delivery_driver_positions
  where mission_id = v_mission.id;

  insert into public.delivery_driver_positions(
    mission_id, driver_user_id, latitude, longitude, accuracy_m, recorded_at
  ) values (
    v_mission.id, v_uid, p_latitude, p_longitude, p_accuracy_m, v_recorded_at
  ) returning id into v_position_id;

  return jsonb_build_object(
    'ok', true,
    'position_id', v_position_id,
    'recorded_at', v_recorded_at
  );
end;
$function$;

create or replace function public.delivery_get_live_position(
  p_mission_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_mission public.delivery_missions%rowtype;
  v_position public.delivery_driver_positions%rowtype;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;

  select * into v_mission
  from public.delivery_missions
  where id = p_mission_id;

  if not found then raise exception 'mission_not_found'; end if;
  if v_mission.client_user_id <> v_uid and v_mission.driver_user_id <> v_uid then
    raise exception 'not_authorized';
  end if;

  if v_mission.status not in ('assigned','pickup_started','picked_up','in_transit') then
    return jsonb_build_object('active', false, 'reason', 'tracking_not_started');
  end if;

  select * into v_position
  from public.delivery_driver_positions
  where mission_id = v_mission.id
    and driver_user_id = v_mission.driver_user_id
  order by recorded_at desc
  limit 1;

  if not found or v_position.recorded_at < now() - interval '90 seconds' then
    return jsonb_build_object('active', true, 'available', false);
  end if;

  return jsonb_build_object(
    'active', true,
    'available', true,
    'latitude', v_position.latitude,
    'longitude', v_position.longitude,
    'accuracy_m', v_position.accuracy_m,
    'recorded_at', v_position.recorded_at
  );
end;
$function$;

revoke all on function public.delivery_record_position(uuid,double precision,double precision,double precision) from public, anon;
revoke all on function public.delivery_get_live_position(uuid) from public, anon;
grant execute on function public.delivery_record_position(uuid,double precision,double precision,double precision) to authenticated;
grant execute on function public.delivery_get_live_position(uuid) to authenticated;

comment on function public.delivery_get_live_position(uuid) is
  'Returns only the current position to the two participants of an active mission; stale coordinates are hidden.';

create or replace function public.delivery_clear_live_position_after_end()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if new.status in ('completed','cancelled')
     and old.status is distinct from new.status then
    delete from public.delivery_driver_positions
    where mission_id = new.id;
  end if;
  return new;
end;
$function$;

drop trigger if exists delivery_clear_live_position_after_end on public.delivery_missions;
create trigger delivery_clear_live_position_after_end
  after update of status on public.delivery_missions
  for each row execute function public.delivery_clear_live_position_after_end();
