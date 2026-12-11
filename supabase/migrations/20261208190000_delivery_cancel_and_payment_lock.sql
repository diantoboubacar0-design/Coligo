-- Enforce: payment only after delivery fee is mutually agreed/locked.
-- Also add cancel/refuse RPC for delivery requests (client-side refuse/cancel).

create or replace function public.marketplace_prepare_payment(
  p_order_id uuid,
  p_delivery_fee_xof integer default 0
) returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_order public.orders%rowtype;
  v_pay public.coligo_payment_orders%rowtype;
  v_ref text;
  v_delivery integer := greatest(0, coalesce(p_delivery_fee_xof,0));
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then raise exception 'order_not_found'; end if;
  if v_order.user_id <> v_uid and not private.is_admin() then raise exception 'not_authorized'; end if;
  if v_order.status not in ('pending_payment','payment_failed') then raise exception 'order_not_payable'; end if;
  if v_order.product_total_xof <= 0 then raise exception 'invalid_order_total'; end if;

  -- delivery fee must be mutually agreed/locked before payment
  if not v_order.delivery_fee_locked then
    raise exception 'delivery_fee_not_locked';
  end if;
  v_delivery := greatest(0, coalesce(v_order.delivery_fee_xof,0));

  update public.orders
    set delivery_fee_xof = v_delivery,
        delivery_fee_locked = true,
        updated_at = now()
    where id = v_order.id
    returning * into v_order;

  if v_order.payment_reference is not null then
    select * into v_pay from public.coligo_payment_orders where reference = v_order.payment_reference;
    if found and v_pay.status in ('pending','initiated') then
      return jsonb_build_object(
        'ok', true,
        'order_id', v_order.id,
        'reference', v_pay.reference,
        'status', v_pay.status,
        'product_amount_xof', v_order.product_total_xof,
        'delivery_fee_xof', v_order.delivery_fee_xof,
        'reused', true
      );
    end if;
  end if;

  v_ref := 'CG-' || to_char(now(),'YYYYMMDD') || '-' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,8));

  insert into public.coligo_payment_orders(
    reference, description, amount_xof, currency, country,
    customer_name, customer_email, customer_phone, status,
    product_amount_xof, delivery_fee_xof, order_gross_xof,
    saspay_fee_total_xof, saspay_fee_client_xof, saspay_fee_merchant_xof, saspay_fee_source,
    fee_split_applied, fee_split_client_percent, fee_split_merchant_percent,
    coligo_commission_percent, coligo_commission_base, coligo_commission_amount_xof,
    merchant_net_xof, amount_paid_xof, client_total_xof, merchant_space, metadata, order_id
  ) values (
    v_ref,
    'Commande ColiGo ' || v_order.reference,
    v_order.product_total_xof + v_delivery,
    'XOF', 'BF',
    coalesce((select coalesce(p.display_name, u.email) from public.profiles p right join auth.users u on u.id=p.id where u.id=v_uid), 'Client ColiGo'),
    coalesce((select email from auth.users where id=v_uid), 'client@coligo.local'),
    null,
    'pending',
    v_order.product_total_xof, v_delivery, v_order.product_total_xof + v_delivery,
    0,0,0,'unknown_pending_saspay',
    true, 50, 50,
    20,'delivery_fee_only', 0,
    v_order.product_total_xof + v_delivery, v_order.product_total_xof + v_delivery, v_order.product_total_xof + v_delivery,
    case when exists(select 1 from public.establishments e where e.id=v_order.establishment_id and e.kind='restaurant') then 'restaurant' else 'boutique' end,
    jsonb_build_object('source','coligo-marketplace','market_order_id',v_order.id,'market_order_reference',v_order.reference),
    v_order.id
  );

  update public.orders set payment_reference = v_ref, updated_at = now() where id = v_order.id;

  return jsonb_build_object(
    'ok', true,
    'order_id', v_order.id,
    'reference', v_ref,
    'status', 'pending',
    'product_amount_xof', v_order.product_total_xof,
    'delivery_fee_xof', v_delivery,
    'reused', false
  );
end;
$function$;

-- Client/driver can cancel/refuse an open delivery request (before lock)
create or replace function public.delivery_cancel_request(
  p_request_id uuid,
  p_reason text default null
) returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_req public.delivery_requests%rowtype;
  v_reason text := nullif(btrim(coalesce(p_reason,'')),'');
  v_actor text;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  select * into v_req from public.delivery_requests where id = p_request_id for update;
  if not found then raise exception 'request_not_found'; end if;
  if v_req.client_user_id = v_uid then v_actor := 'client';
  elsif v_req.assigned_driver_user_id = v_uid then v_actor := 'driver';
  elsif private.is_admin() then v_actor := 'client';
  else raise exception 'not_authorized';
  end if;
  if v_req.status in ('locked','cancelled','expired') then
    return jsonb_build_object('request_id', v_req.id, 'status', v_req.status, 'changed', false);
  end if;
  if v_req.fee_locked then raise exception 'request_locked'; end if;
  update public.delivery_requests
    set status='cancelled', cancelled_at=now(), cancel_reason=coalesce(v_reason, case when v_actor='driver' then 'Refusée par livreur' else 'Annulée par client' end), updated_at=now()
    where id = v_req.id returning * into v_req;
  insert into public.delivery_request_offers(request_id, actor_user_id, actor_role, kind, amount_xof, note)
  values (v_req.id, v_uid, case when v_actor='driver' then 'driver' else 'client' end, 'cancel', null, v_req.cancel_reason);
  if v_req.order_id is not null then
    update public.orders set delivery_fee_locked=false, updated_at=now() where id=v_req.order_id and delivery_fee_locked=false;
  end if;
  return jsonb_build_object('request_id', v_req.id, 'status', v_req.status, 'changed', true);
