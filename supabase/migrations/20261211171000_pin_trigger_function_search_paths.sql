-- Trigger helpers use only pg_catalog built-ins and NEW/OLD records.
-- An empty search_path prevents object shadowing in writable schemas.
ALTER FUNCTION public.coligo_touch_updated_at() SET search_path = '';
ALTER FUNCTION public.coligo_set_updated_at() SET search_path = '';
ALTER FUNCTION private.audit_logs_immutable() SET search_path = '';
ALTER FUNCTION private.touch_updated_at() SET search_path = '';
