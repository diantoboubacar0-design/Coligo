-- Require both sides of the selected identity document for professional accounts.
alter table public.identity_verification_documents
  drop constraint if exists identity_verification_documents_document_type_check;
alter table public.identity_verification_documents
  add constraint identity_verification_documents_document_type_check
  check (document_type in ('selfie','identity_document','driving_license','identity_document_front','identity_document_back','driving_license_front','driving_license_back','business_registration'));

create or replace function public.admin_decide_role(
 p_user uuid,p_role public.app_role,p_decision public.role_status,p_reason text
)
returns void language plpgsql security definer set search_path=''
as $function$
declare
 v_before jsonb;
 v_after jsonb;
 v_kind text;
 v_motorized boolean;
 v_latest_selfie public.identity_verification_documents%rowtype;
 v_latest_front public.identity_verification_documents%rowtype;
 v_latest_back public.identity_verification_documents%rowtype;
begin
 if not private.is_admin() then raise exception 'interdit' using errcode='42501';end if;
 if p_role='admin' then raise exception 'utiliser admin_grant_admin / admin_revoke_admin';end if;
 if p_decision not in ('approved','rejected','suspended') then raise exception 'décision invalide';end if;
 if p_user=auth.uid() then raise exception 'impossible d''agir sur son propre compte';end if;
 if p_reason is null or char_length(btrim(p_reason))<3 then raise exception 'motif obligatoire';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
 if p_decision='approved' then
  if not private.is_verified(p_user) then raise exception 'compte non vérifié (confirmation e-mail requise)';end if;
  if exists(select 1 from public.user_roles where user_id=p_user and role in ('livreur','commerce','entreprise') and role<>p_role and status in ('pending','approved')) then
   raise exception 'approbation bloquée : ce compte possède déjà une demande ou un rôle professionnel actif.' using errcode='23505';
  end if;
  select requested_establishment_kind,requested_vehicle_motorized into v_kind,v_motorized
   from public.user_roles where user_id=p_user and role=p_role for update;
  if p_role='commerce' and (v_kind is null or v_kind not in ('boutique','restaurant')) then
   raise exception 'approbation bloquée : type de commerce absent ou invalide.';
  end if;
  if p_role in ('livreur','commerce') then
   select * into v_latest_selfie from public.identity_verification_documents where user_id=p_user and document_type='selfie' order by created_at desc limit 1;
   select * into v_latest_front from public.identity_verification_documents where user_id=p_user and document_type in ('identity_document_front','driving_license_front') order by created_at desc limit 1;
   if v_latest_front.document_type='identity_document_front' then
    select * into v_latest_back from public.identity_verification_documents where user_id=p_user and document_type='identity_document_back' order by created_at desc limit 1;
   elsif v_latest_front.document_type='driving_license_front' then
    select * into v_latest_back from public.identity_verification_documents where user_id=p_user and document_type='driving_license_back' order by created_at desc limit 1;
   end if;
   if v_latest_selfie.id is null or v_latest_selfie.status<>'approved' then raise exception 'approbation bloquée : le dernier selfie du responsable/candidat doit être approuvé.';end if;
   if v_latest_front.id is null or v_latest_back.id is null then raise exception 'approbation bloquée : les photos recto et verso de la même pièce (CNIB, passeport ou permis) sont obligatoires.';end if;
   if v_latest_front.status<>'approved' or v_latest_back.status<>'approved' then raise exception 'approbation bloquée : les photos recto et verso doivent être approuvées.';end if;
  end if;
  if p_role='livreur' and v_motorized is null then raise exception 'approbation bloquée : le type de déplacement du livreur est absent.';end if;
  -- Enterprise requirements are intentionally unchanged.
 end if;
 select to_jsonb(ur) into v_before from public.user_roles ur where user_id=p_user and role=p_role for update;
 if v_before is null then raise exception 'demande introuvable';end if;
 update public.user_roles set status=p_decision,decided_at=now(),decided_by=auth.uid(),decision_reason=btrim(p_reason) where user_id=p_user and role=p_role;
 select to_jsonb(ur) into v_after from public.user_roles ur where user_id=p_user and role=p_role;
 perform private.audit('role.'||p_decision,'user_role',p_user::text||':'||p_role::text,btrim(p_reason),v_before,v_after);
end
$function$;
revoke all on function public.admin_decide_role(uuid,public.app_role,public.role_status,text) from public,anon;
grant execute on function public.admin_decide_role(uuid,public.app_role,public.role_status,text) to authenticated;
