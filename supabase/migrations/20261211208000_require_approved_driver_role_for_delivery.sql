-- Re-check approved professional roles at request lock and enterprise payment settlement.
create or replace function private.driver_can_access_delivery_request(
  p_driver_user_id uuid,
  p_request_id uuid
) returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select (
    p_driver_user_id = auth.uid() or private.is_admin()
  ) and exists (
    select 1
    from public.driver_profiles dp
    join public.delivery_requests dr on dr.id = p_request_id
    join public.profiles pr on pr.id = dp.user_id
    where dp.user_id = p_driver_user_id
      and dp.status = 'approved'
      and pr.suspended_at is null
      and private.has_role(p_driver_user_id,'livreur'::public.app_role)
      and (
        (dp.driver_type = 'public' and dr.request_type in ('personal','marketplace'))
        or (
          dp.driver_type = 'private'
          and dr.request_type = 'marketplace'
          and dr.order_id is not null
          and exists (
            select 1
            from public.orders o
            join public.establishments e on e.id = o.establishment_id
            join public.profiles cp on cp.id=e.owner_user_id
            where o.id = dr.order_id
              and e.kind = 'restaurant'
              and e.status = 'approved'
              and e.owner_user_id = dp.company_user_id
              and cp.suspended_at is null
              and private.has_role(e.owner_user_id, 'commerce'::public.app_role)
          )
        )
        or (
          dp.driver_type = 'enterprise'
          and dr.request_type = 'enterprise'
          and dr.order_id is null
          and dr.client_user_id = dp.company_user_id
          and exists (
            select 1 from public.profiles cp
            where cp.id=dp.company_user_id and cp.suspended_at is null
          )
          and private.has_role(dp.company_user_id, 'entreprise'::public.app_role)
        )
      )
  );
$function$;
revoke all on function private.driver_can_access_delivery_request(uuid,uuid) from public,anon;
grant execute on function private.driver_can_access_delivery_request(uuid,uuid) to authenticated;

create or replace function private.guard_delivery_driver_role()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if new.fee_locked is true and old.fee_locked is distinct from true
     and new.assigned_driver_user_id is not null then
    if not exists (
      select 1
      from public.driver_profiles dp
      join public.profiles p on p.id=dp.user_id
      where dp.user_id=new.assigned_driver_user_id
        and dp.status='approved'
        and p.suspended_at is null
    ) or not private.has_role(new.assigned_driver_user_id,'livreur'::public.app_role) then
      raise exception 'approved_driver_role_required';
    end if;
    if new.request_type='enterprise'
       and (not private.has_role(new.client_user_id,'entreprise'::public.app_role)
         or exists(select 1 from public.profiles p where p.id=new.client_user_id and p.suspended_at is not null)) then
      raise exception 'approved_enterprise_role_required';
    end if;
  end if;
  return new;
end;
$function$;
revoke all on function private.guard_delivery_driver_role() from public,anon,authenticated;

drop trigger if exists guard_delivery_driver_role_before_lock on public.delivery_requests;
create trigger guard_delivery_driver_role_before_lock
before update of fee_locked on public.delivery_requests
for each row execute function private.guard_delivery_driver_role();

create or replace function private.guard_enterprise_paid_driver_role()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_request public.delivery_requests%rowtype;
begin
  if new.status<>'paid' or old.status='paid'
     or not (new.metadata ? 'enterprise_request_id') then return new; end if;

  select * into v_request
  from public.delivery_requests
  where id=(new.metadata->>'enterprise_request_id')::uuid;

  if not found or v_request.request_type<>'enterprise'
     or v_request.client_user_id is distinct from (new.metadata->>'enterprise_owner_user_id')::uuid
     or not private.has_role(v_request.client_user_id,'entreprise'::public.app_role)
     or not private.has_role(v_request.assigned_driver_user_id,'livreur'::public.app_role)
     or not exists (
       select 1 from public.driver_profiles dp
       join public.profiles driver_profile on driver_profile.id=dp.user_id
       join public.profiles company_profile on company_profile.id=v_request.client_user_id
       where dp.user_id=v_request.assigned_driver_user_id
         and dp.status='approved' and dp.driver_type='enterprise'
         and dp.company_user_id=v_request.client_user_id
         and driver_profile.suspended_at is null
         and company_profile.suspended_at is null
     ) then
    raise exception 'approved_enterprise_driver_and_company_roles_required';
  end if;
  return new;
end;
$function$;
revoke all on function private.guard_enterprise_paid_driver_role() from public,anon,authenticated;

drop trigger if exists guard_enterprise_paid_driver_role_before_paid on public.coligo_payment_orders;
create trigger guard_enterprise_paid_driver_role_before_paid
before update of status on public.coligo_payment_orders
for each row execute function private.guard_enterprise_paid_driver_role();
