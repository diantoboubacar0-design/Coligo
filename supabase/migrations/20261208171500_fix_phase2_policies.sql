-- Amend product/cart/order policies to use helper functions (safer with RLS on establishments)

drop policy if exists products_select on public.products;
create policy products_select on public.products for select using (
  private.is_admin()
  or private.establishment_is_owner(establishment_id)
  or (is_active = true and private.establishment_is_approved(establishment_id))
);

drop policy if exists products_owner_insert on public.products;
create policy products_owner_insert on public.products for insert with check (
  created_by = auth.uid() and private.establishment_is_owner(establishment_id)
);
drop policy if exists products_owner_update on public.products;
create policy products_owner_update on public.products for update using (
  private.is_admin() or private.establishment_is_owner(establishment_id)
) with check (
  private.is_admin() or private.establishment_is_owner(establishment_id)
);
drop policy if exists products_owner_delete on public.products;
create policy products_owner_delete on public.products for delete using (
  private.is_admin() or private.establishment_is_owner(establishment_id)
);

drop policy if exists stock_movements_select on public.product_stock_movements;
create policy stock_movements_select on public.product_stock_movements for select using (
  private.is_admin() or private.establishment_is_owner(establishment_id)
);

drop policy if exists orders_select on public.orders;
create policy orders_select on public.orders for select using (
  user_id = auth.uid() or private.is_admin() or private.establishment_is_owner(establishment_id)
);
drop policy if exists orders_update_owner_admin on public.orders;
create policy orders_update_owner_admin on public.orders for update using (
  private.is_admin() or private.establishment_is_owner(establishment_id)
);
drop policy if exists order_items_select on public.order_items;
create policy order_items_select on public.order_items for select using (
  exists (select 1 from public.orders o where o.id = order_items.order_id and (
    o.user_id = auth.uid() or private.is_admin() or private.establishment_is_owner(o.establishment_id)
  ))
);
drop policy if exists order_status_history_select on public.order_status_history;
create policy order_status_history_select on public.order_status_history for select using (
  exists (select 1 from public.orders o where o.id = order_status_history.order_id and (
    o.user_id = auth.uid() or private.is_admin() or private.establishment_is_owner(o.establishment_id)
  ))
);

-- tighten: no direct client inserts into orders/order_items/order_status_history (RPC/service only)
drop policy if exists orders_insert on public.orders;
drop policy if exists order_items_insert_buyer on public.order_items;
