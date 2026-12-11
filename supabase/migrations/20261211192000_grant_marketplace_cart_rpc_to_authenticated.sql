-- Marketplace client UI calls these RPCs directly from an authenticated session.
-- Both SECURITY DEFINER functions validate auth.uid() and cart/product ownership;
-- keep anonymous/public execution disabled.
revoke all on function public.cart_add_item(uuid, uuid, integer) from public, anon;
revoke all on function public.marketplace_create_order_from_cart(uuid, text) from public, anon;

grant execute on function public.cart_add_item(uuid, uuid, integer) to authenticated;
grant execute on function public.marketplace_create_order_from_cart(uuid, text) to authenticated;
