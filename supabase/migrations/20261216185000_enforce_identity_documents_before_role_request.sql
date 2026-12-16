create or replace function public.request_role(
  p_role public.app_role,
  p_establishment_kind text default null,
  p_vehicle_motorized boolean default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_cur public.role_status;
  v_has_selfie boolean;
  v_has_identity_front boolean;
  v_has_identity_back boolean;
  v_has_license_front boolean;
  v_has_license_back boolean;
begin
  if v_uid is null then raise exception 'authentification requise' using errcode='42501'; end if;
  if p_role not in ('livreur','commerce','entreprise') then raise exception 'rôle non demandable' using errcode='42501'; end if;
  if not private.is_verified(v_uid) then raise exception 'e-mail doit être vérifié (confirmation e-mail requise)' using errcode='42501'; end if;
  if exists(select 1 from public.profiles where id=v_uid and suspended_at is not null) then raise exception 'compte suspendu' using errcode='42501'; end if;
  if p_role='commerce' and p_establishment_kind not in ('boutique','restaurant') then raise exception 'type établissement requis' using errcode='22023'; end if;
  if p_role<>'commerce' and p_establishment_kind is not null then raise exception 'type établissement inattendu' using errcode='22023'; end if;
  if p_role='livreur' and p_vehicle_motorized is null then raise exception 'type de déplacement requis pour le livreur' using errcode='22023'; end if;
  if p_role<>'livreur' and p_vehicle_motorized is not null then raise exception 'type de déplacement inattendu' using errcode='22023'; end if;

  if p_role in ('livreur','commerce') then
    select
      coalesce(bool_or(document_type='selfie'),false),
      coalesce(bool_or(document_type='identity_document_front'),false),
      coalesce(bool_or(document_type='identity_document_back'),false),
      coalesce(bool_or(document_type='driving_license_front'),false),
      coalesce(bool_or(document_type='driving_license_back'),false)
    into v_has_selfie,v_has_identity_front,v_has_identity_back,v_has_license_front,v_has_license_back
    from public.identity_verification_documents where user_id=v_uid;
    if not v_has_selfie then raise exception 'Justificatif manquant : selfie du responsable/candidat.' using errcode='23514'; end if;
    if not ((v_has_identity_front and v_has_identity_back) or (v_has_license_front and v_has_license_back)) then
      raise exception 'Justificatifs manquants : recto et verso de la même pièce d’identité (CNIB/passeport ou permis).' using errcode='23514';
    end if;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_uid::text,0));
  if exists(select 1 from public.user_roles where user_id=v_uid and role in ('livreur','commerce','entreprise') and role<>p_role and status in ('pending','approved')) then
    raise exception 'un seul rôle professionnel est autorisé par adresse e-mail. Ce compte possède déjà une demande ou un rôle actif.' using errcode='23505';
  end if;
  select status into v_cur from public.user_roles where user_id=v_uid and role=p_role for update;
  if v_cur is null then
    insert into public.user_roles(user_id,role,requested_establishment_kind,requested_vehicle_motorized) values(v_uid,p_role,p_establishment_kind,p_vehicle_motorized);
  elsif v_cur='rejected' then
    update public.user_roles set status='pending',requested_at=now(),decided_at=null,decided_by=null,decision_reason=null,
      requested_establishment_kind=p_establishment_kind,requested_vehicle_motorized=p_vehicle_motorized
    where user_id=v_uid and role=p_role;
  else raise exception 'demande déjà existante (%).',v_cur;
  end if;
  perform private.audit('role.requested','user_role',v_uid::text||':'||p_role::text,null,null,
    jsonb_build_object('status','pending','establishment_kind',p_establishment_kind,'vehicle_motorized',p_vehicle_motorized));
end
$function$;
