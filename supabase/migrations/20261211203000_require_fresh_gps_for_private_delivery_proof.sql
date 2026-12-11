-- Require a fresh server-recorded GPS position at the final handoff step
-- for private couriers. Earlier mission-step GPS may be stale by the time
-- the recipient code is entered.
create or replace function public.delivery_verify_recipient_proof(
  p_mission_id uuid,
  p_recipient_code text,
  p_photo_path text default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_mission public.delivery_missions%rowtype;
  v_proof public.delivery_mission_proofs%rowtype;
  v_now timestamptz := now();
  v_expected_prefix text;
  v_photo_attached boolean := false;
  v_latest_position timestamptz;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if p_recipient_code is null or length(btrim(p_recipient_code)) < 8
     or length(btrim(p_recipient_code)) > 32 then
    raise exception 'invalid_recipient_code';
  end if;

  select * into v_mission
  from public.delivery_missions
  where id = p_mission_id
  for update;

  if not found then raise exception 'mission_not_found'; end if;
  if v_mission.driver_user_id <> v_uid then raise exception 'not_authorized'; end if;
  if v_mission.status <> 'in_transit' then raise exception 'mission_not_ready_for_completion'; end if;

  if v_mission.driver_type = 'private' then
    select max(recorded_at) into v_latest_position
    from public.delivery_driver_positions
    where mission_id = v_mission.id
      and driver_user_id = v_uid;
    if v_latest_position is null or v_latest_position < v_now - interval '2 minutes' then
      raise exception 'fresh_gps_position_required';
    end if;
  end if;

  select * into v_proof
  from public.delivery_mission_proofs
  where mission_id = p_mission_id
  for update;

  if not found or v_proof.recipient_code_hash is null then
    raise exception 'recipient_code_not_issued';
  end if;
  if v_proof.verified_at is not null then
    raise exception 'proof_already_verified';
  end if;
  if v_proof.code_expires_at is null or v_proof.code_expires_at <= v_now then
    raise exception 'recipient_code_expired';
  end if;
  if v_proof.failed_attempts >= 5 then
    raise exception 'recipient_code_attempts_exceeded';
  end if;

  if v_mission.photo_required then
    v_expected_prefix := p_mission_id::text || '/' || v_uid::text || '/';
    if p_photo_path is null or left(p_photo_path, length(v_expected_prefix)) <> v_expected_prefix then
      raise exception 'delivery_photo_required';
    end if;
    if not exists (
      select 1 from storage.objects o
      where o.bucket_id = 'delivery-proofs'
        and o.name = p_photo_path
    ) then
      raise exception 'delivery_photo_not_found';
    end if;
    v_photo_attached := true;
  elsif p_photo_path is not null then
    raise exception 'photo_not_expected_for_this_driver_type';
  end if;

  if encode(sha256(convert_to(upper(btrim(p_recipient_code)),'UTF8')),'hex')
     <> v_proof.recipient_code_hash then
    update public.delivery_mission_proofs
    set failed_attempts = least(failed_attempts + 1, 5), updated_at = v_now
    where mission_id = p_mission_id;
    insert into public.delivery_mission_events(
      mission_id, actor_user_id, event_type, metadata
    ) values (
      p_mission_id, v_uid, 'recipient_code_rejected',
      jsonb_build_object('attempts', least(v_proof.failed_attempts + 1, 5))
    );
    return jsonb_build_object(
      'ok', false,
      'error', 'recipient_code_invalid',
      'attempts_remaining', greatest(0, 4 - v_proof.failed_attempts)
    );
  end if;

  update public.delivery_mission_proofs
  set photo_path = case when v_photo_attached then p_photo_path else null end,
      verified_at = v_now,
      updated_at = v_now
  where mission_id = p_mission_id;

  update public.delivery_missions
  set status = 'completed',
      completed_at = v_now,
      updated_at = v_now
  where id = p_mission_id;

  insert into public.delivery_mission_events(
    mission_id, actor_user_id, event_type, from_status, to_status, metadata
  ) values (
    p_mission_id, v_uid, 'delivery_proof_verified',
    'in_transit', 'completed',
    jsonb_build_object('photo_attached', v_photo_attached, 'verified_at', v_now)
  );

  insert into public.user_notifications(user_id, event_key, title, body, deep_link)
  values
    (v_mission.client_user_id,
     'delivery-mission:'||v_mission.id||':client:completed',
     'Livraison terminée', 'Le code destinataire a été vérifié et la livraison est terminée.', '/client/'),
    (v_mission.driver_user_id,
     'delivery-mission:'||v_mission.id||':driver:completed',
     'Mission terminée', 'La preuve de livraison a été vérifiée.', '/livreur/');

  return jsonb_build_object(
    'ok', true,
    'mission_id', p_mission_id,
    'status', 'completed',
    'verified_at', v_now,
    'photo_attached', v_photo_attached
  );
end;
$function$;
