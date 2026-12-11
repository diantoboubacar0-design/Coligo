-- Restrict direct API execution of the event-trigger function.
-- The existing PostgreSQL event trigger continues to invoke it for DDL events.
REVOKE EXECUTE ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF has_function_privilege('anon', 'public.rls_auto_enable()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.rls_auto_enable()', 'EXECUTE') THEN
    RAISE EXCEPTION 'rls_auto_enable remains directly executable by API roles';
  END IF;
END;
$$;
