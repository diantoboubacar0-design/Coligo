-- Allow a courier to start heading to the pickup point before payment confirmation.
-- Payment verification remains in place for later handoff/proof progression.
create or replace function public.delivery_advance_mission(p_mission_id uuid, p_next_status text)
returns jsonb
language plpgsql
security definer
set search_path to ''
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

  select * into v_mission from public.delivery_missions where id=p_mission_id for update;
  if not found then raise exception 'mission_not_found'; end if;
  if v_mission.driver_user_id<>v_uid then raise exception 'not_authorized'; end if;
  if not exists(select 1 from public.driver_profiles dp where dp.user_id=v_uid and dp.status='approved') then
    raise exception 'driver_not_approved';
  end if;

  if p_next_status <> 'pickup_started'
     and not private.delivery_mission_has_verified_payment(p_mission_id) then
    raise exception 'payment_required_before_delivery';
  end if;

  v_expected:=case v_mission.status
    when 'assigned' then 'pickup_started'
    when 'pickup_started' then 'picked_up'
    when 'picked_up' then 'in_transit'
    else null end;
  if v_expected is null or v_expected<>p_next_status then raise exception 'invalid_mission_transition'; end if;

  if v_mission.driver_type='private' then
    select max(recorded_at) into v_latest_position
    from public.delivery_driver_positions
    where mission_id=v_mission.id and driver_user_id=v_uid;
    if v_latest_position is null or v_latest_position<now()-interval '2 minutes' then
      raise exception 'fresh_gps_position_required';
    end if;
  end if;

  update public.delivery_missions set status=p_next_status,updated_at=now()
  where id=v_mission.id returning * into v_mission;

  insert into public.delivery_mission_events(mission_id,actor_user_id,event_type,from_status,to_status)
  values(v_mission.id,v_uid,'status_changed',
    case p_next_status when 'pickup_started' then 'assigned'
      when 'picked_up' then 'pickup_started' else 'picked_up' end,p_next_status);

  insert into public.user_notifications(user_id,event_key,title,body,deep_link)
  values
    (v_mission.client_user_id,'delivery-mission:'||v_mission.id||':client:'||p_next_status,
     'Suivi de livraison mis à jour',
     case p_next_status when 'pickup_started' then 'Le livreur se dirige vers le point de collecte.'
       when 'picked_up' then 'Le colis a été récupéré.' else 'Le colis est en route.' end,'/client/'),
    (v_mission.driver_user_id,'delivery-mission:'||v_mission.id||':driver:'||p_next_status,
     'Mission mise à jour','Le statut de votre mission a été enregistré.','/livreur/');

  return jsonb_build_object('ok',true,'mission_id',v_mission.id,'status',v_mission.status,'updated_at',v_mission.updated_at);
end;
$function$;
