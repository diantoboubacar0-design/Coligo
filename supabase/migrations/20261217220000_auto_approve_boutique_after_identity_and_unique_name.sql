-- Auto-approve Boutique role and establishment after identity documents are approved
-- and the normalized establishment name is unique.

create unique index if not exists establishments_name_normalized_uidx
on public.establishments (lower(regexp_replace(btrim(name), '\\s+', ' ', 'g')))
where name is not null and btrim(name) <> '';

create or replace function private.try_auto_approve_boutique(p_user uuid)
returns boolean language plpgsql security definer set search_path = ''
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
  select * into v_role from public.user_roles
  where user_id=p_user and role='commerce'
    and requested_establishment_kind='boutique' and status in ('pending','approved')
  for update;
  if v_role.user_id is null or not private.is_verified(p_user) then return false; end if;
  if exists(select 1 from public.user_roles where user_id=p_user
    and role in ('livreur','commerce','entreprise') and role<>'commerce'
    and status in ('pending','approved')) then return false; end if;

  select * into v_selfie from public.identity_verification_documents
  where user_id=p_user and document_type='selfie' order by created_at desc limit 1;
  select * into v_front from public.identity_verification_documents
  where user_id=p_user and document_type in ('identity_document_front','driving_license_front')
  order by created_at desc limit 1;
  if v_front.document_type='identity_document_front' then
    select * into v_back from public.identity_verification_documents
    where user_id=p_user and document_type='identity_document_back' order by created_at desc limit 1;
  elsif v_front.document_type='driving_license_front' then
    select * into v_back from public.identity_verification_documents
    where user_id=p_user and document_type='driving_license_back' order by created_at desc limit 1;
  end if;
  if v_selfie.id is null or v_selfie.status<>'approved'
    or v_front.id is null or v_front.status<>'approved'
    or v_back.id is null or v_back.status<>'approved' then return false; end if;

  select * into v_establishment from public.establishments
  where owner_user_id=p_user and kind='boutique' order by created_at desc limit 1 for update;
  if v_establishment.id is null or nullif(btrim(v_establishment.name),'') is null then return false; end if;
  v_name_key:=lower(regexp_replace(btrim(v_establishment.name), '\\s+', ' ', 'g'));
  if exists(select 1 from public.establishments e where e.id<>v_establishment.id
    and lower(regexp_replace(btrim(e.name), '\\s+', ' ', 'g'))=v_name_key) then return false; end if;

  if v_role.status<>'approved' then
    select to_jsonb(ur) into v_before from public.user_roles ur
    where ur.user_id=p_user and ur.role='commerce' for update;
    update public.user_roles set status='approved',decided_at=now(),decided_by=auth.uid(),decision_reason=null
    where user_id=p_user and role='commerce';
    select to_jsonb(ur) into v_after from public.user_roles ur
    where ur.user_id=p_user and ur.role='commerce';
    perform private.audit('role.approved','user_role',p_user::text||':commerce',null,v_before,v_after);
  end if;

  if v_establishment.status<>'approved' then
    select to_jsonb(e) into v_before from public.establishments e where e.id=v_establishment.id for update;
    update public.establishments set status='approved',decided_at=now(),decided_by=auth.uid(),
      decision_reason='Validation automatique : justificatifs approuvés et nom unique.'
    where id=v_establishment.id;
    select to_jsonb(e) into v_after from public.establishments e where e.id=v_establishment.id;
    perform private.audit('establishment.auto_approved','establishment',v_establishment.id::text,
      'Justificatifs approuvés et nom unique',v_before,v_after);
  end if;
  return true;
end
$function$;
revoke all on function private.try_auto_approve_boutique(uuid) from public,anon,authenticated;

create or replace function public.admin_review_identity_document(p_document_id uuid,p_decision text,p_reason text default null)
returns void language plpgsql security definer set search_path = ''
as $function$
declare v_before jsonb; v_after jsonb; v_user uuid;
begin
  if not private.is_admin() then raise exception 'interdit' using errcode='42501'; end if;
  if p_decision not in ('approved','rejected') then raise exception 'décision invalide'; end if;
  select to_jsonb(d),d.user_id into v_before,v_user
  from public.identity_verification_documents d where d.id=p_document_id and d.status='pending' for update;
  if v_before is null then raise exception 'document introuvable ou déjà examiné'; end if;
  update public.identity_verification_documents set status=p_decision,review_reason=null,
    reviewed_at=now(),reviewed_by=auth.uid() where id=p_document_id;
  select to_jsonb(d) into v_after from public.identity_verification_documents d where d.id=p_document_id;
  perform private.audit('identity.document.'||p_decision,'identity_verification_document',
    p_document_id::text,'Décision administrateur',v_before,v_after);
  if p_decision='approved' then perform private.try_auto_approve_boutique(v_user); end if;
end
$function$;

-- Bring already-approved Boutique files into the new automatic state.
update public.establishments e set status='approved',decided_at=now(),decided_by=null,
  decision_reason='Validation automatique : justificatifs déjà approuvés et nom unique.'
from public.user_roles ur
where ur.user_id=e.owner_user_id and ur.role='commerce'
  and ur.requested_establishment_kind='boutique' and ur.status='approved'
  and e.kind='boutique' and e.status='pending'
  and exists(select 1 from public.identity_verification_documents d
    where d.user_id=e.owner_user_id and d.document_type='selfie' and d.status='approved'
      and d.created_at=(select max(x.created_at) from public.identity_verification_documents x
        where x.user_id=e.owner_user_id and x.document_type='selfie'))
  and exists(select 1 from public.identity_verification_documents d
    where d.user_id=e.owner_user_id and d.document_type='identity_document_front' and d.status='approved'
      and d.created_at=(select max(x.created_at) from public.identity_verification_documents x
        where x.user_id=e.owner_user_id and x.document_type='identity_document_front'))
  and exists(select 1 from public.identity_verification_documents d
    where d.user_id=e.owner_user_id and d.document_type='identity_document_back' and d.status='approved'
      and d.created_at=(select max(x.created_at) from public.identity_verification_documents x
        where x.user_id=e.owner_user_id and x.document_type='identity_document_back'))
  and not exists(select 1 from public.establishments other where other.id<>e.id
    and lower(regexp_replace(btrim(other.name), '\\s+', ' ', 'g'))=
        lower(regexp_replace(btrim(e.name), '\\s+', ' ', 'g')));
