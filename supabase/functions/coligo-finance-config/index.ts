/**
 * Retired legacy endpoint.
 *
 * Finance configuration and reporting are now handled by authenticated
 * Postgres RPCs protected by private.is_admin() and the admin AAL2 gate.
 * This endpoint previously relied on a shared x-coligo-admin-token header
 * and service_role access. It is intentionally closed to prevent bypassing
 * the current account-based authorization model.
 */
const cors = {
  "Access-Control-Allow-Origin": "https://diantoboubacar0-design.github.io",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Vary": "Origin",
};

Deno.serve((req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors });
  }
  return new Response(
    JSON.stringify({ success: false, error: "Endpoint retired. Use the authenticated ColiGo admin RPC." }),
    {
      status: 410,
      headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
    },
  );
});
