-- ColiGo estimates SasPay fees at checkout and applies the approved 50/50 split.
alter table public.coligo_finance_config
  add column if not exists saspay_fee_estimated_rate_percent numeric not null default 3
  check (saspay_fee_estimated_rate_percent >= 0 and saspay_fee_estimated_rate_percent <= 100);

alter table public.coligo_payment_orders
  add column if not exists saspay_fee_estimated_rate_percent numeric not null default 3;

alter table public.coligo_finance_config
  drop constraint if exists coligo_finance_config_saspay_fee_mode_check;
alter table public.coligo_finance_config
  add constraint coligo_finance_config_saspay_fee_mode_check
  check (saspay_fee_mode in ('reported_by_saspay','fixed_amount','estimated_percentage'));

update public.coligo_finance_config
set saspay_fee_mode='estimated_percentage',
    saspay_fee_estimated_rate_percent=coalesce(saspay_fee_estimated_rate_percent,3),
    saspay_fee_split_enabled=true,
    saspay_fee_client_percent=50,
    saspay_fee_merchant_percent=50
where id='default';

-- Pay marketplace products first; courier arrangements happen after payment.
create or replace function public.marketplace_prepare_payment(p_order_id uuid, p_delivery_fee_xof integer default 0)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_order public.orders%rowtype;
  v_pay public.coligo_payment_orders%rowtype;
  v_ref text;
  v_delivery integer := 0;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  select * into v_order from public.orders where id=p_order_id for update;
  if not found then raise exception 'order_not_found'; end if;
  if v_order.user_id <> v_uid and not private.is_admin() then raise exception 'not_authorized'; end if;
  if v_order.status not in ('pending_payment','payment_failed') then raise exception 'order_not_payable'; end if;
  if v_order.product_total_xof <= 0 then raise exception 'invalid_order_total'; end if;

  update public.orders
    set delivery_fee_xof=0,
        delivery_fee_locked=(fulfillment_method='pickup'),
        updated_at=now()
    where id=v_order.id
    returning * into v_order;

  if v_order.payment_reference is not null then
    select * into v_pay from public.coligo_payment_orders where reference=v_order.payment_reference;
    if found and v_pay.status in ('pending','initiated')
      and v_pay.product_amount_xof=v_order.product_total_xof
      and coalesce(v_pay.delivery_fee_xof,0)=0 then
      return jsonb_build_object('ok',true,'order_id',v_order.id,'reference',v_pay.reference,
        'status',v_pay.status,'product_amount_xof',v_order.product_total_xof,
        'delivery_fee_xof',0,'reused',true);
    end if;
  end if;

  v_ref := 'CG-' || to_char(now(),'YYYYMMDD') || '-' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,8));
  insert into public.coligo_payment_orders(
    reference,description,amount_xof,currency,country,customer_name,customer_email,customer_phone,status,
    product_amount_xof,delivery_fee_xof,order_gross_xof,saspay_fee_total_xof,saspay_fee_client_xof,
    saspay_fee_merchant_xof,saspay_fee_source,fee_split_applied,fee_split_client_percent,
    fee_split_merchant_percent,coligo_commission_percent,coligo_commission_base,coligo_commission_amount_xof,
    merchant_net_xof,amount_paid_xof,client_total_xof,merchant_space,metadata,order_id
  ) values (
    v_ref,'Commande ColiGo ' || v_order.reference,v_order.product_total_xof,'XOF','BF',
    coalesce((select coalesce(p.display_name,u.email) from public.profiles p right join auth.users u on u.id=p.id where u.id=v_uid),'Client ColiGo'),
    coalesce((select email from auth.users where id=v_uid),'client@coligo.local'),null,'pending',
    v_order.product_total_xof,0,v_order.product_total_xof,0,0,0,'unknown_pending_saspay',
    true,50,50,0,'none',0,v_order.product_total_xof,v_order.product_total_xof,v_order.product_total_xof,
    case when exists(select 1 from public.establishments e where e.id=v_order.establishment_id and e.kind='restaurant') then 'restaurant' else 'boutique' end,
    jsonb_build_object('source','coligo-marketplace','market_order_id',v_order.id,'market_order_reference',v_order.reference,'delivery_paid_separately',true),
    v_order.id
  );
  update public.orders set payment_reference=v_ref,updated_at=now() where id=v_order.id;
  return jsonb_build_object('ok',true,'order_id',v_order.id,'reference',v_ref,'status','pending',
    'product_amount_xof',v_order.product_total_xof,'delivery_fee_xof',0,'reused',false);
end;
$function$;

create or replace function public.delivery_create_request(
  p_order_id uuid default null,
  p_proposed_fee_xof integer default 0,
  p_pickup_address text default null,
  p_dropoff_address text default null,
  p_assigned_driver_user_id uuid default null,
  p_photo_requested boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_order public.orders%rowtype;
  v_req public.delivery_requests%rowtype;
  v_fee integer := greatest(0,coalesce(p_proposed_fee_xof,0));
  v_request_type text := 'personal';
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if p_assigned_driver_user_id=v_uid then raise exception 'invalid_driver'; end if;
  if p_order_id is not null then
    select * into v_order from public.orders where id=p_order_id for update;
    if not found then raise exception 'order_not_found'; end if;
    if v_order.user_id<>v_uid and not private.is_admin() then raise exception 'not_authorized'; end if;
    if v_order.fulfillment_method='pickup' then raise exception 'pickup_order_no_delivery'; end if;
    if v_order.status<>'paid' then raise exception 'order_must_be_paid_first'; end if;
    if exists(select 1 from public.delivery_requests where order_id=p_order_id and status not in ('cancelled','expired')) then
      raise exception 'delivery_request_already_exists';
    end if;
    v_request_type := 'marketplace';
  elsif private.has_role(v_uid,'entreprise'::public.app_role) then
    if exists(select 1 from public.profiles p where p.id=v_uid and p.suspended_at is not null) then
      raise exception 'account_suspended';
    end if;
    v_request_type := 'enterprise';
    if v_fee<=0 then raise exception 'positive_delivery_offer_required'; end if;
    if p_assigned_driver_user_id is not null and not exists(
      select 1 from public.driver_profiles dp where dp.user_id=p_assigned_driver_user_id
      and dp.company_user_id=v_uid and dp.driver_type='enterprise' and dp.status='approved'
    ) then raise exception 'enterprise_driver_company_mismatch'; end if;
  end if;
  insert into public.delivery_requests(
    order_id,client_user_id,assigned_driver_user_id,pickup_address,dropoff_address,
    status,proposed_fee_xof,current_offer_xof,current_offer_by,photo_requested,request_type
  ) values (
    p_order_id,v_uid,p_assigned_driver_user_id,nullif(btrim(coalesce(p_pickup_address,'')),''),
    nullif(btrim(coalesce(p_dropoff_address,'')),''),'proposed',v_fee,v_fee,'client',
    coalesce(p_photo_requested,false),v_request_type
  ) returning * into v_req;
  insert into public.delivery_request_offers(request_id,actor_user_id,actor_role,kind,amount_xof,note)
  values(v_req.id,v_uid,'client','propose',v_fee,null);
  return jsonb_build_object('request_id',v_req.id,'request_type',v_req.request_type,
    'status',v_req.status,'current_offer_xof',v_req.current_offer_xof,'fee_locked',v_req.fee_locked);
end;
$function$;
