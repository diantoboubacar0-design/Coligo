-- Merchant-controlled availability and opening hours (Burkina Faso local time).
alter table public.establishments
  add column if not exists is_available boolean not null default true,
  add column if not exists hours_enabled boolean not null default false,
  add column if not exists opening_hours jsonb not null default
    '{"mon":[],"tue":[],"wed":[],"thu":[],"fri":[],"sat":[],"sun":[]}'::jsonb;

create or replace function private.valid_establishment_opening_hours(p_hours jsonb)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_day text;
  v_slots jsonb;
  v_slot jsonb;
  v_open text;
  v_close text;
begin
  if p_hours is null or pg_catalog.jsonb_typeof(p_hours) <> 'object' then
    return false;
  end if;

  for v_day, v_slots in select key, value from pg_catalog.jsonb_each(p_hours)
  loop
    if v_day not in ('mon','tue','wed','thu','fri','sat','sun')
       or pg_catalog.jsonb_typeof(v_slots) <> 'array'
       or pg_catalog.jsonb_array_length(v_slots) > 1 then
      return false;
    end if;

    for v_slot in select value from pg_catalog.jsonb_array_elements(v_slots)
    loop
      if pg_catalog.jsonb_typeof(v_slot) <> 'object'
         or not (v_slot ? 'open')
         or not (v_slot ? 'close') then
        return false;
      end if;
      v_open := v_slot->>'open';
      v_close := v_slot->>'close';
      if v_open !~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$'
         or v_close !~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$'
         or v_open::time >= v_close::time then
        return false;
      end if;
    end loop;
  end loop;
  return true;
exception when others then
  return false;
end;
$$;

create or replace function private.is_establishment_open(p_establishment_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_est public.establishments%rowtype;
  v_local timestamp without time zone;
  v_day text;
begin
  select * into v_est
  from public.establishments
  where id = p_establishment_id;

  if not found or v_est.status <> 'approved' or not v_est.is_available then
    return false;
  end if;
  if not v_est.hours_enabled then
    return true;
  end if;

  v_local := pg_catalog.timezone('Africa/Ouagadougou', pg_catalog.now());
  v_day := case pg_catalog.extract(dow from v_local)::integer
    when 0 then 'sun' when 1 then 'mon' when 2 then 'tue'
    when 3 then 'wed' when 4 then 'thu' when 5 then 'fri' else 'sat'
  end;

  return exists (
    select 1
    from pg_catalog.jsonb_array_elements(v_est.opening_hours->v_day) as slot(value)
    where v_local::time >= (slot.value->>'open')::time
      and v_local::time < (slot.value->>'close')::time
  );
end;
$$;

revoke all on function private.valid_establishment_opening_hours(jsonb) from public, anon, authenticated;
revoke all on function private.is_establishment_open(uuid) from public, anon, authenticated;

create or replace function public.merchant_update_establishment_availability(
  p_establishment_id uuid,
  p_is_available boolean,
  p_hours_enabled boolean,
  p_opening_hours jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_est public.establishments%rowtype;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if not private.has_role(v_uid, 'commerce'::public.app_role) then
    raise exception 'approved_merchant_role_required';
  end if;

  select * into v_est
  from public.establishments
  where id = p_establishment_id
  for update;

  if not found then raise exception 'establishment_not_found'; end if;
  if v_est.owner_user_id <> v_uid then raise exception 'not_authorized'; end if;
  if v_est.status <> 'approved' then raise exception 'establishment_not_available'; end if;
  if p_is_available is null or p_hours_enabled is null
     or not private.valid_establishment_opening_hours(p_opening_hours) then
    raise exception 'invalid_opening_hours';
  end if;

  update public.establishments
  set is_available = p_is_available,
      hours_enabled = p_hours_enabled,
      opening_hours = p_opening_hours,
      updated_at = pg_catalog.now()
  where id = p_establishment_id
  returning * into v_est;

  return pg_catalog.jsonb_build_object(
    'establishment_id', v_est.id,
    'is_available', v_est.is_available,
    'hours_enabled', v_est.hours_enabled,
    'opening_hours', v_est.opening_hours,
    'accepting_orders_now', private.is_establishment_open(v_est.id)
  );
end;
$$;

revoke all on function public.merchant_update_establishment_availability(uuid, boolean, boolean, jsonb) from public, anon;
grant execute on function public.merchant_update_establishment_availability(uuid, boolean, boolean, jsonb) to authenticated;

create or replace function public.cart_add_item(p_establishment_id uuid, p_product_id uuid, p_qty integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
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
  if not private.is_establishment_open(v_est.id) then raise exception 'establishment_not_accepting_orders'; end if;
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
    update public.cart_items set qty = v_qty, unit_price_xof = v_product.price_xof, updated_at = now()
      where id = v_item.id returning * into v_item;
  else
    insert into public.cart_items(cart_id, product_id, qty, unit_price_xof)
    values (v_cart.id, p_product_id, v_qty, v_product.price_xof)
    returning * into v_item;
  end if;

  update public.carts set updated_at = now() where id = v_cart.id;
  return jsonb_build_object('cart_id', v_cart.id, 'item_id', v_item.id, 'qty', v_item.qty);
end;
$function$;

create or replace function public.marketplace_create_order_from_cart(p_cart_id uuid, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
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
  perform set_config('app.allow_stock_write','1',true);
  select * into v_cart from public.carts where id = p_cart_id for update;
  if not found then raise exception 'cart_not_found'; end if;
  if v_cart.user_id <> v_uid then raise exception 'not_authorized'; end if;
  if v_cart.status <> 'open' then raise exception 'cart_not_open'; end if;

  select * into v_est from public.establishments where id = v_cart.establishment_id;
  if not found then raise exception 'establishment_not_found'; end if;
  if v_est.status <> 'approved' then raise exception 'establishment_not_available'; end if;
  if not private.is_establishment_open(v_est.id) then raise exception 'establishment_not_accepting_orders'; end if;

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
