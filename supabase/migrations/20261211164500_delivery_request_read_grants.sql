-- Allow signed-in users to read delivery requests and offers.
-- Row visibility remains restricted by the existing RLS policies:
-- clients see their own requests, assigned drivers see their requests,
-- approved drivers see only open negotiable requests, and admins see all.
grant select on table public.delivery_requests to authenticated;
grant select on table public.delivery_request_offers to authenticated;
