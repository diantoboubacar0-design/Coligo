/**
 * ColiGo - verification serveur SasPay (source de verite).
 * Sources officielles:
 * - GET /payments/{payment_id}/verify/  => statut reel cote gateway
 * - GET /checkout-sessions/{id}/status/  => statut session + transaction associee
 * Regle ColiGo: la commande n'est payee qu'apres verification serveur (ici) ou webhook authentique.
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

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

  const SASPAY_SECRET_KEY = Deno.env.get("SASPAY_SECRET_KEY");
  const SASPAY_API_BASE = (Deno.env.get("SASPAY_API_BASE") || "https://api.saspay.me/api/v1").replace(/\/$/, "");
  const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
  const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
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
  if (txId) {
    const r = await fetch(`${SASPAY_API_BASE}/payments/${txId}/verify/`, { headers });
    const p = await r.json().catch(() => ({}));
    if (r.ok && p?.success) {
      const d = p.data || {};
      txStatus = d.status || txStatus;
      txRef = d.reference || txRef;
      // garde-fou montant/devise
      const amountOk = String(d.requested_amount) === Number(order.amount_xof).toFixed(2) || Number(d.requested_amount) === Number(order.amount_xof);
      const currencyOk = String(d.currency || "XOF").toUpperCase() === "XOF";
      if (!amountOk || !currencyOk) {
        await supabase.from("coligo_payment_orders").update({
          saspay_status: txStatus, saspay_transaction_id: txId, saspay_transaction_reference: txRef,
          last_verified_at: new Date().toISOString(),
          metadata: { ...(order.metadata || {}), verify_mismatch: { amount: d.requested_amount, currency: d.currency } },
        }).eq("reference", reference);
        return json({ success: false, error: "Montant/devise incohérent. Paiement non validé." }, 409);
      }
    }
  }

  const mapped = mapStatus(txStatus, sessionStatus);
  const patch: Record<string, unknown> = {
    saspay_status: txStatus || sessionStatus,
    saspay_transaction_id: txId,
    saspay_transaction_reference: txRef,
    last_verified_at: new Date().toISOString(),
  };
  // Ne passer à "paid" QUE si la transaction est SUCCESS (vérifiée)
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
    },
  });
});
