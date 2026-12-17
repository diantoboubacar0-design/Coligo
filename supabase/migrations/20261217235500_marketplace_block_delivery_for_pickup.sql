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
    if v_order.fulfillment_method = 'pickup' then raise exception 'pickup_order_no_delivery'; end if;
    if v_order.delivery_fee_locked then raise exception 'delivery_fee_locked'; end if;
    v_request_type := 'marketplace';
  elsif private.has_role(v_uid,'entreprise'::public.app_role) then
    if exists(select 1 from public.profiles p where p.id=v_uid and p.suspended_at is not null) then raise exception 'account_suspended'; end if;
    v_request_type := 'enterprise';
    if v_fee <= 0 then raise exception 'positive_delivery_offer_required'; end if;
    if p_assigned_driver_user_id is not null and not exists (
      select 1 from public.driver_profiles dp where dp.user_id=p_assigned_driver_user_id
        and dp.company_user_id=v_uid and dp.driver_type='enterprise' and dp.status='approved'
    ) then raise exception 'enterprise_driver_company_mismatch'; end if;
  end if;
  insert into public.delivery_requests(order_id,client_user_id,assigned_driver_user_id,pickup_address,dropoff_address,
    status,proposed_fee_xof,current_offer_xof,current_offer_by,photo_requested,request_type)
  values(p_order_id,v_uid,p_assigned_driver_user_id,nullif(btrim(coalesce(p_pickup_address,'')),''),
    nullif(btrim(coalesce(p_dropoff_address,'')),''),'proposed',v_fee,v_fee,'client',coalesce(p_photo_requested,false),v_request_type)
  returning * into v_req;
  insert into public.delivery_request_offers(request_id,actor_user_id,actor_role,kind,amount_xof,note)
  values(v_req.id,v_uid,'client','propose',v_fee,null);
  if v_order.id is not null then
    update public.orders set delivery_fee_xof=v_fee,delivery_fee_locked=false,updated_at=now()
    where id=v_order.id and delivery_fee_locked=false;
  end if;
  return jsonb_build_object('request_id',v_req.id,'request_type',v_req.request_type,'status',v_req.status,
    'current_offer_xof',v_req.current_offer_xof,'fee_locked',v_req.fee_locked);
end;
$function$;
