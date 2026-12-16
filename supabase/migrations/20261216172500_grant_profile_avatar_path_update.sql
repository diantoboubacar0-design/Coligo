-- Allow authenticated users to update only their own profile photo path.
-- Row-level security still enforces id = auth.uid(); no other profile columns are writable.
grant update (avatar_path) on table public.profiles to authenticated;
