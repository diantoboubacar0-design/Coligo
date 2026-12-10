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
import { computeBreakdown, normalizeConfig, DEFAULT_CONFIG } from "../_shared/finance.ts";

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
  const SASPAY_API_BASE = (Deno.env.get("SASPAY_API_BASE") || "https://sandbox-api.saspay.me/api/v1").replace(/\/$/, "");
  // GARDE-FOU: sandbox uniquement + clé test uniquement (aucun paiement réel)
  if (!SASPAY_API_BASE.includes("sandbox-api.saspay.me")) {
    return json({ success: false, ok: false, error: "Refusé: SASPAY_API_BASE doit être sandbox-api.saspay.me (aucun prod)." }, 500);
  }
  const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
  const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const PUBLIC_SITE_URL = (Deno.env.get("PUBLIC_SITE_URL") || "").replace(/\/$/, "");

  if (SASPAY_SECRET_KEY && !SASPAY_SECRET_KEY.startsWith("sk_test_")) {
    return json({ success: false, ok: false, error: "Refusé: SASPAY_SECRET_KEY doit être une clé test sk_test_ (aucun paiement réel)." }, 500);
  }
  if (!SASPAY_SECRET_KEY || !SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !PUBLIC_SITE_URL) {
    return json({ success: false, error: "Configuration serveur manquante." }, 500);
  }

  let body: any;
  try { body = await req.json(); } catch { return json({ success: false, error: "JSON invalide." }, 400); }

  const customer_name_in = String(body?.customer_name || "").trim();
  const customer_email_in = String(body?.customer_email || "").trim();
  const customer_phone = String(body?.customer_phone || "").trim();
  const description = String(body?.description || "Paiement ColiGo").trim().slice(0, 140);
  const order_type = String(body?.order_type || "commande").trim().slice(0, 40);
  let merchant_space = ["boutique","restaurant","none"].includes(String(body?.merchant_space||"")) ? String(body?.merchant_space) : "boutique";
  let product_amount_xof = Math.max(0, Math.round(Number(body?.product_amount_xof ?? body?.amount_xof ?? body?.amount ?? 0)));
  let delivery_fee_xof = Math.max(0, Math.round(Number(body?.delivery_fee_xof ?? 0)));

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
  const reference = String(body?.reference || ref());
  const order_id_in = String(body?.order_id || "").trim() || null;

  // Source de verite serveur pour les commandes marketplace: ignorer les montants client.
  let linkedOrder: any = null;
  if (order_id_in) {
    const { data: ord } = await supabase.from("orders").select("id,reference,user_id,establishment_id,status,product_total_xof,delivery_fee_xof,payment_reference,establishments(name,kind)").eq("id", order_id_in).maybeSingle();
    if (!ord) return json({ success: false, error: "Commande marketplace introuvable." }, 404);
    if (!["pending_payment","payment_failed"].includes(String(ord.status))) return json({ success: false, error: "Commande non payable." }, 409);
    if (ord.payment_reference && ord.payment_reference !== reference) return json({ success: false, error: "Référence paiement incohérente pour cette commande." }, 409);
    product_amount_xof = Math.max(0, Math.round(Number(ord.product_total_xof || 0)));
    delivery_fee_xof = Math.max(0, Math.round(Number(ord.delivery_fee_xof || 0)));
    merchant_space = ord.establishments?.kind === 'restaurant' ? 'restaurant' : 'boutique';
    linkedOrder = ord;
  } else {
    // if reference already linked to an order, enforce its totals
    const { data: ordByRef } = await supabase.from("orders").select("id,reference,user_id,establishment_id,status,product_total_xof,delivery_fee_xof,payment_reference,establishments(name,kind)").eq("payment_reference", reference).maybeSingle();
    if (ordByRef) {
      if (!["pending_payment","payment_failed","paid"].includes(String(ordByRef.status))) return json({ success: false, error: "Commande non payable." }, 409);
      product_amount_xof = Math.max(0, Math.round(Number(ordByRef.product_total_xof || 0)));
      delivery_fee_xof = Math.max(0, Math.round(Number(ordByRef.delivery_fee_xof || 0)));
      merchant_space = ordByRef.establishments?.kind === 'restaurant' ? 'restaurant' : 'boutique';
      linkedOrder = ordByRef;
    }
  }

  const order_gross_xof = product_amount_xof + delivery_fee_xof;
  const customer_name = customer_name_in || (linkedOrder ? 'Client ColiGo' : '');
  const customer_email = customer_email_in;

  if (!Number.isInteger(product_amount_xof) || product_amount_xof <= 0) return json({ success: false, error: "Montant produits XOF invalide." }, 400);
  if (!Number.isInteger(delivery_fee_xof) || delivery_fee_xof < 0) return json({ success: false, error: "Frais de livraison XOF invalides." }, 400);
  if (!Number.isInteger(order_gross_xof) || order_gross_xof <= 0) return json({ success: false, error: "Montant commande invalide." }, 400);
  if (!customer_name) return json({ success: false, error: "Nom client requis." }, 400);
  if (!customer_email || !customer_email.includes("@")) return json({ success: false, error: "Email client requis." }, 400);

  // Config finance (admin) - source de verite serveur
  const { data: cfgRow } = await supabase.from("coligo_finance_config").select("*").eq("id", "default").maybeSingle();
  const financeConfig = normalizeConfig(cfgRow || DEFAULT_CONFIG);
  const breakdown = computeBreakdown({ product_amount_xof, delivery_fee_xof, reported_fee_xof: null, config: financeConfig });
  const amount = breakdown.amount_paid_xof; // montant total facture au client (produits + livraison + part client frais Saspay connue)

  // Idempotence locale: si la reference existe deja avec une session, renvoyer la session.
  const { data: existing } = await supabase
    .from("coligo_payment_orders")
    .select("reference,status,saspay_checkout_url,saspay_checkout_id,amount_xof,client_total_xof,product_amount_xof,delivery_fee_xof,saspay_fee_total_xof,saspay_fee_client_xof,saspay_fee_merchant_xof,coligo_commission_amount_xof,merchant_net_xof,fee_split_applied,saspay_fee_source,order_id,metadata")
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
        breakdown: {
          product_amount_xof: existing.product_amount_xof,
          delivery_fee_xof: existing.delivery_fee_xof,
          order_gross_xof: Number(existing.product_amount_xof||0)+Number(existing.delivery_fee_xof||0),
          saspay_fee_total_xof: existing.saspay_fee_total_xof,
          saspay_fee_client_xof: existing.saspay_fee_client_xof,
          saspay_fee_merchant_xof: existing.saspay_fee_merchant_xof,
          coligo_commission_amount_xof: existing.coligo_commission_amount_xof,
          merchant_net_xof: existing.merchant_net_xof,
          client_total_xof: existing.client_total_xof || existing.amount_xof,
          amount_paid_xof: existing.amount_xof,
          fee_split_applied: existing.fee_split_applied,
          saspay_fee_source: existing.saspay_fee_source,
        },
      },
    });
  }

  // Creer l'ordre local (pending) avant l'appel Saspay.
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
    product_amount_xof: breakdown.product_amount_xof,
    delivery_fee_xof: breakdown.delivery_fee_xof,
    order_gross_xof: breakdown.order_gross_xof,
    saspay_fee_total_xof: breakdown.saspay_fee_total_xof,
    saspay_fee_client_xof: breakdown.saspay_fee_client_xof,
    saspay_fee_merchant_xof: breakdown.saspay_fee_merchant_xof,
    saspay_fee_source: breakdown.saspay_fee_source,
    fee_split_applied: breakdown.fee_split_applied,
    fee_split_client_percent: breakdown.fee_split_client_percent,
    fee_split_merchant_percent: breakdown.fee_split_merchant_percent,
    coligo_commission_percent: breakdown.coligo_commission_percent,
    coligo_commission_base: breakdown.coligo_commission_base,
    coligo_commission_amount_xof: breakdown.coligo_commission_amount_xof,
    merchant_net_xof: breakdown.merchant_net_xof,
    amount_paid_xof: breakdown.amount_paid_xof,
    client_total_xof: breakdown.client_total_xof,
    merchant_space,
    order_id: existing?.order_id || body?.order_id || null,
    metadata: { ...(existing?.metadata || {}), order_type, source: existing?.metadata?.source || "coligo-web", merchant_space, finance_breakdown: breakdown, market_order_id: existing?.metadata?.market_order_id || body?.order_id || null },
  }, { onConflict: "reference" });
  if (upsertErr) return json({ success: false, error: "Impossible de creer la commande.", detail: upsertErr.message }, 500);

  const return_url = `${PUBLIC_SITE_URL}/paiement/retour.html?reference=${encodeURIComponent(reference)}`;

  // Appel officiel Saspay checkout-session (doc: POST /checkout-sessions/)
    const saspayRes = await fetch(`${SASPAY_API_BASE}/checkout-sessions/`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${SASPAY_SECRET_KEY}`,
      "Content-Type": "application/json",
      "Idempotency-Key": reference, // meme intention => meme cle (doc SasPay idempotence)
    },
    body: JSON.stringify({
      amount: amount.toFixed(2),        // total client a payer (produits + livraison + part client frais Saspay connue)
      currency: "XOF",                  // Burkina Faso
      description,
      country: "BF",
      customer_email,
      customer_name,
      customer_phone,
      return_url,
      metadata: {
        reference, order_type, app: "coligo", merchant_space,
        product_amount_xof: breakdown.product_amount_xof,
        delivery_fee_xof: breakdown.delivery_fee_xof,
        coligo_commission_amount_xof: breakdown.coligo_commission_amount_xof,
        saspay_fee_client_xof: breakdown.saspay_fee_client_xof,
        saspay_fee_merchant_xof: breakdown.saspay_fee_merchant_xof,
        saspay_fee_source: breakdown.saspay_fee_source,
      },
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

  // IMPORTANT: ne jamais marquer "paye" ici. Le client doit etre redirige puis verifie cote serveur.
  return json({
    success: true,
    data: {
      reference,
      status: "initiated",
      checkout_url: d.checkout_url,
      checkout_id: d.id,
      transaction_id: d.transaction || null,
      breakdown: {
        product_amount_xof: breakdown.product_amount_xof,
        delivery_fee_xof: breakdown.delivery_fee_xof,
        order_gross_xof: breakdown.order_gross_xof,
        saspay_fee_total_xof: breakdown.saspay_fee_total_xof,
        saspay_fee_client_xof: breakdown.saspay_fee_client_xof,
        saspay_fee_merchant_xof: breakdown.saspay_fee_merchant_xof,
        saspay_fee_source: breakdown.saspay_fee_source,
        fee_split_applied: breakdown.fee_split_applied,
        fee_split_client_percent: breakdown.fee_split_client_percent,
        fee_split_merchant_percent: breakdown.fee_split_merchant_percent,
        coligo_commission_percent: breakdown.coligo_commission_percent,
        coligo_commission_base: breakdown.coligo_commission_base,
        coligo_commission_amount_xof: breakdown.coligo_commission_amount_xof,
        merchant_net_xof: breakdown.merchant_net_xof,
        client_total_xof: breakdown.client_total_xof,
        amount_paid_xof: breakdown.amount_paid_xof,
        currency: "XOF",
      },
    },
  });
});
