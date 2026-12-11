-- Link each enterprise courier to one approved Enterprise account.
-- No employee accounts or multi-agency model is introduced.
alter table public.driver_profiles
  drop constraint if exists driver_profiles_driver_type_check,
  drop constraint if exists driver_private_company_check;

alter table public.driver_profiles
  add constraint driver_profiles_driver_type_check
    check (driver_type in ('public','private','enterprise')),
  add constraint driver_private_company_check
    check (
      (driver_type='public' and company_user_id is null)
      or (driver_type in ('private','enterprise') and company_user_id is not null)
    );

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
    where dp.user_id = p_driver_user_id
      and dp.status = 'approved'
      and (
        dp.driver_type = 'public'
        or (
          dp.driver_type = 'private'
          and dr.order_id is not null
          and exists (
            select 1
            from public.orders o
            join public.establishments e on e.id = o.establishment_id
            join public.user_roles ur on ur.user_id = e.owner_user_id
            where o.id = dr.order_id
              and e.kind = 'restaurant'
              and e.status = 'approved'
              and e.owner_user_id = dp.company_user_id
              and ur.role = 'commerce'::public.app_role
              and ur.status = 'approved'
          )
        )
        or (
          dp.driver_type = 'enterprise'
          and dr.order_id is null
          and dr.client_user_id = dp.company_user_id
          and exists (
            select 1 from public.user_roles ur
            where ur.user_id = dp.company_user_id
              and ur.role = 'entreprise'::public.app_role
              and ur.status = 'approved'
          )
        )
      )
  );
$function$;

revoke all on function private.driver_can_access_delivery_request(uuid,uuid) from public, anon;
grant execute on function private.driver_can_access_delivery_request(uuid,uuid) to authenticated;

create or replace function public.list_approved_enterprise_accounts()
returns table(account_user_id uuid, enterprise_name text)
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if auth.uid() is null then raise exception 'not_authenticated'; end if;
  if not private.has_role(auth.uid(), 'livreur'::public.app_role) then
    raise exception 'approved_driver_role_required';
  end if;
  return query
  select ur.user_id, p.display_name
  from public.user_roles ur
  join public.profiles p on p.id = ur.user_id
  where ur.role = 'entreprise'::public.app_role
    and ur.status = 'approved'
    and nullif(btrim(p.display_name),'') is not null
  order by p.display_name;
end;
$function$;
revoke all on function public.list_approved_enterprise_accounts() from public, anon;
grant execute on function public.list_approved_enterprise_accounts() to authenticated;

drop policy if exists driver_profiles_insert_owner on public.driver_profiles;
create policy driver_profiles_insert_owner
on public.driver_profiles
for insert to authenticated
with check (
  user_id = (select auth.uid())
  and status = 'pending'
  and decided_at is null
  and decided_by is null
  and private.has_role((select auth.uid()), 'livreur'::public.app_role)
  and (
    (driver_type = 'public' and company_user_id is null)
    or (
      driver_type = 'private'
      and company_user_id is not null
      and exists (
        select 1 from public.establishments e
        where e.owner_user_id = driver_profiles.company_user_id
          and e.kind = 'restaurant'
          and e.status = 'approved'
      )
    )
    or (
      driver_type = 'enterprise'
      and company_user_id is not null
      and exists (
        select 1 from public.user_roles ur
        join public.profiles p on p.id = ur.user_id
        where ur.user_id = driver_profiles.company_user_id
          and ur.role = 'entreprise'::public.app_role
          and ur.status = 'approved'
          and nullif(btrim(p.display_name),'') is not null
      )
    )
  )
);

drop policy if exists delivery_requests_select on public.delivery_requests;
create policy delivery_requests_select
on public.delivery_requests
for select to authenticated
using (
  client_user_id = (select auth.uid())
  or (
    assigned_driver_user_id = (select auth.uid())
    and private.driver_can_access_delivery_request((select auth.uid()), id)
  )
  or (select private.is_admin())
);

