-- Server-authoritative KYC requirements and professional application metadata.
alter table public.user_roles
  add column if not exists requested_establishment_kind text
    check (requested_establishment_kind in ('boutique','restaurant')),
  add column if not exists requested_vehicle_motorized boolean;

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
begin
  if v_uid is null then raise exception 'authentification requise' using errcode = '42501'; end if;
  if p_role not in ('livreur','commerce','entreprise') then
    raise exception 'rôle non demandable' using errcode = '42501'; end if;
  if not private.is_verified(v_uid) then
    raise exception 'e-mail doit être vérifié (confirmation e-mail requise)' using errcode = '42501'; end if;
  if exists (select 1 from public.profiles where id = v_uid and suspended_at is not null) then
    raise exception 'compte suspendu' using errcode = '42501'; end if;

  if p_role = 'commerce' and p_establishment_kind not in ('boutique','restaurant') then
    raise exception 'type établissement requis' using errcode = '22023';
  end if;
  if p_role <> 'commerce' and p_establishment_kind is not null then
    raise exception 'type établissement inattendu' using errcode = '22023';
  end if;
  if p_role = 'livreur' and p_vehicle_motorized is null then
    raise exception 'type de déplacement requis pour le livreur' using errcode = '22023';
  end if;
  if p_role <> 'livreur' and p_vehicle_motorized is not null then
    raise exception 'type de déplacement inattendu' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_uid::text, 0));
  if exists (
    select 1 from public.user_roles
    where user_id = v_uid and role in ('livreur','commerce','entreprise')
      and role <> p_role and status in ('pending','approved')
  ) then
    raise exception 'un seul rôle professionnel est autorisé par adresse e-mail. Ce compte possède déjà une demande ou un rôle actif.' using errcode = '23505';
  end if;

  select status into v_cur from public.user_roles
  where user_id = v_uid and role = p_role for update;

  if v_cur is null then
    insert into public.user_roles(user_id,role,requested_establishment_kind,requested_vehicle_motorized)
    values (v_uid,p_role,p_establishment_kind,p_vehicle_motorized);
  elsif v_cur = 'rejected' then
    update public.user_roles
    set status='pending', requested_at=now(), decided_at=null, decided_by=null,
        decision_reason=null, requested_establishment_kind=p_establishment_kind,
        requested_vehicle_motorized=p_vehicle_motorized
    where user_id=v_uid and role=p_role;
  else
    raise exception 'demande déjà existante (%).', v_cur;
  end if;

  perform private.audit('role.requested','user_role',v_uid::text||':'||p_role::text,null,null,
    jsonb_build_object('status','pending','establishment_kind',p_establishment_kind,
                       'vehicle_motorized',p_vehicle_motorized));
end
$function$;

revoke all on function public.request_role(public.app_role,text,boolean) from public,anon;
grant execute on function public.request_role(public.app_role,text,boolean) to authenticated;

create or replace function public.admin_decide_role(
  p_user uuid,
  p_role public.app_role,
  p_decision public.role_status,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_before jsonb;
  v_after jsonb;
  v_kind text;
  v_motorized boolean;
begin
  if not private.is_admin() then raise exception 'interdit' using errcode = '42501'; end if;
  if p_role = 'admin' then raise exception 'utiliser admin_grant_admin / admin_revoke_admin'; end if;
  if p_decision not in ('approved','rejected','suspended') then raise exception 'décision invalide'; end if;
  if p_user = auth.uid() then raise exception 'impossible d''agir sur son propre compte'; end if;
  if p_reason is null or char_length(btrim(p_reason)) < 3 then raise exception 'motif obligatoire'; end if;

  perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
  if p_decision='approved' then
    if not private.is_verified(p_user) then
      raise exception 'compte non vérifié (confirmation e-mail requise)';
    end if;
    if exists (
      select 1 from public.user_roles
      where user_id=p_user and role in ('livreur','commerce','entreprise')
        and role<>p_role and status in ('pending','approved')
    ) then
      raise exception 'approbation bloquée : ce compte possède déjà une demande ou un rôle professionnel actif.' using errcode='23505';
    end if;

    select requested_establishment_kind,requested_vehicle_motorized
      into v_kind,v_motorized
    from public.user_roles where user_id=p_user and role=p_role for update;

    if p_role='commerce' and v_kind='boutique' then
      if not exists(select 1 from public.identity_verification_documents
        where user_id=p_user and document_type='selfie' and status='approved')
        or not exists(select 1 from public.identity_verification_documents
        where user_id=p_user and document_type='identity_document' and status='approved') then
        raise exception 'approbation bloquée : pour une Boutique, le selfie et la CNIB ou le passeport doivent être approuvés.';
      end if;
    elsif p_role='commerce' and v_kind='restaurant' then
      if not exists(select 1 from public.identity_verification_documents
        where user_id=p_user and document_type='selfie' and status='approved') then
        raise exception 'approbation bloquée : le selfie du responsable doit être approuvé.';
      end if;
    elsif p_role='commerce' then
      raise exception 'approbation bloquée : type de commerce absent ou invalide.';
    elsif p_role='livreur' then
      if not exists(select 1 from public.identity_verification_documents
        where user_id=p_user and document_type='selfie' and status='approved')
        or not exists(select 1 from public.identity_verification_documents
        where user_id=p_user and document_type='identity_document' and status='approved') then
        raise exception 'approbation bloquée : le selfie et la CNIB ou le passeport doivent être approuvés.';
      end if;
      if v_motorized is true and not exists(select 1 from public.identity_verification_documents
        where user_id=p_user and document_type='driving_license' and status='approved') then
        raise exception 'approbation bloquée : le permis de conduire doit être approuvé pour un véhicule motorisé.';
      end if;
      if v_motorized is null then
        raise exception 'approbation bloquée : le type de déplacement du livreur est absent.';
      end if;
    end if;
    -- Enterprise requirements are intentionally unchanged.
  end if;

  select to_jsonb(ur) into v_before from public.user_roles ur
    where user_id=p_user and role=p_role for update;
  if v_before is null then raise exception 'demande introuvable'; end if;

  update public.user_roles set status=p_decision,decided_at=now(),decided_by=auth.uid(),
    decision_reason=btrim(p_reason)
  where user_id=p_user and role=p_role;

  select to_jsonb(ur) into v_after from public.user_roles ur
    where user_id=p_user and role=p_role;
  perform private.audit('role.'||p_decision,'user_role',
    p_user::text||':'||p_role::text,btrim(p_reason),v_before,v_after);
end
$function$;

revoke all on function public.admin_decide_role(uuid,public.app_role,public.role_status,text) from public,anon;
grant execute on function public.admin_decide_role(uuid,public.app_role,public.role_status,text) to authenticated;
