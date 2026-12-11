-- Remove the legacy one-argument request path and require the newest submission to be approved.
drop function if exists public.request_role(public.app_role);

create or replace function public.admin_decide_role(
 p_user uuid,p_role public.app_role,p_decision public.role_status,p_reason text
)
returns void language plpgsql security definer set search_path=''
as $function$
declare v_before jsonb;v_after jsonb;v_kind text;v_motorized boolean;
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
  if p_role='commerce' and v_kind='boutique' then
   if not exists(select 1 from public.identity_verification_documents d where d.user_id=p_user and d.document_type='selfie'
     and d.id=(select d2.id from public.identity_verification_documents d2 where d2.user_id=p_user and d2.document_type='selfie' order by d2.created_at desc limit 1) and d.status='approved')
    or not exists(select 1 from public.identity_verification_documents d where d.user_id=p_user and d.document_type='identity_document'
     and d.id=(select d2.id from public.identity_verification_documents d2 where d2.user_id=p_user and d2.document_type='identity_document' order by d2.created_at desc limit 1) and d.status='approved') then
    raise exception 'approbation bloquée : pour une Boutique, le dernier selfie et la dernière CNIB ou le dernier passeport doivent être approuvés.';
   end if;
  elsif p_role='commerce' and v_kind='restaurant' then
   if not exists(select 1 from public.identity_verification_documents d where d.user_id=p_user and d.document_type='selfie'
     and d.id=(select d2.id from public.identity_verification_documents d2 where d2.user_id=p_user and d2.document_type='selfie' order by d2.created_at desc limit 1) and d.status='approved') then
    raise exception 'approbation bloquée : le dernier selfie du responsable doit être approuvé.';
   end if;
  elsif p_role='commerce' then raise exception 'approbation bloquée : type de commerce absent ou invalide.';
  elsif p_role='livreur' then
   if not exists(select 1 from public.identity_verification_documents d where d.user_id=p_user and d.document_type='selfie'
     and d.id=(select d2.id from public.identity_verification_documents d2 where d2.user_id=p_user and d2.document_type='selfie' order by d2.created_at desc limit 1) and d.status='approved')
    or not exists(select 1 from public.identity_verification_documents d where d.user_id=p_user and d.document_type='identity_document'
     and d.id=(select d2.id from public.identity_verification_documents d2 where d2.user_id=p_user and d2.document_type='identity_document' order by d2.created_at desc limit 1) and d.status='approved') then
    raise exception 'approbation bloquée : le dernier selfie et la dernière CNIB ou le dernier passeport doivent être approuvés.';
   end if;
   if v_motorized is true and not exists(select 1 from public.identity_verification_documents d where d.user_id=p_user and d.document_type='driving_license'
     and d.id=(select d2.id from public.identity_verification_documents d2 where d2.user_id=p_user and d2.document_type='driving_license' order by d2.created_at desc limit 1) and d.status='approved') then
    raise exception 'approbation bloquée : le dernier permis de conduire doit être approuvé pour un véhicule motorisé.';
   end if;
   if v_motorized is null then raise exception 'approbation bloquée : le type de déplacement du livreur est absent.';end if;
  end if;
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

create or replace function public.admin_review_identity_document(p_document_id uuid,p_decision text,p_reason text)
returns void language plpgsql security definer set search_path=''
as $function$
declare v_before jsonb;v_after jsonb;
begin
 if not private.is_admin() then raise exception 'interdit' using errcode='42501';end if;
 if p_decision not in ('approved','rejected') then raise exception 'décision invalide';end if;
 if p_reason is null or char_length(btrim(p_reason))<3 then raise exception 'motif obligatoire';end if;
 select to_jsonb(d) into v_before from public.identity_verification_documents d where d.id=p_document_id and d.status='pending' for update;
 if v_before is null then raise exception 'document introuvable ou déjà examiné';end if;
 update public.identity_verification_documents set status=p_decision,review_reason=btrim(p_reason),reviewed_at=now(),reviewed_by=auth.uid() where id=p_document_id;
 select to_jsonb(d) into v_after from public.identity_verification_documents d where d.id=p_document_id;
 perform private.audit('identity.document.'||p_decision,'identity_verification_document',p_document_id::text,btrim(p_reason),v_before,v_after);
end
$function$;
revoke all on function public.admin_review_identity_document(uuid,text,text) from public,anon;
grant execute on function public.admin_review_identity_document(uuid,text,text) to authenticated;
