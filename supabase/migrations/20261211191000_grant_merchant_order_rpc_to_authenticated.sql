-- Restore authenticated execution for the merchant order workflow.
-- The SECURITY DEFINER bodies enforce approved merchant ownership or admin access.
-- Anonymous callers remain explicitly denied.
revoke all on function public.merchant_set_order_status(uuid,text,text) from public, anon;
revoke all on function public.merchant_cancel_order(uuid,text) from public, anon;
grant execute on function public.merchant_set_order_status(uuid,text,text) to authenticated;
grant execute on function public.merchant_cancel_order(uuid,text) to authenticated;