end;
$function$;

-- Allow approved drivers to see open unassigned requests (missions available)
drop policy if exists delivery_requests_select_driver_open on public.delivery_requests;
create policy delivery_requests_select_driver_open on public.delivery_requests for select using (
  status in ('proposed','countered')
  and assigned_driver_user_id is null
  and exists (select 1 from public.driver_profiles dp where dp.user_id = auth.uid() and dp.status='approved')
);

-- Allow approved drivers to read offers for open unassigned requests they can see
drop policy if exists delivery_request_offers_select_driver_open on public.delivery_request_offers;
create policy delivery_request_offers_select_driver_open on public.delivery_request_offers for select using (
  exists (
    select 1 from public.delivery_requests r
    where r.id = delivery_request_offers.request_id
      and r.status in ('proposed','countered')
      and r.assigned_driver_user_id is null
      and exists (select 1 from public.driver_profiles dp where dp.user_id = auth.uid() and dp.status='approved')
  )
);

-- Also allow approved drivers to see requests they are assigned to already covered by base policy.
-- Client/driver can read their own requests via base policy.


-- Allow an approved driver to accept an unassigned client offer (claims request) for mutual agreement.
create or replace function public.delivery_accept_offer(
  p_request_id uuid
) returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_req public.delivery_requests%rowtype;
  v_actor text;
  v_is_driver boolean := false;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  select * into v_req from public.delivery_requests where id = p_request_id for update;
  if not found then raise exception 'request_not_found'; end if;
  if v_req.fee_locked or v_req.status in ('locked','cancelled','expired') then raise exception 'request_not_editable'; end if;

  if v_req.client_user_id = v_uid then
    v_actor := 'client';
  elsif v_req.assigned_driver_user_id = v_uid then
    v_actor := 'driver';
  elsif private.is_admin() then
    v_actor := 'client';
  else
    select exists(select 1 from public.driver_profiles dp where dp.user_id = v_uid and dp.status='approved') into v_is_driver;
    if v_is_driver and v_req.assigned_driver_user_id is null and v_req.current_offer_by = 'client' then
      v_actor := 'driver';
      update public.delivery_requests set assigned_driver_user_id = v_uid where id = v_req.id;
      v_req.assigned_driver_user_id := v_uid;
    else
      raise exception 'not_authorized';
    end if;
  end if;

  if v_req.assigned_driver_user_id is null then raise exception 'driver_required_before_accept'; end if;
  if v_req.current_offer_by = v_actor then raise exception 'cannot_accept_own_offer'; end if;

  update public.delivery_requests
    set status='locked', accepted_fee_xof = v_req.current_offer_xof, fee_locked=true, locked_at=now(), updated_at=now()
    where id = v_req.id returning * into v_req;

  insert into public.delivery_request_offers(request_id, actor_user_id, actor_role, kind, amount_xof, note)
  values (v_req.id, v_uid, case when v_actor='driver' then 'driver' else 'client' end, 'accept', v_req.accepted_fee_xof, 'Accord mutuel - montant verrouill?');

  if v_req.order_id is not null then
    update public.orders
      set delivery_fee_xof = v_req.accepted_fee_xof,
          delivery_fee_locked = true,
          updated_at = now()
      where id = v_req.order_id
        and status in ('pending_payment','payment_failed');
  end if;

  return jsonb_build_object('request_id', v_req.id, 'status', v_req.status, 'accepted_fee_xof', v_req.accepted_fee_xof, 'fee_locked', true, 'order_id', v_req.order_id, 'assigned_driver_user_id', v_req.assigned_driver_user_id);
end;
$function$;
-- Payment and delivery mutation RPCs are restricted to authenticated users.
-- Their SECURITY DEFINER bodies enforce ownership / admin / assigned-driver checks.
revoke all on function public.marketplace_prepare_payment(uuid,integer) from public, anon;
revoke all on function public.delivery_cancel_request(uuid,text) from public, anon;
revoke all on function public.delivery_accept_offer(uuid) from public, anon;
grant execute on function public.marketplace_prepare_payment(uuid,integer) to authenticated;
grant execute on function public.delivery_cancel_request(uuid,text) to authenticated;
grant execute on function public.delivery_accept_offer(uuid) to authenticated;
