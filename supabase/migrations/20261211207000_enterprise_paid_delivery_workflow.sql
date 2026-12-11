-- Enterprise deliveries are separate from marketplace orders and require verified SasPay payment before mission creation.
alter table public.delivery_requests
  add column if not exists request_type text not null default 'personal',
  add column if not exists payment_reference text;

alter table public.delivery_requests
  drop constraint if exists delivery_requests_request_type_check,
  add constraint delivery_requests_request_type_check
    check (request_type in ('personal','marketplace','enterprise'));

create unique index if not exists delivery_requests_payment_reference_uidx
  on public.delivery_requests(payment_reference)
  where payment_reference is not null;

alter table public.delivery_missions
  drop constraint if exists delivery_missions_driver_type_check,
  add constraint delivery_missions_driver_type_check
    check (driver_type in ('public','private','enterprise'));

create unique index if not exists coligo_payment_orders_enterprise_request_paid_uidx
  on public.coligo_payment_orders ((metadata->>'enterprise_request_id'))
  where status='paid' and metadata ? 'enterprise_request_id';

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
    left join public.profiles pr on pr.id = dp.user_id
    where dp.user_id = p_driver_user_id
      and dp.status = 'approved'
      and pr.id is not null
      and pr.suspended_at is null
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
            where o.id = dr.order_id
              and e.kind = 'restaurant'
              and e.status = 'approved'
              and e.owner_user_id = dp.company_user_id
              and exists (select 1 from public.profiles cp where cp.id=dp.company_user_id and cp.suspended_at is null)
              and private.has_role(e.owner_user_id, 'commerce'::public.app_role)
          )
        )
        or (
          dp.driver_type = 'enterprise'
          and dr.request_type = 'enterprise'
          and dr.order_id is null
          and dr.client_user_id = dp.company_user_id
          and exists (select 1 from public.profiles cp where cp.id=dp.company_user_id and cp.suspended_at is null)
          and private.has_role(dp.company_user_id, 'entreprise'::public.app_role)
        )
      )
  );
$function$;
revoke all on function private.driver_can_access_delivery_request(uuid,uuid) from public, anon;
grant execute on function private.driver_can_access_delivery_request(uuid,uuid) to authenticated;

