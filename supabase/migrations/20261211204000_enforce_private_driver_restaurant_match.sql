-- Private couriers are attached to one approved restaurant owner.
-- A private driver may only receive a mission for that exact restaurant.
create or replace function public.delivery_create_mission_after_lock()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_driver public.driver_profiles%rowtype;
  v_kind text;
  v_establishment_owner uuid;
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
    select e.kind, e.owner_user_id
      into v_kind, v_establishment_owner
    from public.orders o
    join public.establishments e on e.id = o.establishment_id
    where o.id = new.order_id;
  end if;

  if v_driver.driver_type = 'private' then
    if new.order_id is null
       or v_kind is distinct from 'restaurant'
       or v_establishment_owner is distinct from v_driver.company_user_id then
      raise exception 'private_driver_restaurant_mismatch';
    end if;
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
