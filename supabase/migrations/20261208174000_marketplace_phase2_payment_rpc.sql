-- Phase 2 payment link: create/fetch SasPay order for an existing marketplace order.
-- No server-side confirmation of paid status except existing saspay-verify/webhook flow.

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

  -- delivery fee is proposed/set at checkout but not locked as negotiated delivery agreement; keep simple and explicit
  update public.orders
    set delivery_fee_xof = v_delivery,
        delivery_fee_locked = false,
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
