-- Phase 2 order RPCs (additive)

create or replace function public.marketplace_create_order_from_cart(
  p_cart_id uuid,
  p_note text default null
) returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_cart public.carts%rowtype;
  v_est public.establishments%rowtype;
  v_item record;
  v_order public.orders%rowtype;
  v_total int := 0;
  v_ref text;
  v_name text;
  v_price int;
  v_line int;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  select * into v_cart from public.carts where id = p_cart_id for update;
  if not found then raise exception 'cart_not_found'; end if;
  if v_cart.user_id <> v_uid then raise exception 'not_authorized'; end if;
  if v_cart.status <> 'open' then raise exception 'cart_not_open'; end if;

  select * into v_est from public.establishments where id = v_cart.establishment_id;
  if not found then raise exception 'establishment_not_found'; end if;
  if v_est.status <> 'approved' then raise exception 'establishment_not_available'; end if;

  if not exists (select 1 from public.cart_items ci where ci.cart_id = v_cart.id) then
    raise exception 'cart_empty';
  end if;

  v_ref := 'CG-ORD-' || to_char(now(),'YYYYMMDD') || '-' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,8));

  insert into public.orders(reference, user_id, establishment_id, status, product_total_xof, delivery_fee_xof, delivery_fee_locked, currency, note)
  values (v_ref, v_uid, v_cart.establishment_id, 'pending_payment', 0, 0, false, 'XOF', nullif(btrim(coalesce(p_note,'')),''))
  returning * into v_order;

  for v_item in
    select ci.id as cart_item_id, ci.product_id, ci.qty, p.name, p.price_xof, p.is_active, p.track_stock, p.stock_qty, p.establishment_id
    from public.cart_items ci
    join public.products p on p.id = ci.product_id
    where ci.cart_id = v_cart.id
    order by ci.created_at
    for update of p
  loop
    if v_item.establishment_id <> v_cart.establishment_id then raise exception 'product_establishment_mismatch'; end if;
    if not v_item.is_active then raise exception 'product_not_available'; end if;
    if v_item.qty <= 0 then raise exception 'invalid_qty'; end if;
    if v_item.track_stock and v_item.stock_qty < v_item.qty then raise exception 'insufficient_stock'; end if;

    v_name := v_item.name;
    v_price := v_item.price_xof;
    v_line := v_price * v_item.qty;
    v_total := v_total + v_line;

    insert into public.order_items(order_id, product_id, name_snapshot, unit_price_xof, qty, line_total_xof)
    values (v_order.id, v_item.product_id, v_name, v_price, v_item.qty, v_line);

    if v_item.track_stock then
      update public.products
        set stock_qty = stock_qty - v_item.qty, updated_at = now()
        where id = v_item.product_id and stock_qty >= v_item.qty;
      if not found then raise exception 'insufficient_stock'; end if;
      insert into public.product_stock_movements(product_id, establishment_id, delta, stock_before, stock_after, reason, ref_type, ref_id, actor_user_id, note)
      values (v_item.product_id, v_cart.establishment_id, -v_item.qty, v_item.stock_qty, v_item.stock_qty - v_item.qty, 'order_checkout_reserve', 'order', v_order.id::text, v_uid, null);
    end if;
  end loop;

  if v_total <= 0 then raise exception 'invalid_order_total'; end if;

  update public.orders set product_total_xof = v_total, updated_at = now() where id = v_order.id returning * into v_order;
  update public.carts set status='converted', converted_at=now(), updated_at=now() where id=v_cart.id;

  insert into public.order_status_history(order_id, from_status, to_status, actor_user_id, reason)
  values (v_order.id, null, 'pending_payment', v_uid, 'Commande créée depuis panier (stock réservé serveur)');

  return jsonb_build_object(
    'order_id', v_order.id,
    'reference', v_order.reference,
    'status', v_order.status,
    'establishment_id', v_order.establishment_id,
    'product_total_xof', v_order.product_total_xof,
    'delivery_fee_xof', v_order.delivery_fee_xof,
    'currency', v_order.currency
  );
end;
$function$;

create or replace function public.merchant_set_order_status(
  p_order_id uuid,
  p_status text,
  p_reason text default null
) returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_order public.orders%rowtype;
  v_est public.establishments%rowtype;
  v_reason text := nullif(btrim(coalesce(p_reason,'')),'');
  v_allowed boolean := false;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if p_status not in ('confirmed','preparing','ready','delivering','delivered','cancelled') then
    raise exception 'invalid_status';
  end if;
  select * into v_order from public.orders where id=p_order_id for update;
  if not found then raise exception 'order_not_found'; end if;
  select * into v_est from public.establishments where id=v_order.establishment_id;
  if not (v_est.owner_user_id = v_uid or private.is_admin()) then raise exception 'not_authorized'; end if;
  if v_order.status = p_status then return jsonb_build_object('order_id', v_order.id, 'status', v_order.status); end if;

  -- merchant cannot mark paid; paid comes only from server-verified payment flow
  if p_status = 'cancelled' then
    v_allowed := v_order.status in ('pending_payment','paid','confirmed','preparing');
  elsif v_order.status = 'paid' and p_status = 'confirmed' then v_allowed := true;
  elsif v_order.status = 'confirmed' and p_status = 'preparing' then v_allowed := true;
  elsif v_order.status = 'preparing' and p_status = 'ready' then v_allowed := true;
  elsif v_order.status = 'ready' and p_status = 'delivering' then v_allowed := true;
  elsif v_order.status = 'delivering' and p_status = 'delivered' then v_allowed := true;
  end if;
  if not v_allowed then raise exception 'invalid_status_transition'; end if;

  update public.orders set status=p_status, updated_at=now() where id=v_order.id returning * into v_order;
  insert into public.order_status_history(order_id, from_status, to_status, actor_user_id, reason)
  values (v_order.id, null, p_status, v_uid, v_reason);
  return jsonb_build_object('order_id', v_order.id, 'status', v_order.status);
end;
$function$;
