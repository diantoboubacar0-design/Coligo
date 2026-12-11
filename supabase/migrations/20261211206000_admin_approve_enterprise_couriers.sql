-- Extend the audited admin decision RPC to approve enterprise courier profiles.
-- Company ownership is validated again at approval time, not only at signup.
create or replace function public.admin_set_driver_profile(
  p_user uuid,
  p_driver_type text,
  p_status text,
  p_company_user_id uuid default null,
  p_zone text default null,
  p_vehicle_type text default null,
  p_reason text default null
) returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_reason text := btrim(coalesce(p_reason,''));
  v_before jsonb;
  v_has_role boolean;
begin
  if not private.is_admin() then raise exception 'not_authorized'; end if;
  if p_driver_type not in ('public','private','enterprise') then
    raise exception 'invalid_driver_type';
  end if;
  if p_status not in ('pending','approved','rejected','suspended') then
    raise exception 'invalid_status';
  end if;
  if char_length(v_reason) < 3 then raise exception 'reason_required'; end if;

  if p_driver_type='public' then
    if p_company_user_id is not null then
      raise exception 'company_forbidden_for_public_driver';
    end if;
  elsif p_driver_type='private' then
    if p_company_user_id is null then
      raise exception 'company_required_for_private_driver';
    end if;
    if not private.has_role(p_company_user_id,'commerce'::public.app_role)
       or not exists (
         select 1 from public.establishments e
         where e.owner_user_id=p_company_user_id
           and e.kind='restaurant'
           and e.status='approved'
       ) then
      raise exception 'approved_restaurant_required_for_private_driver';
    end if;
  elsif p_driver_type='enterprise' then
    if p_company_user_id is null then
      raise exception 'company_required_for_enterprise_driver';
    end if;
    if not private.has_role(p_company_user_id,'entreprise'::public.app_role) then
      raise exception 'approved_enterprise_required_for_driver';
    end if;
  end if;

  select exists(
    select 1 from public.user_roles
    where user_id=p_user and role='livreur'::public.app_role
  ) into v_has_role;
  if not v_has_role then raise exception 'driver_role_required'; end if;
  if p_status='approved' and not private.has_role(p_user,'livreur'::public.app_role) then
    raise exception 'approved_driver_role_required';
  end if;

  select to_jsonb(d) into v_before
  from public.driver_profiles d where user_id=p_user for update;

  insert into public.driver_profiles(
    user_id,driver_type,company_user_id,status,zone,vehicle_type,
    decided_at,decided_by,decision_reason,updated_at
  )
  values(
    p_user,p_driver_type,p_company_user_id,p_status,
    nullif(btrim(coalesce(p_zone,'')),''),
    nullif(btrim(coalesce(p_vehicle_type,'')),''),
    now(),auth.uid(),v_reason,now()
  )
  on conflict(user_id) do update set
    driver_type=excluded.driver_type,
    company_user_id=excluded.company_user_id,
    status=excluded.status,
    zone=excluded.zone,
    vehicle_type=excluded.vehicle_type,
    decided_at=now(),
    decided_by=auth.uid(),
    decision_reason=excluded.decision_reason,
    updated_at=now();

  perform private.audit(
    'driver_profile.'||p_status,'driver_profile',p_user::text,v_reason,v_before,
    (select to_jsonb(d) from public.driver_profiles d where d.user_id=p_user)
  );
end;
$function$;

revoke all on function public.admin_set_driver_profile(uuid,text,text,uuid,text,text,text) from public,anon;
grant execute on function public.admin_set_driver_profile(uuid,text,text,uuid,text,text,text) to authenticated;
