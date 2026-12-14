create or replace function private.delivery_mission_has_verified_payment(p_mission_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $function$
  select exists (
    select 1 from public.delivery_missions m
    join public.delivery_requests r on r.id=m.request_id
    where m.id=p_mission_id and (
      (r.request_type='marketplace' and m.order_id is not null and exists (
        select 1 from public.orders o
        join public.coligo_payment_orders p on p.order_id=o.id and p.reference=o.payment_reference
        where o.id=m.order_id and o.status='paid' and o.paid_at is not null
          and p.status='paid' and p.paid_at is not null and p.currency='XOF'
          and p.amount_paid_xof=p.amount_xof
      ))
      or (r.request_type='enterprise' and exists (
        select 1 from public.coligo_payment_orders p
        where p.metadata->>'enterprise_request_id'=r.id::text
          and p.status='paid' and p.paid_at is not null and p.currency='XOF'
          and p.amount_paid_xof=p.amount_xof and p.delivery_fee_xof=r.accepted_fee_xof
      ))
      or (r.request_type='personal' and exists (
        select 1 from public.coligo_payment_orders p
        where p.metadata->>'personal_request_id'=r.id::text
          and p.status='paid' and p.paid_at is not null and p.currency='XOF'
          and p.amount_paid_xof=p.amount_xof and p.product_amount_xof=0
          and p.delivery_fee_xof=r.accepted_fee_xof
      ))
    )
  );
$function$;
revoke all on function private.delivery_mission_has_verified_payment(uuid) from public,anon,authenticated;

create or replace function public.delivery_issue_recipient_code(p_mission_id uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $function$
declare
  v_uid uuid:=auth.uid(); v_mission public.delivery_missions%rowtype;
  v_code text; v_now timestamptz:=now();
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  select * into v_mission from public.delivery_missions where id=p_mission_id for update;
  if not found then raise exception 'mission_not_found'; end if;
  if v_mission.client_user_id<>v_uid then raise exception 'not_authorized'; end if;
  if not private.delivery_mission_has_verified_payment(p_mission_id) then
    raise exception 'payment_required_before_recipient_code';
  end if;
  if v_mission.status not in ('picked_up','in_transit') then raise exception 'recipient_code_not_available_yet'; end if;
  if exists(select 1 from public.delivery_mission_proofs p where p.mission_id=p_mission_id and p.code_issued_at>v_now-interval '30 seconds') then
    raise exception 'please_wait_before_regenerating_code';
  end if;
  v_code:=upper(substr(replace(gen_random_uuid()::text,'-',''),1,12));
  insert into public.delivery_mission_proofs(mission_id,recipient_code_hash,code_issued_at,code_expires_at,failed_attempts,photo_path,verified_at,updated_at)
  values(p_mission_id,encode(sha256(convert_to(v_code,'UTF8')),'hex'),v_now,v_now+interval '2 hours',0,null,null,v_now)
  on conflict(mission_id) do update set recipient_code_hash=excluded.recipient_code_hash,
    code_issued_at=excluded.code_issued_at,code_expires_at=excluded.code_expires_at,
    failed_attempts=0,photo_path=null,verified_at=null,updated_at=v_now;
  insert into public.delivery_mission_events(mission_id,actor_user_id,event_type,metadata)
  values(p_mission_id,v_uid,'recipient_code_issued',jsonb_build_object('expires_at',v_now+interval '2 hours'));
  return jsonb_build_object('ok',true,'mission_id',p_mission_id,'recipient_code',v_code,'expires_at',v_now+interval '2 hours');
end;
$function$;
revoke all on function public.delivery_issue_recipient_code(uuid) from public,anon;
grant execute on function public.delivery_issue_recipient_code(uuid) to authenticated;

create or replace function public.delivery_advance_mission(p_mission_id uuid,p_next_status text)
returns jsonb language plpgsql security definer set search_path = ''
as $function$
declare
  v_uid uuid:=auth.uid(); v_mission public.delivery_missions%rowtype;
  v_latest_position timestamptz; v_expected text;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if p_next_status is null or p_next_status not in ('pickup_started','picked_up','in_transit') then raise exception 'invalid_mission_transition'; end if;
  select * into v_mission from public.delivery_missions where id=p_mission_id for update;
  if not found then raise exception 'mission_not_found'; end if;
  if v_mission.driver_user_id<>v_uid then raise exception 'not_authorized'; end if;
  if not exists(select 1 from public.driver_profiles dp where dp.user_id=v_uid and dp.status='approved') then raise exception 'driver_not_approved'; end if;
  if not private.delivery_mission_has_verified_payment(p_mission_id) then raise exception 'payment_required_before_delivery'; end if;
  v_expected:=case v_mission.status when 'assigned' then 'pickup_started' when 'pickup_started' then 'picked_up' when 'picked_up' then 'in_transit' else null end;
  if v_expected is null or v_expected<>p_next_status then raise exception 'invalid_mission_transition'; end if;
  if v_mission.driver_type='private' then
    select max(recorded_at) into v_latest_position from public.delivery_driver_positions
    where mission_id=v_mission.id and driver_user_id=v_uid;
    if v_latest_position is null or v_latest_position<now()-interval '2 minutes' then raise exception 'fresh_gps_position_required'; end if;
  end if;
  update public.delivery_missions set status=p_next_status,updated_at=now() where id=v_mission.id returning * into v_mission;
  insert into public.delivery_mission_events(mission_id,actor_user_id,event_type,from_status,to_status)
  values(v_mission.id,v_uid,'status_changed',case p_next_status when 'pickup_started' then 'assigned' when 'picked_up' then 'pickup_started' else 'picked_up' end,p_next_status);
  insert into public.user_notifications(user_id,event_key,title,body,deep_link) values
    (v_mission.client_user_id,'delivery-mission:'||v_mission.id||':client:'||p_next_status,'Suivi de livraison mis à jour',
     case p_next_status when 'pickup_started' then 'Le livreur se dirige vers le point de collecte.' when 'picked_up' then 'Le colis a été récupéré.' else 'Le colis est en route.' end,'/client/'),
    (v_mission.driver_user_id,'delivery-mission:'||v_mission.id||':driver:'||p_next_status,'Mission mise à jour','Le statut de votre mission a été enregistré.','/livreur/');
  return jsonb_build_object('ok',true,'mission_id',v_mission.id,'status',v_mission.status,'updated_at',v_mission.updated_at);
end;
$function$;
revoke all on function public.delivery_advance_mission(uuid,text) from public,anon;
grant execute on function public.delivery_advance_mission(uuid,text) to authenticated;

update public.delivery_mission_proofs p
set recipient_code_hash=null,code_issued_at=null,code_expires_at=null,failed_attempts=0,updated_at=now()
from public.delivery_missions m
where m.id=p.mission_id and p.recipient_code_hash is not null
  and not private.delivery_mission_has_verified_payment(m.id);
