-- Correctif auth: abandon SMS/phone verification. Email confirmation is sufficient for ordinary users.
-- Admins require: approved admin role + email verified + MFA AAL2 (TOTP). No SMS/Twilio dependency.
-- Non-destructive: CREATE OR REPLACE only.

create or replace function private.is_verified(p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select coalesce((select u.email_confirmed_at is not null
                     from auth.users u where u.id = p_uid), false);
$function$;

-- Admin access requires manual approved admin role + verified email + MFA AAL2.
create or replace function private.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select auth.uid() is not null
     and private.has_role(auth.uid(), 'admin'::public.app_role)
     and private.is_verified(auth.uid())
     and coalesce((auth.jwt() ->> 'aal'), '') = 'aal2';
$function$;

create or replace function public.request_role(p_role public.app_role)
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
  select status into v_cur from public.user_roles where user_id = v_uid and role = p_role for update;
  if v_cur is null then
    insert into public.user_roles(user_id, role) values (v_uid, p_role);
  elsif v_cur = 'rejected' then
    update public.user_roles set status='pending', requested_at=now(), decided_at=null, decided_by=null, decision_reason=null
      where user_id = v_uid and role = p_role;
  else
    raise exception 'demande déjà existante (%).', v_cur;
  end if;
  perform private.audit('role.requested','user_role', v_uid::text||':'||p_role::text, null, null,
    jsonb_build_object('status','pending'));
end
$function$;

create or replace function public.admin_decide_role(p_user uuid, p_role public.app_role, p_decision public.role_status, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare v_before jsonb; v_after jsonb;
begin
  if not private.is_admin() then raise exception 'interdit' using errcode = '42501'; end if;
  if p_role = 'admin' then raise exception 'utiliser admin_grant_admin / admin_revoke_admin'; end if;
  if p_decision not in ('approved','rejected','suspended') then raise exception 'décision invalide'; end if;
  if p_user = auth.uid() then raise exception 'impossible d''agir sur son propre compte'; end if;
  if p_reason is null or char_length(btrim(p_reason)) < 3 then raise exception 'motif obligatoire'; end if;
  if p_decision = 'approved' and not private.is_verified(p_user) then
    raise exception 'compte non vérifié (confirmation e-mail requise)'; end if;
  select to_jsonb(ur) into v_before from public.user_roles ur where user_id = p_user and role = p_role for update;
  if v_before is null then raise exception 'demande introuvable'; end if;
  update public.user_roles set status = p_decision, decided_at = now(), decided_by = auth.uid(),
    decision_reason = btrim(p_reason) where user_id = p_user and role = p_role;
  select to_jsonb(ur) into v_after from public.user_roles ur where user_id = p_user and role = p_role;
  perform private.audit('role.'||p_decision,'user_role', p_user::text||':'||p_role::text, btrim(p_reason), v_before, v_after);
end
$function$;

create or replace function public.admin_grant_admin(p_user uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if not private.is_admin() then raise exception 'interdit' using errcode = '42501'; end if;
  if p_user = auth.uid() then raise exception 'impossible d''agir sur son propre compte'; end if;
  if p_reason is null or char_length(btrim(p_reason)) < 3 then raise exception 'motif obligatoire'; end if;
  if not private.is_verified(p_user) then raise exception 'compte non vérifié (confirmation e-mail requise)'; end if;
  insert into public.user_roles(user_id, role, status, decided_at, decided_by, decision_reason)
    values (p_user, 'admin', 'approved', now(), auth.uid(), btrim(p_reason))
  on conflict (user_id, role) do update set status='approved', decided_at=now(), decided_by=auth.uid(), decision_reason=btrim(p_reason);
  perform private.audit('admin.granted','user_role', p_user::text||':admin', btrim(p_reason), null, jsonb_build_object('status','approved'));
end
$function$;
