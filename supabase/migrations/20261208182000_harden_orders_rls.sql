-- Harden marketplace order tables: RPC/service-role only for writes.
-- Fixes direct tampering risk on orders/order_items/order_status_history.

-- Orders: reads remain scoped; no direct client writes.
alter table public.orders enable row level security;
drop policy if exists orders_insert on public.orders;
drop policy if exists orders_update_owner_admin on public.orders;
drop policy if exists orders_update on public.orders;
drop policy if exists orders_delete on public.orders;
drop policy if exists orders_insert_client on public.orders;
-- no client INSERT/UPDATE/DELETE policies on orders (intentionally). RPCs use SECURITY DEFINER.

-- Order items: immutable from client side.
alter table public.order_items enable row level security;
drop policy if exists order_items_insert_buyer on public.order_items;
drop policy if exists order_items_insert on public.order_items;
drop policy if exists order_items_update on public.order_items;
drop policy if exists order_items_delete on public.order_items;
-- no client INSERT/UPDATE/DELETE policies on order_items.

-- Order status history: append-only via RPC/trigger/service role.
alter table public.order_status_history enable row level security;
drop policy if exists order_status_history_insert on public.order_status_history;
drop policy if exists order_status_history_update on public.order_status_history;
drop policy if exists order_status_history_delete on public.order_status_history;

-- Defensive: block direct cart/order-coupled stock field writes remains enforced by trigger.
-- Ensure only service role can bypass RLS; authenticated clients have no write policies.
