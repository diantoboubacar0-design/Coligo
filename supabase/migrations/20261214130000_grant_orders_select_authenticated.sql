-- Allow authenticated clients to read their own orders through the Data API.
-- Row visibility remains restricted by the existing orders_select RLS policy.
-- Anonymous access is intentionally not granted.
grant select on table public.orders to authenticated;
