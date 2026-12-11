-- Phase 3 foundation: delivery mission lifecycle, restricted GPS and in-app notifications.
-- Additive only. Apply through the reviewed migration workflow; never run against production from this PR.

create table if not exists public.delivery_missions (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique references public.delivery_requests(id) on delete restrict,
  order_id uuid references public.orders(id) on delete set null,
  client_user_id uuid not null references auth.users(id) on delete restrict,
  driver_user_id uuid not null references auth.users(id) on delete restrict,
  driver_type text not null check (driver_type in ('public','private')),
  establishment_kind text check (establishment_kind in ('boutique','restaurant')),
  photo_required boolean not null default false,
  status text not null default 'assigned'
    check (status in ('assigned','pickup_started','picked_up','in_transit','completed','cancelled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  cancelled_at timestamptz
);
create index if not exists delivery_missions_driver_status_idx
  on public.delivery_missions(driver_user_id, status, created_at desc);
create index if not exists delivery_missions_client_idx
  on public.delivery_missions(client_user_id, created_at desc);

create table if not exists public.delivery_driver_positions (
  id bigint generated always as identity primary key,
  mission_id uuid not null references public.delivery_missions(id) on delete cascade,
  driver_user_id uuid not null references auth.users(id) on delete restrict,
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  accuracy_m double precision not null check (accuracy_m between 0 and 1000),
  recorded_at timestamptz not null default now()
);
create index if not exists delivery_driver_positions_latest_idx
  on public.delivery_driver_positions(mission_id, recorded_at desc);

create table if not exists public.delivery_mission_events (
  id bigint generated always as identity primary key,
  mission_id uuid not null references public.delivery_missions(id) on delete cascade,
  actor_user_id uuid references auth.users(id) on delete set null,
  event_type text not null,
  from_status text,
  to_status text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists delivery_mission_events_mission_idx
  on public.delivery_mission_events(mission_id, created_at desc);

create table if not exists public.user_notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  event_key text not null unique,
  title text not null,
  body text not null,
  deep_link text not null,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists user_notifications_user_idx
  on public.user_notifications(user_id, created_at desc);

alter table public.delivery_missions enable row level security;
alter table public.delivery_driver_positions enable row level security;
alter table public.delivery_mission_events enable row level security;
alter table public.user_notifications enable row level security;

drop policy if exists delivery_missions_select_participants on public.delivery_missions;
create policy delivery_missions_select_participants on public.delivery_missions
  for select to authenticated using (
    client_user_id = (select auth.uid())
    or driver_user_id = (select auth.uid())
    or (select private.is_admin())
  );

drop policy if exists delivery_mission_events_select_participants on public.delivery_mission_events;
create policy delivery_mission_events_select_participants on public.delivery_mission_events
  for select to authenticated using (
    exists (
      select 1 from public.delivery_missions m
      where m.id = delivery_mission_events.mission_id
        and (m.client_user_id = (select auth.uid()) or m.driver_user_id = (select auth.uid()) or (select private.is_admin()))
    )
  );

drop policy if exists user_notifications_select_own on public.user_notifications;
create policy user_notifications_select_own on public.user_notifications
  for select to authenticated using (user_id = (select auth.uid()));

-- GPS coordinates are never directly selectable or writable by browser clients.
-- Only the SECURITY DEFINER RPCs below can write/read the position stream.
revoke all on public.delivery_driver_positions from anon, authenticated;
revoke all on public.delivery_missions from anon, authenticated;
revoke all on public.delivery_mission_events from anon, authenticated;
revoke all on public.user_notifications from anon, authenticated;
grant select on public.delivery_missions, public.delivery_mission_events, public.user_notifications to authenticated;

create or replace function public.delivery_create_mission_after_lock()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_driver public.driver_profiles%rowtype;
  v_kind text;
  v_mission public.delivery_missions%rowtype;
begin
  if new.fee_locked is distinct from true or old.fee_locked is true
     or new.assigned_driver_user_id is null then
    return new;
  end if;

  select * into v_driver
  from public.driver_profiles dp
  where dp.user_id = new.assigned_driver_user_id and dp.status = 'approved';

  if not found then
    raise exception 'approved_driver_profile_required';
  end if;

  if new.order_id is not null then
    select e.kind into v_kind
    from public.orders o
    join public.establishments e on e.id = o.establishment_id
    where o.id = new.order_id;
  end if;

  insert into public.delivery_missions (
    request_id, order_id, client_user_id, driver_user_id,
    driver_type, establishment_kind, photo_required
  )
  values (
    new.id, new.order_id, new.client_user_id, new.assigned_driver_user_id,
    v_driver.driver_type, v_kind,
    (v_driver.driver_type = 'private' and (v_kind = 'restaurant' or new.photo_requested))
  )
  on conflict (request_id) do nothing
  returning * into v_mission;

  if found then
    insert into public.delivery_mission_events(mission_id, actor_user_id, event_type, to_status)
    values (v_mission.id, auth.uid(), 'mission_created', 'assigned');

    insert into public.user_notifications(user_id, event_key, title, body, deep_link)
    values
      (v_mission.client_user_id, 'delivery-mission:'||v_mission.id||':client:assigned',
       'Livreur confirmé', 'Un livreur a accepté la livraison.', '/client/'),
      (v_mission.driver_user_id, 'delivery-mission:'||v_mission.id||':driver:assigned',
       'Nouvelle mission', 'Votre mission est confirmée.', '/livreur/');
  end if;

  return new;
end;
$function$;

drop trigger if exists delivery_create_mission_after_lock on public.delivery_requests;
create trigger delivery_create_mission_after_lock
  after update of fee_locked on public.delivery_requests
  for each row execute function public.delivery_create_mission_after_lock();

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
  if v_mission.driver_type <> 'private' then raise exception 'gps_not_required_for_public_driver'; end if;
  if v_mission.status in ('completed','cancelled') then raise exception 'mission_not_active'; end if;
  if not exists (
    select 1 from public.driver_profiles dp
    where dp.user_id = v_uid and dp.status = 'approved'
  ) then raise exception 'driver_not_approved'; end if;

  insert into public.delivery_driver_positions(
    mission_id, driver_user_id, latitude, longitude, accuracy_m
  ) values (
    v_mission.id, v_uid, p_latitude, p_longitude, p_accuracy_m
  ) returning id into v_position_id;

  return jsonb_build_object('ok', true, 'position_id', v_position_id, 'recorded_at', now());
end;
$function$;

create or replace function public.delivery_advance_mission(
  p_mission_id uuid,
  p_next_status text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_mission public.delivery_missions%rowtype;
  v_latest_position timestamptz;
  v_expected text;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if p_next_status is null or p_next_status not in ('pickup_started','picked_up','in_transit') then
    raise exception 'invalid_mission_transition';
  end if;

  select * into v_mission
  from public.delivery_missions
  where id = p_mission_id
  for update;

  if not found then raise exception 'mission_not_found'; end if;
  if v_mission.driver_user_id <> v_uid then raise exception 'not_authorized'; end if;
  if not exists (
    select 1 from public.driver_profiles dp
    where dp.user_id = v_uid and dp.status = 'approved'
  ) then raise exception 'driver_not_approved'; end if;

  v_expected := case v_mission.status
    when 'assigned' then 'pickup_started'
    when 'pickup_started' then 'picked_up'
    when 'picked_up' then 'in_transit'
    else null
  end;
  if v_expected is null or v_expected <> p_next_status then
    raise exception 'invalid_mission_transition';
  end if;

  if v_mission.driver_type = 'private' then
    select max(recorded_at) into v_latest_position
    from public.delivery_driver_positions
    where mission_id = v_mission.id and driver_user_id = v_uid;

    if v_latest_position is null or v_latest_position < now() - interval '2 minutes' then
      raise exception 'fresh_gps_position_required';
    end if;
  end if;

  update public.delivery_missions
  set status = p_next_status, updated_at = now()
  where id = v_mission.id
  returning * into v_mission;

  insert into public.delivery_mission_events(
    mission_id, actor_user_id, event_type, from_status, to_status
  ) values (
    v_mission.id, v_uid, 'status_changed',
    case p_next_status when 'pickup_started' then 'assigned'
      when 'picked_up' then 'pickup_started' else 'picked_up' end,
    p_next_status
  );

  insert into public.user_notifications(user_id, event_key, title, body, deep_link)
  values
    (v_mission.client_user_id,
     'delivery-mission:'||v_mission.id||':client:'||p_next_status,
     'Suivi de livraison mis à jour',
     case p_next_status when 'pickup_started' then 'Le livreur se dirige vers le point de collecte.'
       when 'picked_up' then 'Le colis a été récupéré.' else 'Le colis est en route.' end,
     '/client/'),
    (v_mission.driver_user_id,
     'delivery-mission:'||v_mission.id||':driver:'||p_next_status,
     'Mission mise à jour',
     'Le statut de votre mission a été enregistré.',
     '/livreur/');

  return jsonb_build_object(
    'ok', true, 'mission_id', v_mission.id,
    'status', v_mission.status, 'updated_at', v_mission.updated_at
  );
end;
$function$;

revoke all on function public.delivery_record_position(uuid,double precision,double precision,double precision) from public, anon;
revoke all on function public.delivery_advance_mission(uuid,text) from public, anon;
grant execute on function public.delivery_record_position(uuid,double precision,double precision,double precision) to authenticated;
grant execute on function public.delivery_advance_mission(uuid,text) to authenticated;

comment on table public.delivery_driver_positions is
  'Restricted location history. No direct client reads; access only through trusted server-side functions.';
comment on table public.delivery_missions is
  'Mission created only after mutual delivery-fee agreement; completion requires a later verified proof workflow.';
