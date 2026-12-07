/**
 * ColiGo - verification serveur SasPay (source de verite).
 * Sources officielles:
 * - GET /payments/{payment_id}/verify/  => statut reel cote gateway
 * - GET /checkout-sessions/{id}/status/  => statut session + transaction associee
 * Regle ColiGo: la commande n'est payee qu'apres verification serveur (ici) ou webhook authentique.
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { computeBreakdown, normalizeConfig, DEFAULT_CONFIG, extractReportedFeeXof } from "../_shared/finance.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

function mapStatus(txStatus?: string | null, sessionStatus?: string | null) {
  const tx = String(txStatus || "").toUpperCase();
  const sess = String(sessionStatus || "").toUpperCase();
  if (tx === "SUCCESS" || sess === "PAID") return "paid";
  if (tx === "FAILED") return "failed";
  if (sess === "CANCELLED" || tx === "CANCELLED") return "cancelled";
  if (sess === "EXPIRED") return "expired";
  return "pending";
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "GET" && req.method !== "POST") return json({ success: false, error: "Method not allowed" }, 405);
  try {

  const SASPAY_SECRET_KEY = Deno.env.get("SASPAY_SECRET_KEY");
  const SASPAY_API_BASE = (Deno.env.get("SASPAY_API_BASE") || "https://sandbox-api.saspay.me/api/v1").replace(/\/$/, "");
  // GARDE-FOU: sandbox uniquement + clé test uniquement (aucun paiement réel)
  if (!SASPAY_API_BASE.includes("sandbox-api.saspay.me")) {
    return json({ success: false, ok: false, error: "Refusé: SASPAY_API_BASE doit être sandbox-api.saspay.me (aucun prod)." }, 500);
  }
  const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
  const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (SASPAY_SECRET_KEY && !SASPAY_SECRET_KEY.startsWith("sk_test_")) {
    return json({ success: false, ok: false, error: "Refusé: SASPAY_SECRET_KEY doit être une clé test sk_test_ (aucun paiement réel)." }, 500);
  }
  if (!SASPAY_SECRET_KEY || !SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    return json({ success: false, error: "Configuration serveur manquante." }, 500);
  }

  const url = new URL(req.url);
  let reference = url.searchParams.get("reference") || "";
  if (!reference && req.method === "POST") {
    try { const b = await req.json(); reference = String(b?.reference || ""); } catch { /* ignore */ }
  }
  if (!reference) return json({ success: false, error: "reference requise." }, 400);

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
  const { data: order, error } = await supabase
    .from("coligo_payment_orders")
    .select("*")
    .eq("reference", reference)
    .maybeSingle();
  if (error || !order) return json({ success: false, error: "Commande introuvable." }, 404);

  // Déjà payé (idempotent)
  if (order.status === "paid") {
    return json({ success: true, data: { reference, status: "paid", paid_at: order.paid_at, transaction_id: order.saspay_transaction_id } });
  }

  const headers = { "Authorization": `Bearer ${SASPAY_SECRET_KEY}`, "Accept": "application/json" };
  let sessionStatus: string | null = order.saspay_status;
  let txId: string | null = order.saspay_transaction_id;
  let txStatus: string | null = null;
  let txRef: string | null = order.saspay_transaction_reference;

  // 1) statut session checkout
  if (order.saspay_checkout_id) {
    const r = await fetch(`${SASPAY_API_BASE}/checkout-sessions/${order.saspay_checkout_id}/status/`, { headers });
    const p = await r.json().catch(() => ({}));
    if (r.ok && p?.success) {
      const d = p.data || {};
      sessionStatus = d.status || sessionStatus;
      txId = d.transaction_id || txId;
      txStatus = d.transaction_status || txStatus;
      txRef = d.transaction_reference || txRef;
    }
  }


  // 2) verification REELLE de la transaction (source gateway) - OBLIGATOIRE avant "paid"
  let reportedFeeXof: number | null = null;
  let verifyPayload: any = null;
  if (txId) {
    const r = await fetch(`${SASPAY_API_BASE}/payments/${txId}/verify/`, { headers });
    const p = await r.json().catch(() => ({}));
    if (r.ok && p?.success) {
      const d = p.data || {};
      verifyPayload = d;
      txStatus = d.status || txStatus;
      txRef = d.reference || txRef;
      reportedFeeXof = extractReportedFeeXof(d);
      // garde-fou montant/devise: le montant verifie doit correspondre au montant facture au client (amount_xof stocke)
      const amountOk = String(d.requested_amount) === Number(order.amount_xof).toFixed(2) || Number(d.requested_amount) === Number(order.amount_xof);
      const currencyOk = String(d.currency || "XOF").toUpperCase() === "XOF";
      if (!amountOk || !currencyOk) {
        await supabase.from("coligo_payment_orders").update({
          saspay_status: txStatus, saspay_transaction_id: txId, saspay_transaction_reference: txRef,
          last_verified_at: new Date().toISOString(),
          metadata: { ...(order.metadata || {}), verify_mismatch: { amount: d.requested_amount, currency: d.currency, expected_amount_xof: order.amount_xof } },
        }).eq("reference", reference);
        return json({ success: false, error: "Montant/devise incoherent. Paiement non valide." }, 409);
      }
    }
  }

  // Recalcul financier serveur (frais Saspay reels si fournis par Saspay, sinon inconnu/fixe config)
  const { data: cfgRow } = await supabase.from("coligo_finance_config").select("*").eq("id", "default").maybeSingle();
  const financeConfig = normalizeConfig(cfgRow || DEFAULT_CONFIG);
  const breakdown = computeBreakdown({
    product_amount_xof: Number(order.product_amount_xof ?? order.amount_xof ?? 0),
    delivery_fee_xof: Number(order.delivery_fee_xof ?? 0),
    reported_fee_xof: reportedFeeXof,
    config: financeConfig,
  });

  const mapped = mapStatus(txStatus, sessionStatus);
  const patch: Record<string, unknown> = {
    saspay_status: txStatus || sessionStatus,
    saspay_transaction_id: txId,
    saspay_transaction_reference: txRef,
    last_verified_at: new Date().toISOString(),
    saspay_fee_total_xof: reportedFeeXof != null ? breakdown.saspay_fee_total_xof : (order.saspay_fee_total_xof ?? breakdown.saspay_fee_total_xof),
    saspay_fee_client_xof: reportedFeeXof != null ? breakdown.saspay_fee_client_xof : (order.saspay_fee_client_xof ?? breakdown.saspay_fee_client_xof),
    saspay_fee_merchant_xof: reportedFeeXof != null ? breakdown.saspay_fee_merchant_xof : (order.saspay_fee_merchant_xof ?? breakdown.saspay_fee_merchant_xof),
    saspay_fee_source: reportedFeeXof != null ? breakdown.saspay_fee_source : (order.saspay_fee_source ?? breakdown.saspay_fee_source),
    fee_split_applied: breakdown.fee_split_applied,
    fee_split_client_percent: breakdown.fee_split_client_percent,
    fee_split_merchant_percent: breakdown.fee_split_merchant_percent,
    coligo_commission_percent: breakdown.coligo_commission_percent,
    coligo_commission_base: breakdown.coligo_commission_base,
    coligo_commission_amount_xof: breakdown.coligo_commission_amount_xof,
    merchant_net_xof: breakdown.merchant_net_xof,
    client_total_xof: Number(order.client_total_xof || order.amount_xof || breakdown.client_total_xof),
    amount_paid_xof: Number(order.amount_paid_xof || order.amount_xof || breakdown.amount_paid_xof),
    metadata: { ...(order.metadata || {}), finance_breakdown: breakdown, saspay_verify: verifyPayload ? { status: txStatus, reference: txRef, reported_fee_xof: reportedFeeXof } : (order.metadata?.saspay_verify || null) },
  };
  // Ne passer a "paid" QUE si la transaction est SUCCESS (verifiee)
  if (mapped === "paid" && String(txStatus || "").toUpperCase() === "SUCCESS") {
    patch.status = "paid";
    patch.paid_at = order.paid_at || new Date().toISOString();
  } else if (mapped === "failed") {
    patch.status = "failed";
    patch.failed_at = order.failed_at || new Date().toISOString();
  } else if (mapped === "cancelled") {
    patch.status = "cancelled";
    patch.cancelled_at = order.cancelled_at || new Date().toISOString();
  } else if (mapped === "expired") {
    patch.status = "expired";
  } else {
    patch.status = order.status === "pending" ? "initiated" : order.status;
  }

  await supabase.from("coligo_payment_orders").update(patch).eq("reference", reference);

  return json({
    success: true,
    data: {
      reference,
      status: patch.status,
      paid: patch.status === "paid",
      transaction_status: txStatus,
      session_status: sessionStatus,
      transaction_id: txId,
      transaction_reference: txRef,
      breakdown: {
        product_amount_xof: Number(order.product_amount_xof ?? 0),
        delivery_fee_xof: Number(order.delivery_fee_xof ?? 0),
        order_gross_xof: Number(order.order_gross_xof ?? (Number(order.product_amount_xof||0)+Number(order.delivery_fee_xof||0))),
        saspay_fee_total_xof: patch.saspay_fee_total_xof,
        saspay_fee_client_xof: patch.saspay_fee_client_xof,
        saspay_fee_merchant_xof: patch.saspay_fee_merchant_xof,
        saspay_fee_source: patch.saspay_fee_source,
        coligo_commission_percent: patch.coligo_commission_percent,
        coligo_commission_base: patch.coligo_commission_base,
        coligo_commission_amount_xof: patch.coligo_commission_amount_xof,
        merchant_net_xof: patch.merchant_net_xof,
        client_total_xof: patch.client_total_xof,
        amount_paid_xof: patch.amount_paid_xof,
        currency: "XOF",
      },
    },
  });
} catch (e) {
  return json({ success:false, error: "Erreur interne verification.", detail: String(e) }, 500);
}
});