create or replace function public.delivery_create_request(
  p_order_id uuid default null,
  p_proposed_fee_xof integer default 0,
  p_pickup_address text default null,
  p_dropoff_address text default null,
  p_assigned_driver_user_id uuid default null,
  p_photo_requested boolean default false
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_order public.orders%rowtype;
  v_req public.delivery_requests%rowtype;
  v_fee integer := greatest(0, coalesce(p_proposed_fee_xof,0));
  v_request_type text := 'personal';
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if p_assigned_driver_user_id = v_uid then raise exception 'invalid_driver'; end if;

  if p_order_id is not null then
    select * into v_order from public.orders where id=p_order_id for update;
    if not found then raise exception 'order_not_found'; end if;
    if v_order.user_id <> v_uid and not private.is_admin() then raise exception 'not_authorized'; end if;
    if v_order.delivery_fee_locked then raise exception 'delivery_fee_locked'; end if;
    v_request_type := 'marketplace';
  elsif private.has_role(v_uid,'entreprise'::public.app_role) then
    if exists(select 1 from public.profiles p where p.id=v_uid and p.suspended_at is not null) then
      raise exception 'account_suspended';
    end if;
    v_request_type := 'enterprise';
    if v_fee <= 0 then raise exception 'positive_delivery_offer_required'; end if;
    if p_assigned_driver_user_id is not null and not exists (
      select 1 from public.driver_profiles dp
      where dp.user_id=p_assigned_driver_user_id
        and dp.company_user_id=v_uid
        and dp.driver_type='enterprise'
        and dp.status='approved'
    ) then raise exception 'enterprise_driver_company_mismatch'; end if;
  end if;

  insert into public.delivery_requests(
    order_id,client_user_id,assigned_driver_user_id,pickup_address,dropoff_address,
    status,proposed_fee_xof,current_offer_xof,current_offer_by,photo_requested,request_type
  ) values (
    p_order_id,v_uid,p_assigned_driver_user_id,
    nullif(btrim(coalesce(p_pickup_address,'')),''),
    nullif(btrim(coalesce(p_dropoff_address,'')),''),
    'proposed',v_fee,v_fee,'client',coalesce(p_photo_requested,false),v_request_type
  ) returning * into v_req;

  insert into public.delivery_request_offers(request_id,actor_user_id,actor_role,kind,amount_xof,note)
  values(v_req.id,v_uid,'client','propose',v_fee,null);

  if v_order.id is not null then
    update public.orders set delivery_fee_xof=v_fee,delivery_fee_locked=false,updated_at=now()
    where id=v_order.id and delivery_fee_locked=false;
  end if;

  return jsonb_build_object(
    'request_id',v_req.id,'request_type',v_req.request_type,'status',v_req.status,
    'current_offer_xof',v_req.current_offer_xof,'fee_locked',v_req.fee_locked
  );
end;
$function$;
revoke all on function public.delivery_create_request(uuid,integer,text,text,uuid,boolean) from public,anon;
grant execute on function public.delivery_create_request(uuid,integer,text,text,uuid,boolean) to authenticated;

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
      if v_req.current_offer_by <> 'client' then raise exception 'cannot_accept_own_offer'; end if;
      update public.delivery_requests set assigned_driver_user_id=v_uid where id=v_req.id;
      v_req.assigned_driver_user_id := v_uid;
    end if;
    v_actor := 'driver';
  end if;

  if v_req.assigned_driver_user_id is null then raise exception 'driver_required_before_accept'; end if;
  if v_req.current_offer_by = v_actor then raise exception 'cannot_accept_own_offer'; end if;
  if v_req.request_type='enterprise' and v_req.current_offer_xof<=0 then
    raise exception 'positive_delivery_offer_required';
  end if;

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
revoke all on function public.delivery_accept_offer(uuid) from public,anon;
grant execute on function public.delivery_accept_offer(uuid) to authenticated;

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
     or new.assigned_driver_user_id is null then return new; end if;

  -- Enterprise missions are created only by the paid-payment trigger below.
  if new.request_type='enterprise' then return new; end if;

  select * into v_driver from public.driver_profiles dp
  where dp.user_id=new.assigned_driver_user_id and dp.status='approved';
  if not found then raise exception 'approved_driver_profile_required'; end if;

  if new.order_id is not null then
    select e.kind,e.owner_user_id,e.status into v_kind,v_establishment_owner,v_establishment_status
    from public.orders o join public.establishments e on e.id=o.establishment_id
    where o.id=new.order_id;
  end if;

  if new.request_type='personal' and v_driver.driver_type<>'public' then
    raise exception 'personal_request_requires_public_driver';
  end if;
  if v_driver.driver_type='private' then
    if new.request_type<>'marketplace' or new.order_id is null
       or v_kind is distinct from 'restaurant'
       or v_establishment_status is distinct from 'approved'
       or v_establishment_owner is distinct from v_driver.company_user_id
       or not private.has_role(v_driver.company_user_id,'commerce'::public.app_role) then
      raise exception 'private_driver_restaurant_mismatch';
    end if;
  elsif v_driver.driver_type='enterprise' then
    raise exception 'enterprise_mission_requires_verified_payment';
  end if;

  insert into public.delivery_missions(
    request_id,order_id,client_user_id,driver_user_id,driver_type,establishment_kind,photo_required
  ) values (
    new.id,new.order_id,new.client_user_id,new.assigned_driver_user_id,
    v_driver.driver_type,v_kind,(v_driver.driver_type='private')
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

create or replace function private.create_enterprise_mission_after_paid_payment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_request_id uuid;
  v_req public.delivery_requests%rowtype;
  v_driver public.driver_profiles%rowtype;
  v_mission public.delivery_missions%rowtype;
  v_expected_commission integer;
begin
  if new.status<>'paid' or old.status='paid' then return new; end if;
  if not (new.metadata ? 'enterprise_request_id') then return new; end if;

  v_request_id := (new.metadata->>'enterprise_request_id')::uuid;
  select * into v_req from public.delivery_requests where id=v_request_id for update;
  if not found or v_req.request_type<>'enterprise' then raise exception 'enterprise_request_not_found'; end if;
  if v_req.client_user_id is distinct from (select (new.metadata->>'enterprise_owner_user_id')::uuid)
     or v_req.fee_locked is distinct from true
     or v_req.status<>'locked'
     or v_req.assigned_driver_user_id is null
     or v_req.accepted_fee_xof is null
     or v_req.accepted_fee_xof<=0
     or new.order_id is not null
     or new.product_amount_xof<>0
     or new.delivery_fee_xof<>v_req.accepted_fee_xof
     or new.order_gross_xof<>v_req.accepted_fee_xof
     or new.currency<>'XOF'
     or new.paid_at is null
     or new.amount_paid_xof is distinct from new.amount_xof
     or new.client_total_xof is distinct from new.amount_xof
     or new.coligo_commission_base<>'delivery_fee_only' then
    raise exception 'enterprise_paid_delivery_snapshot_mismatch';
  end if;

  v_expected_commission := pg_catalog.round(v_req.accepted_fee_xof*new.coligo_commission_percent/100.0)::integer;
  if new.coligo_commission_percent<0 or new.coligo_commission_percent>100
     or new.coligo_commission_amount_xof<>v_expected_commission then
    raise exception 'enterprise_commission_snapshot_mismatch';
  end if;

  select dp.* into v_driver
  from public.driver_profiles dp
  join public.profiles driver_profile on driver_profile.id=dp.user_id
  join public.profiles company_profile on company_profile.id=v_req.client_user_id
  where dp.user_id=v_req.assigned_driver_user_id and dp.status='approved'
    and dp.driver_type='enterprise' and dp.company_user_id=v_req.client_user_id
    and driver_profile.suspended_at is null and company_profile.suspended_at is null;
  if not found or not private.has_role(v_req.client_user_id,'entreprise'::public.app_role) then
    raise exception 'approved_enterprise_driver_required';
  end if;

  insert into public.delivery_missions(
    request_id,order_id,client_user_id,driver_user_id,driver_type,establishment_kind,photo_required
  ) values (
    v_req.id,null,v_req.client_user_id,v_req.assigned_driver_user_id,'enterprise',null,v_req.photo_requested
  )
  on conflict(request_id) do nothing
  returning * into v_mission;

  if found then
    insert into public.delivery_mission_events(mission_id,actor_user_id,event_type,to_status,metadata)
    values(v_mission.id,null,'mission_created','assigned',
      jsonb_build_object('payment_order_id',new.id,'payment_reference',new.reference,'payment_verified',true));
    insert into public.user_notifications(user_id,event_key,title,body,deep_link)
    values
      (v_mission.client_user_id,'delivery-mission:'||v_mission.id||':client:assigned',
       'Expédition payée','Le paiement est confirmé et le livreur est affecté.','/entreprise/'),
      (v_mission.driver_user_id,'delivery-mission:'||v_mission.id||':driver:assigned',
       'Nouvelle mission','L’expédition de votre entreprise est payée et confirmée.','/livreur/');
  end if;
  return new;
end;
$function$;

drop trigger if exists create_enterprise_mission_after_paid_payment on public.coligo_payment_orders;
create trigger create_enterprise_mission_after_paid_payment
after update of status on public.coligo_payment_orders
for each row execute function private.create_enterprise_mission_after_paid_payment();

create or replace function public.driver_wallet_credit_completed_mission()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_req public.delivery_requests%rowtype;
  v_payment public.coligo_payment_orders%rowtype;
  v_fee integer;
  v_percent numeric(5,2);
  v_commission integer;
  v_net integer;
  v_wallet_id uuid;
  v_balance bigint;
begin
  if new.status<>'completed' or old.status='completed' then return new; end if;

  select * into v_req from public.delivery_requests where id=new.request_id for share;
  if not found
     or v_req.assigned_driver_user_id<>new.driver_user_id
     or not v_req.fee_locked
     or v_req.accepted_fee_xof is null
     or v_req.accepted_fee_xof<=0 then return new; end if;

  if v_req.request_type='enterprise' then
    select * into v_payment from public.coligo_payment_orders
    where metadata->>'enterprise_request_id'=v_req.id::text
      and status='paid' and paid_at is not null and currency='XOF'
      and order_id is null and product_amount_xof=0
      and delivery_fee_xof=v_req.accepted_fee_xof
    order by paid_at desc,created_at desc limit 1 for share;
  elsif v_req.order_id is not null then
    select * into v_payment from public.coligo_payment_orders
    where order_id=v_req.order_id and status='paid' and paid_at is not null
      and currency='XOF' and delivery_fee_xof=v_req.accepted_fee_xof
    order by paid_at desc,created_at desc limit 1 for share;
  else
    return new;
  end if;
  if not found then return new; end if;

  if v_payment.coligo_commission_base<>'delivery_fee_only'
     or v_payment.coligo_commission_percent<0 or v_payment.coligo_commission_percent>100 then
    raise exception 'invalid_paid_commission_snapshot';
  end if;
  v_fee:=v_req.accepted_fee_xof;
  v_percent:=v_payment.coligo_commission_percent;
  v_commission:=pg_catalog.round(v_fee*v_percent/100.0)::integer;
  if v_payment.coligo_commission_amount_xof<>v_commission then
    raise exception 'paid_commission_snapshot_mismatch';
  end if;
  v_net:=v_fee-v_commission;

  insert into public.driver_wallets(owner_user_id) values(new.driver_user_id)
  on conflict(owner_user_id) do update set updated_at=pg_catalog.now()
  returning id into v_wallet_id;

  if exists(select 1 from public.driver_wallet_transactions
    where mission_id=new.id and transaction_type='earning') then return new; end if;

  update public.driver_wallets set available_xof=available_xof+v_net,updated_at=pg_catalog.now()
  where id=v_wallet_id returning available_xof into v_balance;

  insert into public.driver_wallet_transactions(
    wallet_id,driver_user_id,mission_id,transaction_type,gross_delivery_fee_xof,
    commission_percent,commission_xof,amount_xof,available_after_xof,reserved_after_xof,metadata
  )
  select v_wallet_id,new.driver_user_id,new.id,'earning',v_fee,v_percent,v_commission,
    v_net,v_balance,w.reserved_xof,
    jsonb_build_object(
      'order_id',v_req.order_id,'enterprise_request_id',
      case when v_req.request_type='enterprise' then v_req.id else null end,
      'payment_order_id',v_payment.id,'payment_reference',v_payment.reference,
      'payment_verified',true,'currency','XOF'
    )
  from public.driver_wallets w where w.id=v_wallet_id;

  insert into public.user_notifications(user_id,event_key,title,body,deep_link)
  values(new.driver_user_id,'driver-wallet:earning:'||new.id,'Gain crédité',
    'Votre livraison est terminée. Votre gain net a été ajouté à votre portefeuille.',
    '/livreur/#retraits') on conflict do nothing;
  return new;
end;
$function$;

revoke all on function private.create_enterprise_mission_after_paid_payment() from public,anon,authenticated;
