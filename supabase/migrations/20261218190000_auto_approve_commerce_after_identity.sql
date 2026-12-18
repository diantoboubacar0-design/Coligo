-- Auto-approve Boutique and Restaurant establishments once the owner's
-- latest required identity documents are approved and the establishment name is unique.
-- Keep the existing private helper name for compatibility with the identity-review RPC.

create or replace function private.try_auto_approve_boutique(p_user uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_role public.user_roles%rowtype;
  v_establishment public.establishments%rowtype;
  v_selfie public.identity_verification_documents%rowtype;
  v_front public.identity_verification_documents%rowtype;
  v_back public.identity_verification_documents%rowtype;
  v_before jsonb;
  v_after jsonb;
  v_name_key text;
begin
  select * into v_role
  from public.user_roles
  where user_id = p_user
    and role = 'commerce'
    and requested_establishment_kind in ('boutique','restaurant')
    and status in ('pending','approved')
  for update;

  if v_role.user_id is null or not private.is_verified(p_user) then
    return false;
  end if;

  if exists (
    select 1 from public.user_roles
    where user_id = p_user
      and role in ('livreur','entreprise')
      and status in ('pending','approved')
  ) then
    return false;
  end if;

  select * into v_selfie
  from public.identity_verification_documents
  where user_id = p_user and document_type = 'selfie'
  order by created_at desc
  limit 1;

  -- Accept CNIB/passport or driving licence, but the recto and verso must
  -- belong to the same document type and both latest submissions must be approved.
  select * into v_front
  from public.identity_verification_documents
  where user_id = p_user
    and document_type in ('identity_document_front','driving_license_front')
  order by created_at desc
  limit 1;

  if v_front.document_type = 'identity_document_front' then
    select * into v_back
    from public.identity_verification_documents
    where user_id = p_user and document_type = 'identity_document_back'
    order by created_at desc
    limit 1;
  elsif v_front.document_type = 'driving_license_front' then
    select * into v_back
    from public.identity_verification_documents
    where user_id = p_user and document_type = 'driving_license_back'
    order by created_at desc
    limit 1;
  end if;

  if v_selfie.id is null or v_selfie.status <> 'approved'
    or v_front.id is null or v_front.status <> 'approved'
    or v_back.id is null or v_back.status <> 'approved' then
    return false;
  end if;

  select * into v_establishment
  from public.establishments
  where owner_user_id = p_user
    and kind = v_role.requested_establishment_kind
  order by created_at desc
  limit 1
  for update;

  if v_establishment.id is null
    or nullif(btrim(v_establishment.name),'') is null then
    return false;
  end if;

  v_name_key := lower(regexp_replace(btrim(v_establishment.name), '\\s+', ' ', 'g'));
  if exists (
    select 1 from public.establishments e
    where e.id <> v_establishment.id
      and lower(regexp_replace(btrim(e.name), '\\s+', ' ', 'g')) = v_name_key
  ) then
    return false;
  end if;

  if v_role.status <> 'approved' then
    select to_jsonb(ur) into v_before
    from public.user_roles ur
    where ur.user_id = p_user and ur.role = 'commerce'
    for update;

    update public.user_roles
    set status = 'approved',
        decided_at = now(),
        decided_by = auth.uid(),
        decision_reason = null
    where user_id = p_user and role = 'commerce';

    select to_jsonb(ur) into v_after
    from public.user_roles ur
    where ur.user_id = p_user and ur.role = 'commerce';

    perform private.audit(
      'role.approved',
      'user_role',
      p_user::text || ':commerce',
      'Justificatifs approuvés et établissement unique.',
      v_before,
      v_after
    );
  end if;

  if v_establishment.status <> 'approved' then
    select to_jsonb(e) into v_before
    from public.establishments e
    where e.id = v_establishment.id
    for update;

    update public.establishments
    set status = 'approved',
        decided_at = now(),
        decided_by = auth.uid(),
        decision_reason = 'Validation automatique : justificatifs approuvés et nom unique.',
        updated_at = now()
    where id = v_establishment.id;

    select to_jsonb(e) into v_after
    from public.establishments e
    where e.id = v_establishment.id;

    perform private.audit(
      'establishment.auto_approved',
      'establishment',
      v_establishment.id::text,
      'Justificatifs approuvés et nom unique',
      v_before,
      v_after
    );
  end if;

  return true;
end
$function$;

revoke all on function private.try_auto_approve_boutique(uuid)
  from public, anon, authenticated;

-- Re-run the same server-side approval check when either type of establishment
-- is first created or its name is changed.
create or replace function private.auto_approve_boutique_on_name_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if new.kind in ('boutique','restaurant')
    and (tg_op = 'INSERT' or old.name is distinct from new.name) then
    perform private.try_auto_approve_boutique(new.owner_user_id);
  end if;
  return new;
end
$function$;

revoke all on function private.auto_approve_boutique_on_name_change()
  from public, anon, authenticated;

drop trigger if exists establishments_auto_approve_boutique_name on public.establishments;
create trigger establishments_auto_approve_boutique_name
after insert or update of name on public.establishments
for each row
execute function private.auto_approve_boutique_on_name_change();

-- Repair existing Restaurant accounts whose documents were already approved
-- but whose establishment was left waiting for a second manual approval.
select private.try_auto_approve_boutique(ur.user_id)
from public.user_roles ur
where ur.role = 'commerce'
  and ur.requested_establishment_kind in ('boutique','restaurant')
  and ur.status in ('pending','approved')
  and exists (
    select 1 from public.establishments e
    where e.owner_user_id = ur.user_id
      and e.kind = ur.requested_establishment_kind
      and e.status = 'pending'
  );
