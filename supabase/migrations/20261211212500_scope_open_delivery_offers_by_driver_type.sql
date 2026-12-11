-- Prevent unrelated, suspended, or wrong-company couriers from reading open delivery offers.
drop policy if exists delivery_request_offers_select_driver_open
  on public.delivery_request_offers;

create policy delivery_request_offers_select_driver_open
  on public.delivery_request_offers
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.delivery_requests r
      where r.id = delivery_request_offers.request_id
        and r.status in ('proposed', 'countered')
        and r.assigned_driver_user_id is null
        and private.driver_can_access_delivery_request((select auth.uid()), r.id)
    )
  );