drop policy if exists delivery_requests_select_driver_open on public.delivery_requests;
create policy delivery_requests_select_driver_open
on public.delivery_requests
for select to authenticated
using (
  status in ('proposed','countered')
  and assigned_driver_user_id is null
  and private.driver_can_access_delivery_request((select auth.uid()), id)
);

create or replace function public.delivery_driver_counter_offer(
  p_request_id uuid,
  p_amount_xof integer,
  p_note text default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_req public.delivery_requests%rowtype;
  v_fee integer := greatest(0, coalesce(p_amount_xof,0));
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  select * into v_req from public.delivery_requests where id=p_request_id for update;
  if not found then raise exception 'request_not_found'; end if;
  if v_req.fee_locked or v_req.status in ('locked','cancelled','expired') then
    raise exception 'request_not_editable';
  end if;
  if not private.is_admin() then
    if not private.driver_can_access_delivery_request(v_uid,v_req.id) then
      raise exception 'driver_company_mismatch';
    end if;
    if v_req.assigned_driver_user_id is not null
       and v_req.assigned_driver_user_id is distinct from v_uid then
      raise exception 'not_authorized';
    end if;
    if v_req.assigned_driver_user_id is null then
      update public.delivery_requests set assigned_driver_user_id=v_uid where id=v_req.id;
      v_req.assigned_driver_user_id := v_uid;
    end if;
  elsif v_req.assigned_driver_user_id is null then
    raise exception 'admin_cannot_claim_driver_mission';
  elsif v_req.assigned_driver_user_id is distinct from v_uid then
    raise exception 'not_authorized';
  end if;

  update public.delivery_requests
  set current_offer_xof=v_fee,current_offer_by='driver',status='countered',updated_at=now()
  where id=v_req.id returning * into v_req;

  insert into public.delivery_request_offers(request_id,actor_user_id,actor_role,kind,amount_xof,note)
  values(v_req.id,v_uid,'driver','counter',v_fee,nullif(btrim(coalesce(p_note,'')),''));

  return jsonb_build_object('request_id',v_req.id,'status',v_req.status,
    'current_offer_xof',v_req.current_offer_xof,'assigned_driver_user_id',v_req.assigned_driver_user_id);
end;
$function$;

create or replace function public.delivery_accept_offer(p_request_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_req public.delivery_requests%rowtype;
  v_actor text;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  select * into v_req from public.delivery_requests where id=p_request_id for update;
  if not found then raise exception 'request_not_found'; end if;
  if v_req.fee_locked or v_req.status in ('locked','cancelled','expired') then
    raise exception 'request_not_editable';
  end if;

  if v_req.client_user_id = v_uid then
    v_actor := 'client';
  elsif private.is_admin() then
    v_actor := 'client';
  else
    if not private.driver_can_access_delivery_request(v_uid,v_req.id) then
      raise exception 'driver_company_mismatch';
    end if;
    if v_req.assigned_driver_user_id is not null
       and v_req.assigned_driver_user_id is distinct from v_uid then
      raise exception 'not_authorized';
    end if;
    if v_req.assigned_driver_user_id is null then
      if v_req.current_offer_by <> 'client' then
        raise exception 'cannot_accept_own_offer';
      end if;
      update public.delivery_requests set assigned_driver_user_id=v_uid where id=v_req.id;
      v_req.assigned_driver_user_id := v_uid;
    end if;
    v_actor := 'driver';
  end if;

  if v_req.assigned_driver_user_id is null then raise exception 'driver_required_before_accept'; end if;
  if v_req.current_offer_by = v_actor then raise exception 'cannot_accept_own_offer'; end if;

  update public.delivery_requests
  set status='locked',accepted_fee_xof=v_req.current_offer_xof,
      fee_locked=true,locked_at=now(),updated_at=now()
  where id=v_req.id returning * into v_req;

  insert into public.delivery_request_offers(request_id,actor_user_id,actor_role,kind,amount_xof,note)
  values(v_req.id,v_uid,case when v_actor='driver' then 'driver' else 'client' end,
    'accept',v_req.accepted_fee_xof,'Accord mutuel - montant verrouillé');

  if v_req.order_id is not null then
    update public.orders
    set delivery_fee_xof=v_req.accepted_fee_xof,delivery_fee_locked=true,updated_at=now()
    where id=v_req.order_id and status in ('pending_payment','payment_failed');
  end if;

  return jsonb_build_object('request_id',v_req.id,'status',v_req.status,
    'accepted_fee_xof',v_req.accepted_fee_xof,'fee_locked',true,
    'order_id',v_req.order_id,'assigned_driver_user_id',v_req.assigned_driver_user_id);
end;
$function$;

create or replace function public.delivery_create_mission_after_lock()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_driver public.driver_profiles%rowtype;
  v_kind text;
  v_establishment_owner uuid;
  v_establishment_status text;
  v_mission public.delivery_missions%rowtype;
begin
  if new.fee_locked is distinct from true or old.fee_locked is true
     or new.assigned_driver_user_id is null then
    return new;
  end if;

  select * into v_driver
  from public.driver_profiles dp
  where dp.user_id=new.assigned_driver_user_id and dp.status='approved';
  if not found then raise exception 'approved_driver_profile_required'; end if;

  if new.order_id is not null then
    select e.kind,e.owner_user_id,e.status
    into v_kind,v_establishment_owner,v_establishment_status
    from public.orders o
    join public.establishments e on e.id=o.establishment_id
    where o.id=new.order_id;
  end if;

  if v_driver.driver_type='private' then
    if new.order_id is null
       or v_kind is distinct from 'restaurant'
       or v_establishment_status is distinct from 'approved'
       or v_establishment_owner is distinct from v_driver.company_user_id
       or not exists (
         select 1 from public.user_roles ur
         where ur.user_id=v_driver.company_user_id
           and ur.role='commerce'::public.app_role and ur.status='approved'
       ) then
      raise exception 'private_driver_restaurant_mismatch';
    end if;
  elsif v_driver.driver_type='enterprise' then
    if new.order_id is not null
       or new.client_user_id is distinct from v_driver.company_user_id
       or not exists (
         select 1 from public.user_roles ur
         where ur.user_id=v_driver.company_user_id
           and ur.role='entreprise'::public.app_role and ur.status='approved'
       ) then
      raise exception 'enterprise_driver_company_mismatch';
    end if;
  end if;

  insert into public.delivery_missions(
    request_id,order_id,client_user_id,driver_user_id,
    driver_type,establishment_kind,photo_required
  ) values (
    new.id,new.order_id,new.client_user_id,new.assigned_driver_user_id,
    v_driver.driver_type,v_kind,
    (v_driver.driver_type='private' or (v_driver.driver_type='enterprise' and new.photo_requested))
  )
  on conflict(request_id) do nothing
  returning * into v_mission;

  if found then
    insert into public.delivery_mission_events(mission_id,actor_user_id,event_type,to_status)
    values(v_mission.id,auth.uid(),'mission_created','assigned');
    insert into public.user_notifications(user_id,event_key,title,body,deep_link)
    values
      (v_mission.client_user_id,'delivery-mission:'||v_mission.id||':client:assigned',
       'Livreur confirmé','Un livreur a accepté la livraison.','/client/'),
      (v_mission.driver_user_id,'delivery-mission:'||v_mission.id||':driver:assigned',
       'Nouvelle mission','Votre mission est confirmée.','/livreur/');
  end if;
  return new;
end;
$function$;

revoke all on function public.list_approved_enterprise_accounts() from public,anon;
revoke all on function public.delivery_driver_counter_offer(uuid,integer,text) from public,anon;
revoke all on function public.delivery_accept_offer(uuid) from public,anon;
grant execute on function public.delivery_driver_counter_offer(uuid,integer,text) to authenticated;
grant execute on function public.delivery_accept_offer(uuid) to authenticated;
