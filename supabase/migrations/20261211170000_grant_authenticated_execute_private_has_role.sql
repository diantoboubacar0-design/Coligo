-- Allow authenticated RLS policy evaluation of the private role helper.
-- The helper is SECURITY DEFINER with a fixed empty search_path and fully
-- qualified table references. It exposes only a boolean role check.
REVOKE ALL ON FUNCTION private.has_role(uuid, public.app_role) FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA private TO authenticated;
GRANT EXECUTE ON FUNCTION private.has_role(uuid, public.app_role) TO authenticated;
