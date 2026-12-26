-- Driver arrival at pickup point: notify client and require arrival before pickup confirmation.
alter table public.delivery_missions
  add column if not exists pickup_arrived_at timestamptz;

create or replace function public.delivery_mark_arrived_at_pickup(p_mission_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_mission public.delivery_missions%rowtype;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;

  select * into v_mission
  from public.delivery_missions
  where id = p_mission_id
  for update;

  if not found then raise exception 'mission_not_found'; end if;
  if v_mission.driver_user_id <> v_uid then raise exception 'not_authorized'; end if;
  if v_mission.status <> 'pickup_started' then raise exception 'invalid_mission_status'; end if;
  if not exists (
    select 1 from public.driver_profiles dp
    where dp.user_id = v_uid and dp.status = 'approved'
  ) then raise exception 'driver_not_approved'; end if;

  if v_mission.pickup_arrived_at is null then
    update public.delivery_missions
    set pickup_arrived_at = now(), updated_at = now()
    where id = v_mission.id
    returning * into v_mission;

    insert into public.delivery_mission_events(
      mission_id, actor_user_id, event_type, from_status, to_status, metadata
    ) values (
      v_mission.id, v_uid, 'driver_arrived_at_pickup',
      'pickup_started', 'pickup_started', jsonb_build_object('arrived_at', v_mission.pickup_arrived_at)
    );

    insert into public.user_notifications(user_id, event_key, title, body, deep_link)
    values (
      v_mission.client_user_id,
      'delivery-mission:'||v_mission.id||':client:pickup-arrived',
      'Livreur arrivé au point de récupération',
      'Votre livreur est arrivé au lieu de récupération. Vous pouvez lui remettre le colis.',
      '/client/?page=suivi'
    )
    on conflict (event_key) do nothing;
  end if;

  return jsonb_build_object(
    'ok', true,
    'mission_id', v_mission.id,
    'pickup_arrived_at', v_mission.pickup_arrived_at
  );
end;
$function$;

revoke all on function public.delivery_mark_arrived_at_pickup(uuid) from public, anon;
grant execute on function public.delivery_mark_arrived_at_pickup(uuid) to authenticated;

create or replace function public.delivery_require_pickup_arrival()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if old.status = 'pickup_started'
     and new.status = 'picked_up'
     and new.pickup_arrived_at is null then
    raise exception 'driver_must_arrive_before_pickup';
  end if;
  return new;
end;
$function$;

drop trigger if exists delivery_require_pickup_arrival on public.delivery_missions;
create trigger delivery_require_pickup_arrival
before update of status on public.delivery_missions
for each row execute function public.delivery_require_pickup_arrival();
