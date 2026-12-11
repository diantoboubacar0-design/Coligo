-- The private.is_admin helper is an internal authorization predicate.
-- Anonymous callers must not be able to invoke it directly.
revoke all on function private.is_admin() from public, anon;
grant execute on function private.is_admin() to authenticated;
