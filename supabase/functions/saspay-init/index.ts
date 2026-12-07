/**
 * ColiGo - endpoint Supabase Edge Function (Deno) : initialisation paiement Saspay.
 * Source officielle (SasPay docs):
 * - POST /checkout-sessions/  https://docs.saspay.me (OpenAPI: /checkout-sessions/)
 * - Auth: Authorization: Bearer sk_... (secret, serveur uniquement)
 * - Idempotency-Key recommandé
 * 
 * Secrets requis (Supabase Edge secrets, JAMAIS dans le front):
 *   SASPAY_SECRET_KEY=sk_...
 *   SASPAY_API_BASE=https://api.saspay.me/api/v1
 *   SUPABASE_URL=...
 *   SUPABASE_SERVICE_ROLE_KEY=...
 *   PUBLIC_SITE_URL=https://<site-coligo>
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

function ref() {
  const d = new Date();
  const ymd = d.toISOString().slice(0, 10).replace(/-/g, "");
  const rnd = crypto.randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase();
  return `CG-${ymd}-${rnd}`;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ success: false, error: "Method not allowed" }, 405);

  const SASPAY_SECRET_KEY = Deno.env.get("SASPAY_SECRET_KEY");
  const SASPAY_API_BASE = (Deno.env.get("SASPAY_API_BASE") || "https://api.saspay.me/api/v1").replace(/\/$/, "");
  const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
  const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const PUBLIC_SITE_URL = (Deno.env.get("PUBLIC_SITE_URL") || "").replace(/\/$/, "");

  if (!SASPAY_SECRET_KEY || !SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !PUBLIC_SITE_URL) {
    return json({ success: false, error: "Configuration serveur manquante." }, 500);
  }

  let body: any;
  try { body = await req.json(); } catch { return json({ success: false, error: "JSON invalide." }, 400); }

  const amount = Number(body?.amount_xof ?? body?.amount);
  const customer_name = String(body?.customer_name || "").trim();
  const customer_email = String(body?.customer_email || "").trim();
  const customer_phone = String(body?.customer_phone || "").trim();
  const description = String(body?.description || "Paiement ColiGo").trim().slice(0, 140);
  const order_type = String(body?.order_type || "commande").trim().slice(0, 40);

  if (!Number.isInteger(amount) || amount <= 0) return json({ success: false, error: "Montant XOF invalide." }, 400);
  if (!customer_name) return json({ success: false, error: "Nom client requis." }, 400);
  if (!customer_email || !customer_email.includes("@")) return json({ success: false, error: "Email client requis." }, 400);

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
  const reference = String(body?.reference || ref());

  // Idempotence locale: si la référence existe déjà avec une session, renvoyer la session.
  const { data: existing } = await supabase
    .from("coligo_payment_orders")
    .select("reference,status,saspay_checkout_url,saspay_checkout_id")
    .eq("reference", reference)
    .maybeSingle();

  if (existing?.saspay_checkout_url && ["initiated", "pending"].includes(existing.status)) {
    return json({
      success: true,
      data: {
        reference: existing.reference,
        status: existing.status,
        checkout_url: existing.saspay_checkout_url,
        checkout_id: existing.saspay_checkout_id,
        reused: true,
      },
    });
  }

  // Créer l'ordre local (pending) avant l'appel Saspay.
  const { error: upsertErr } = await supabase.from("coligo_payment_orders").upsert({
    reference,
    description,
    amount_xof: amount,
    currency: "XOF",
    country: "BF",
    customer_name,
    customer_email,
    customer_phone: customer_phone || null,
    status: "pending",
    metadata: { order_type, source: "coligo-web" },
  }, { onConflict: "reference" });
  if (upsertErr) return json({ success: false, error: "Impossible de créer la commande." }, 500);

  const return_url = `${PUBLIC_SITE_URL}/paiement/retour.html?reference=${encodeURIComponent(reference)}`;

  // Appel officiel Saspay checkout-session (doc: POST /checkout-sessions/)
  const saspayRes = await fetch(`${SASPAY_API_BASE}/checkout-sessions/`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${SASPAY_SECRET_KEY}`,
      "Content-Type": "application/json",
      "Idempotency-Key": reference, // même intention => même clé (doc SasPay idempotence)
    },
    body: JSON.stringify({
      amount: amount.toFixed(2),        // "5000.00"
      currency: "XOF",                  // Burkina Faso
      description,
      country: "BF",
      customer_email,
      customer_name,
      customer_phone,
      return_url,
      metadata: { reference, order_type, app: "coligo" },
    }),
  });

  const payload = await saspayRes.json().catch(() => ({}));
  if (!saspayRes.ok || !payload?.success) {
    await supabase.from("coligo_payment_orders").update({
      status: "failed",
      failed_at: new Date().toISOString(),
      metadata: { order_type, source: "coligo-web", saspay_error: payload },
    }).eq("reference", reference);
    return json({ success: false, error: payload?.error?.message || "SasPay: initialisation échouée.", detail: payload }, 502);
  }

  const d = payload.data || {};
  await supabase.from("coligo_payment_orders").update({
    status: "initiated",
    saspay_checkout_id: d.id || null,
    saspay_checkout_slug: d.slug || null,
    saspay_checkout_url: d.checkout_url || null,
    saspay_status: d.status || "PENDING",
    metadata: { order_type, source: "coligo-web", saspay_checkout: d },
  }).eq("reference", reference);

  // IMPORTANT: ne jamais marquer "payé" ici. Le client doit être redirigé puis vérifié côté serveur.
  return json({
    success: true,
    data: {
      reference,
      status: "initiated",
      checkout_url: d.checkout_url,
      checkout_id: d.id,
      transaction_id: d.transaction || null,
    },
  });
});
