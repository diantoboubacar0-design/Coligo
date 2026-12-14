-- Public live map for available public couriers.
-- Exact coordinates are returned only to signed-in ColiGo users and never expose courier identity.
create table if not exists public.driver_public_positions (
  driver_user_id uuid primary key references auth.users(id) on delete cascade,
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  accuracy_m double precision not null check (accuracy_m between 0 and 1000),
  updated_at timestamptz not null default now()
);
alter table public.driver_public_positions enable row level security;
revoke all on public.driver_public_positions from anon, authenticated;

create or replace function public.driver_set_public_position(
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
  v_driver public.driver_profiles%rowtype;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if p_latitude is null or p_latitude not between -90 and 90
     or p_longitude is null or p_longitude not between -180 and 180
     or p_accuracy_m is null or p_accuracy_m not between 0 and 250 then
    raise exception 'invalid_position';
  end if;

  select * into v_driver
  from public.driver_profiles
  where user_id = v_uid
  for update;

  if not found or v_driver.status <> 'approved' or v_driver.driver_type <> 'public' then
    raise exception 'approved_public_driver_required';
  end if;
  if exists(select 1 from public.profiles p where p.id=v_uid and p.suspended_at is not null) then
    delete from public.driver_public_positions where driver_user_id=v_uid;
    raise exception 'driver_account_suspended';
  end if;
  if exists (
    select 1 from public.delivery_missions m
    where m.driver_user_id=v_uid
      and m.status in ('assigned','pickup_started','picked_up','in_transit')
  ) then
    delete from public.driver_public_positions where driver_user_id=v_uid;
    raise exception 'driver_has_active_mission';
  end if;

  insert into public.driver_public_positions(driver_user_id,latitude,longitude,accuracy_m,updated_at)
  values(v_uid,p_latitude,p_longitude,p_accuracy_m,now())
  on conflict(driver_user_id) do update
    set latitude=excluded.latitude,longitude=excluded.longitude,
        accuracy_m=excluded.accuracy_m,updated_at=excluded.updated_at;

  return jsonb_build_object('ok',true,'updated_at',now());
end;
$function$;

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

-- Lock the same driver profile row as the availability RPC, then remove the
-- public marker before a newly assigned mission can become visible.
create or replace function public.driver_hide_public_position_on_assignment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  perform 1 from public.driver_profiles
  where user_id=new.driver_user_id
  for update;
  delete from public.driver_public_positions
  where driver_user_id=new.driver_user_id;
  return new;
end;
$function$;

drop trigger if exists driver_hide_public_position_on_assignment on public.delivery_missions;
create trigger driver_hide_public_position_on_assignment
before insert on public.delivery_missions
for each row execute function public.driver_hide_public_position_on_assignment();

revoke all on function public.driver_set_public_position(double precision,double precision,double precision) from public,anon;
revoke all on function public.driver_list_public_positions() from public,anon;
revoke all on function public.driver_hide_public_position_on_assignment() from public,anon,authenticated;
grant execute on function public.driver_set_public_position(double precision,double precision,double precision) to authenticated;
grant execute on function public.driver_list_public_positions() to authenticated;

comment on table public.driver_public_positions is
  'Ephemeral GPS for approved public couriers only; removed at mission assignment and hidden after 60 seconds.';
comment on function public.driver_list_public_positions() is
  'Returns anonymous current coordinates for available approved public couriers to authenticated ColiGo users only.';
