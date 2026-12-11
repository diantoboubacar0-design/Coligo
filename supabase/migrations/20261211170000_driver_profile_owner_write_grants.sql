-- Authenticated couriers may create and update their own pending profile.
-- Existing RLS policies restrict rows and prevent self-approval.
grant insert, update on table public.driver_profiles to authenticated;
