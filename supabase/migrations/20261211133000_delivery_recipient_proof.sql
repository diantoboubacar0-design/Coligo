-- Phase 3: recipient code + private photo proof + server-verified completion.
-- Additive migration only. Do not apply to any remote project without explicit approval.

create table if not exists public.delivery_mission_proofs (
  mission_id uuid primary key references public.delivery_missions(id) on delete cascade,
  recipient_code_hash text,
  code_issued_at timestamptz,
  code_expires_at timestamptz,
  failed_attempts integer not null default 0 check (failed_attempts between 0 and 5),
  photo_path text,
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.delivery_mission_proofs enable row level security;
revoke all on public.delivery_mission_proofs from anon, authenticated;
-- No direct SELECT policy: the table contains a one-way recipient-code hash.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'delivery-proofs',
  'delivery-proofs',
  false,
  10485760,
  array['image/jpeg','image/png','image/webp']::text[]
)
on conflict (id) do update
set public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists delivery_proof_photo_upload_driver on storage.objects;
create policy delivery_proof_photo_upload_driver on storage.objects
for insert to authenticated
with check (
  bucket_id = 'delivery-proofs'
  and (storage.foldername(name))[2] = (select auth.uid())::text
  and exists (
    select 1
    from public.delivery_missions m
    where m.id::text = (storage.foldername(name))[1]
      and m.driver_user_id = (select auth.uid())
      and m.photo_required = true
      and m.status = 'in_transit'
  )
);

drop policy if exists delivery_proof_photo_delete_driver on storage.objects;
create policy delivery_proof_photo_delete_driver on storage.objects
for delete to authenticated
using (
  bucket_id = 'delivery-proofs'
  and (storage.foldername(name))[2] = (select auth.uid())::text
  and exists (
    select 1
    from public.delivery_missions m
    where m.id::text = (storage.foldername(name))[1]
      and m.driver_user_id = (select auth.uid())
      and m.photo_required = true
      and m.status = 'in_transit'
  )
);

drop policy if exists delivery_proof_photo_read_participants on storage.objects;
create policy delivery_proof_photo_read_participants on storage.objects
for select to authenticated
using (
  bucket_id = 'delivery-proofs'
  and exists (
    select 1
    from public.delivery_missions m
    where m.id::text = (storage.foldername(name))[1]
      and (
        m.client_user_id = (select auth.uid())
        or m.driver_user_id = (select auth.uid())
        or (select private.is_admin())
      )
  )
);

create or replace function public.delivery_issue_recipient_code(
  p_mission_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_mission public.delivery_missions%rowtype;
  v_code text;
  v_now timestamptz := now();
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;

  select * into v_mission
  from public.delivery_missions
  where id = p_mission_id
  for update;

  if not found then raise exception 'mission_not_found'; end if;
  if v_mission.client_user_id <> v_uid then raise exception 'not_authorized'; end if;
  if v_mission.status not in ('picked_up','in_transit') then
    raise exception 'recipient_code_not_available_yet';
  end if;
  if v_mission.status in ('completed','cancelled') then
    raise exception 'mission_not_active';
  end if;

  -- Rate-limit every issuance, including expired or exhausted codes, so
  -- repeated renewals cannot bypass the per-code attempt limit.
  if exists (
    select 1 from public.delivery_mission_proofs p
    where p.mission_id = p_mission_id
      and p.code_issued_at > v_now - interval '30 seconds'
  ) then
    raise exception 'please_wait_before_regenerating_code';
  end if;

  v_code := upper(substr(replace(gen_random_uuid()::text,'-',''),1,12));

  insert into public.delivery_mission_proofs(
    mission_id, recipient_code_hash, code_issued_at, code_expires_at,
    failed_attempts, photo_path, verified_at, updated_at
  ) values (
    p_mission_id,
    encode(sha256(convert_to(v_code,'UTF8')),'hex'),
    v_now,
    v_now + interval '2 hours',
    0, null, null, v_now
  )
  on conflict (mission_id) do update set
    recipient_code_hash = excluded.recipient_code_hash,
    code_issued_at = excluded.code_issued_at,
    code_expires_at = excluded.code_expires_at,
    failed_attempts = 0,
    photo_path = null,
    verified_at = null,
    updated_at = v_now;

  insert into public.delivery_mission_events(
    mission_id, actor_user_id, event_type, metadata
  ) values (
    p_mission_id, v_uid, 'recipient_code_issued',
    jsonb_build_object('expires_at', v_now + interval '2 hours')
  );

  return jsonb_build_object(
    'ok', true,
    'mission_id', p_mission_id,
    'recipient_code', v_code,
    'expires_at', v_now + interval '2 hours'
  );
end;
$function$;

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

create or replace function public.delivery_get_mission_proof(
  p_mission_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_mission public.delivery_missions%rowtype;
  v_proof public.delivery_mission_proofs%rowtype;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;

  select * into v_mission
  from public.delivery_missions
  where id = p_mission_id;

  if not found then raise exception 'mission_not_found'; end if;
  if v_mission.client_user_id <> v_uid
     and v_mission.driver_user_id <> v_uid
     and not private.is_admin() then
    raise exception 'not_authorized';
  end if;

  select * into v_proof
  from public.delivery_mission_proofs
  where mission_id = p_mission_id;

  return jsonb_build_object(
    'ok', true,
    'photo_path', case when v_proof.verified_at is not null then v_proof.photo_path else null end,
    'verified_at', v_proof.verified_at,
    'photo_attached', v_proof.verified_at is not null and v_proof.photo_path is not null
  );
end;
$function$;

revoke all on function public.delivery_issue_recipient_code(uuid) from public, anon;
revoke all on function public.delivery_verify_recipient_proof(uuid,text,text) from public, anon;
revoke all on function public.delivery_get_mission_proof(uuid) from public, anon;
grant execute on function public.delivery_issue_recipient_code(uuid) to authenticated;
grant execute on function public.delivery_verify_recipient_proof(uuid,text,text) to authenticated;
grant execute on function public.delivery_get_mission_proof(uuid) to authenticated;

comment on table public.delivery_mission_proofs is
  'Restricted proof ledger. Recipient code is stored only as SHA-256 hash; raw code is returned only to the client.';
