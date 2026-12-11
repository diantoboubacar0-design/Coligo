-- Phase 2 RLS (additive)
alter table public.product_categories enable row level security;
alter table public.products enable row level security;
alter table public.product_stock_movements enable row level security;
alter table public.carts enable row level security;
alter table public.cart_items enable row level security;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.order_status_history enable row level security;

-- categories: readable by all (public storefront), writable by admin only
drop policy if exists product_categories_select on public.product_categories;
create policy product_categories_select on public.product_categories for select using (is_active = true or private.is_admin());
drop policy if exists product_categories_admin_insert on public.product_categories;
create policy product_categories_admin_insert on public.product_categories for insert with check (private.is_admin());
drop policy if exists product_categories_admin_update on public.product_categories;
create policy product_categories_admin_update on public.product_categories for update using (private.is_admin()) with check (private.is_admin());
drop policy if exists product_categories_admin_delete on public.product_categories;
create policy product_categories_admin_delete on public.product_categories for delete using (private.is_admin());

-- products: public can read active products of approved establishments; owner manages own; admin all
drop policy if exists products_select on public.products;
create policy products_select on public.products for select using (
  private.is_admin()
  or exists (select 1 from public.establishments e where e.id = products.establishment_id and e.owner_user_id = auth.uid())
  or (is_active = true and exists (select 1 from public.establishments e where e.id = products.establishment_id and e.status = 'approved'))
);
drop policy if exists products_owner_insert on public.products;
create policy products_owner_insert on public.products for insert with check (
  created_by = auth.uid() and exists (select 1 from public.establishments e where e.id = establishment_id and e.owner_user_id = auth.uid())
);
drop policy if exists products_owner_update on public.products;
create policy products_owner_update on public.products for update using (
  exists (select 1 from public.establishments e where e.id = products.establishment_id and e.owner_user_id = auth.uid()) or private.is_admin()
) with check (
  exists (select 1 from public.establishments e where e.id = products.establishment_id and e.owner_user_id = auth.uid()) or private.is_admin()
);
drop policy if exists products_owner_delete on public.products;
create policy products_owner_delete on public.products for delete using (
  exists (select 1 from public.establishments e where e.id = products.establishment_id and e.owner_user_id = auth.uid()) or private.is_admin()
);

-- stock movements: owner/admin read; writes via RPC only (no direct client insert policy)
drop policy if exists stock_movements_select on public.product_stock_movements;
create policy stock_movements_select on public.product_stock_movements for select using (
  private.is_admin() or exists (select 1 from public.establishments e where e.id = product_stock_movements.establishment_id and e.owner_user_id = auth.uid())
);

-- carts: owner only
drop policy if exists carts_select on public.carts;
create policy carts_select on public.carts for select using (user_id = auth.uid() or private.is_admin());
drop policy if exists carts_insert on public.carts;
create policy carts_insert on public.carts for insert with check (user_id = auth.uid());
drop policy if exists carts_update on public.carts;
create policy carts_update on public.carts for update using (user_id = auth.uid() or private.is_admin()) with check (user_id = auth.uid() or private.is_admin());
drop policy if exists carts_delete on public.carts;
create policy carts_delete on public.carts for delete using (user_id = auth.uid() or private.is_admin());

-- cart items: owner via cart ownership
drop policy if exists cart_items_select on public.cart_items;
create policy cart_items_select on public.cart_items for select using (
  exists (select 1 from public.carts c where c.id = cart_items.cart_id and (c.user_id = auth.uid() or private.is_admin()))
);
drop policy if exists cart_items_insert on public.cart_items;
create policy cart_items_insert on public.cart_items for insert with check (
  exists (select 1 from public.carts c where c.id = cart_items.cart_id and c.user_id = auth.uid())
);
drop policy if exists cart_items_update on public.cart_items;
create policy cart_items_update on public.cart_items for update using (
  exists (select 1 from public.carts c where c.id = cart_items.cart_id and c.user_id = auth.uid())
) with check (
  exists (select 1 from public.carts c where c.id = cart_items.cart_id and c.user_id = auth.uid())
);
drop policy if exists cart_items_delete on public.cart_items;
create policy cart_items_delete on public.cart_items for delete using (
  exists (select 1 from public.carts c where c.id = cart_items.cart_id and c.user_id = auth.uid())
);

-- orders: buyer can read own, establishment owner can read orders for their establishment, admin can read all
drop policy if exists orders_select on public.orders;
create policy orders_select on public.orders for select using (
  user_id = auth.uid() or private.is_admin() or exists (select 1 from public.establishments e where e.id = orders.establishment_id and e.owner_user_id = auth.uid())
);
drop policy if exists orders_insert on public.orders;
create policy orders_insert on public.orders for insert with check (user_id = auth.uid());
drop policy if exists orders_update_owner_admin on public.orders;
create policy orders_update_owner_admin on public.orders for update using (
  private.is_admin() or exists (select 1 from public.establishments e where e.id = orders.establishment_id and e.owner_user_id = auth.uid())
);

drop policy if exists order_items_select on public.order_items;
create policy order_items_select on public.order_items for select using (
  exists (select 1 from public.orders o where o.id = order_items.order_id and (
    o.user_id = auth.uid() or private.is_admin() or exists (select 1 from public.establishments e where e.id = o.establishment_id and e.owner_user_id = auth.uid())
  ))
);
drop policy if exists order_items_insert_buyer on public.order_items;
create policy order_items_insert_buyer on public.order_items for insert with check (
  exists (select 1 from public.orders o where o.id = order_items.order_id and o.user_id = auth.uid())
);

drop policy if exists order_status_history_select on public.order_status_history;
create policy order_status_history_select on public.order_status_history for select using (
  exists (select 1 from public.orders o where o.id = order_status_history.order_id and (
    o.user_id = auth.uid() or private.is_admin() or exists (select 1 from public.establishments e where e.id = o.establishment_id and e.owner_user_id = auth.uid())
  ))
);
