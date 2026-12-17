-- Wholesale pricing per product; server recalculates cart and order unit prices.
alter table public.products
  add column if not exists wholesale_min_qty integer,
  add column if not exists wholesale_price_xof integer;

alter table public.products
  drop constraint if exists products_wholesale_pricing_valid,
  add constraint products_wholesale_pricing_valid check (
    (wholesale_min_qty is null and wholesale_price_xof is null)
    or (wholesale_min_qty >= 2 and wholesale_price_xof >= 0 and wholesale_price_xof < price_xof)
  );

﻿-- Phase 2 RPCs (additive). Secure, server-side stock/order/cart operations.

create or replace function public.merchant_adjust_stock(
  p_product_id uuid,
  p_delta integer,
  p_reason text,
  p_note text default null
) returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_product public.products%rowtype;
  v_est public.establishments%rowtype;
  v_before int;
  v_after int;
  v_reason text := btrim(coalesce(p_reason,''));
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if p_delta = 0 then raise exception 'delta_zero'; end if;
  if char_length(v_reason) < 2 then raise exception 'reason_required'; end if;
  select * into v_product from public.products where id = p_product_id for update;
  if not found then raise exception 'product_not_found'; end if;
  select * into v_est from public.establishments where id = v_product.establishment_id;
  if not found then raise exception 'establishment_not_found'; end if;
  if not (v_est.owner_user_id = v_uid or private.is_admin()) then raise exception 'not_authorized'; end if;
  if not v_product.track_stock then raise exception 'stock_not_tracked'; end if;
  v_before := v_product.stock_qty;
  v_after := v_before + p_delta;
  if v_after < 0 then raise exception 'insufficient_stock'; end if;
  update public.products set stock_qty = v_after, updated_at = now() where id = p_product_id;
  insert into public.product_stock_movements(product_id, establishment_id, delta, stock_before, stock_after, reason, ref_type, ref_id, actor_user_id, note)
  values (p_product_id, v_product.establishment_id, p_delta, v_before, v_after, v_reason, 'manual', null, v_uid, nullif(btrim(coalesce(p_note,'')),''));
  return jsonb_build_object('product_id', p_product_id, 'stock_before', v_before, 'stock_after', v_after);
end;
$function$;

create or replace function public.cart_add_item(
  p_establishment_id uuid,
  p_product_id uuid,
  p_qty integer
) returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_product public.products%rowtype;
  v_est public.establishments%rowtype;
  v_cart public.carts%rowtype;
  v_item public.cart_items%rowtype;
  v_qty int := greatest(1, coalesce(p_qty,1));
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  select * into v_est from public.establishments where id = p_establishment_id;
  if not found then raise exception 'establishment_not_found'; end if;
  if v_est.status <> 'approved' then raise exception 'establishment_not_available'; end if;
  select * into v_product from public.products where id = p_product_id;
  if not found then raise exception 'product_not_found'; end if;
  if v_product.establishment_id <> p_establishment_id then raise exception 'product_establishment_mismatch'; end if;
  if not v_product.is_active then raise exception 'product_not_available'; end if;
  if v_product.track_stock and v_product.stock_qty < v_qty then raise exception 'insufficient_stock'; end if;

  select * into v_cart from public.carts
    where user_id = v_uid and establishment_id = p_establishment_id and status='open'
    for update;
  if not found then
    insert into public.carts(user_id, establishment_id, status) values (v_uid, p_establishment_id, 'open')
    returning * into v_cart;
  end if;

  select * into v_item from public.cart_items where cart_id = v_cart.id and product_id = p_product_id for update;
  if found then
    v_qty := v_item.qty + v_qty;
    if v_product.track_stock and v_product.stock_qty < v_qty then raise exception 'insufficient_stock'; end if;
    update public.cart_items set qty = v_qty, unit_price_xof = case when v_product.wholesale_min_qty is not null and v_qty >= v_product.wholesale_min_qty then v_product.wholesale_price_xof else v_product.price_xof end, updated_at = now()
      where id = v_item.id returning * into v_item;
  else
    insert into public.cart_items(cart_id, product_id, qty, unit_price_xof)
    values (v_cart.id, p_product_id, v_qty, case when v_product.wholesale_min_qty is not null and v_qty >= v_product.wholesale_min_qty then v_product.wholesale_price_xof else v_product.price_xof end)
    returning * into v_item;
  end if;

  update public.carts set updated_at = now() where id = v_cart.id;
  return jsonb_build_object('cart_id', v_cart.id, 'item_id', v_item.id, 'qty', v_item.qty);
end;
$function$;

create or replace function public.cart_set_item_qty(p_cart_item_id uuid, p_qty integer)
returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_item public.cart_items%rowtype;
  v_cart public.carts%rowtype;
  v_product public.products%rowtype;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  select * into v_item from public.cart_items where id = p_cart_item_id for update;
  if not found then raise exception 'cart_item_not_found'; end if;
  select * into v_cart from public.carts where id = v_item.cart_id for update;
  if v_cart.user_id <> v_uid then raise exception 'not_authorized'; end if;
  if v_cart.status <> 'open' then raise exception 'cart_not_open'; end if;
  if coalesce(p_qty,0) <= 0 then
    delete from public.cart_items where id = p_cart_item_id;
    update public.carts set updated_at=now() where id=v_cart.id;
    return jsonb_build_object('cart_id', v_cart.id, 'deleted', true);
  end if;
  select * into v_product from public.products where id = v_item.product_id;
  if v_product.track_stock and v_product.stock_qty < p_qty then raise exception 'insufficient_stock'; end if;
  update public.cart_items set qty = p_qty, unit_price_xof = case when v_product.wholesale_min_qty is not null and p_qty >= v_product.wholesale_min_qty then v_product.wholesale_price_xof else v_product.price_xof end, updated_at=now() where id=p_cart_item_id returning * into v_item;
  update public.carts set updated_at=now() where id=v_cart.id;
  return jsonb_build_object('cart_id', v_cart.id, 'item_id', v_item.id, 'qty', v_item.qty);
end;
$function$;

create or replace function public.cart_clear(p_cart_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $function$
declare v_uid uuid := auth.uid(); v_cart public.carts%rowtype;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  select * into v_cart from public.carts where id=p_cart_id for update;
  if not found then raise exception 'cart_not_found'; end if;
  if v_cart.user_id <> v_uid and not private.is_admin() then raise exception 'not_authorized'; end if;
  delete from public.cart_items where cart_id = p_cart_id;
  update public.carts set updated_at=now() where id=p_cart_id;
end;
$function$;


﻿-- Phase 2 order RPCs (additive)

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
    select ci.id as cart_item_id, ci.product_id, ci.qty, p.name, p.price_xof, p.wholesale_min_qty, p.wholesale_price_xof, p.is_active, p.track_stock, p.stock_qty, p.establishment_id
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
    v_price := case when v_item.wholesale_min_qty is not null and v_item.qty >= v_item.wholesale_min_qty then v_item.wholesale_price_xof else v_item.price_xof end;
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

