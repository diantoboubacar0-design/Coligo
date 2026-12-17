/**
 * ColiGo - verification serveur SasPay (source de verite).
 * Sources officielles:
 * - GET /payments/{payment_id}/verify/  => statut reel cote gateway
 * - GET /checkout-sessions/{id}/status/  => statut session + transaction associee
 * Regle ColiGo: la commande n'est payee qu'apres verification serveur confirmee (SUCCESS + montant/devise/reference cohérents).
 */
const injectedCreateClient = (globalThis as any).__COLIGO_CREATE_CLIENT__;
const _createClient = injectedCreateClient ? null : (await import("https://esm.sh/@supabase/supabase-js@2")).createClient;
const createClient: any = injectedCreateClient ?? _createClient;
const fetchFn: any = (globalThis as any).__COLIGO_FETCH__ ?? fetch;
import { computeBreakdown, normalizeConfig, DEFAULT_CONFIG, extractReportedFeeXof } from "../_shared/finance.ts";
import { verifySaspayPayment, decidePaymentStatus } from "../_shared/saspay.ts";
import { syncVerifiedPaidMarketplaceOrder } from "../_shared/marketplace-payment-sync.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "GET" && req.method !== "POST") return json({ success: false, error: "Method not allowed" }, 405);
  try {

  function validateSaspayApiBase(raw: string, secretKey: string) {
    const value = String(raw || "").trim();
    let url: URL;
    try { url = new URL(value); } catch { return { ok: false as const, value: "" }; }
    if (url.protocol !== "https:" || url.username || url.password) return { ok: false as const, value: "" };
    if (url.hostname !== "sandbox-api.saspay.me" && url.hostname !== "api.saspay.me") return { ok: false as const, value: "" };
    if (url.port && url.port !== "443") return { ok: false as const, value: "" };
    const path = url.pathname.replace(/\/+$/, "");
    if (path !== "/api/v1") return { ok: false as const, value: "" };
    const host = url.hostname.toLowerCase();
    const isSandbox = host === "sandbox-api.saspay.me" && secretKey.startsWith("sk_test_");
    const isLive = host === "api.saspay.me" && secretKey.startsWith("sk_live_");
    if (!isSandbox && !isLive) return { ok: false as const, value: "" };
    return { ok: true as const, value: url.origin + path };
  }

  const SASPAY_SECRET_KEY = Deno.env.get("SASPAY_SECRET_KEY");
  const apiDefault = SASPAY_SECRET_KEY?.startsWith("sk_live_")
    ? "https://api.saspay.me/api/v1"
    : "https://sandbox-api.saspay.me/api/v1";
  const baseCheck = validateSaspayApiBase(Deno.env.get("SASPAY_API_BASE") || apiDefault, SASPAY_SECRET_KEY || "");
  if (!baseCheck.ok) {
    return json({ success: false, ok: false, error: "Configuration SasPay invalide : hôte API et préfixe de clé incompatibles." }, 500);
  }
  const SASPAY_API_BASE = baseCheck.value;
  const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
  const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!SASPAY_SECRET_KEY || (!SASPAY_SECRET_KEY.startsWith("sk_test_") && !SASPAY_SECRET_KEY.startsWith("sk_live_"))) {
    return json({ success: false, ok: false, error: "Clé secrète SasPay invalide." }, 500);
  }
  if (!SASPAY_SECRET_KEY || !SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    return json({ success: false, error: "Configuration serveur manquante." }, 500);
  }

  // Authentification obligatoire (JWT). La clé service_role contourne RLS => contrôle d'autorisation explicite requis.
  const authHeader = req.headers.get("Authorization") || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (!token) return json({ success: false, error: "Authentification requise." }, 401);

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
  const { data: userData, error: userErr } = await supabase.auth.getUser(token);
  const caller = userData?.user;
  if (userErr || !caller) return json({ success: false, error: "Session invalide." }, 401);

  const { data: claimsData, error: claimsError } = await supabase.auth.getClaims(token);
  // getUser() above validates the session; use the verified JWT AAL claim for cross-account admin access.
  const aal = claimsError ? "aal1" : String(claimsData?.claims?.aal || "aal1");
  const { data: adminRole, error: adminRoleErr } = await supabase
    .from("user_roles")
    .select("role,status")
    .eq("user_id", caller.id)
    .eq("role", "admin")
    .eq("status", "approved")
    .maybeSingle();
  if (adminRoleErr) return json({ success: false, error: "Vérification des autorisations impossible." }, 500);
  // Users may verify their own payments at AAL1; cross-account admin access requires AAL2.
  const isAdmin = !!adminRole && aal === "aal2";

  const url = new URL(req.url);
  let reference = url.searchParams.get("reference") || "";
  if (!reference && req.method === "POST") {
    try { const b = await req.json(); reference = String(b?.reference || ""); } catch { /* ignore */ }
  }
  if (!reference) return json({ success: false, error: "reference requise." }, 400);

  const { data: order, error } = await supabase
    .from("coligo_payment_orders")
    .select("*")
    .eq("reference", reference)
    .maybeSingle();
  if (error || !order) return json({ success: false, error: "Commande introuvable." }, 404);

  // Contrôle d'autorisation explicite (service_role bypass RLS).
  let ownerUserId: string | null = null;
  if (order.order_id) {
    const { data: linkedOrder, error: loErr } = await supabase
      .from("orders")
      .select("id,user_id")
      .eq("id", order.order_id)
      .maybeSingle();
    if (loErr) return json({ success: false, error: "Vérification autorisation impossible." }, 500);
    ownerUserId = linkedOrder?.user_id ?? null;
  } else if (order.metadata?.enterprise_request_id) {
    const { data: enterpriseRequest, error: enterpriseRequestErr } = await supabase
      .from("delivery_requests").select("id,client_user_id,request_type")
      .eq("id", order.metadata.enterprise_request_id).maybeSingle();
    if (enterpriseRequestErr) return json({ success: false, error: "Vérification autorisation impossible." }, 500);
    if (enterpriseRequest?.request_type === "enterprise") ownerUserId = enterpriseRequest.client_user_id;
  } else if (order.metadata?.personal_request_id) {
    const { data: personalRequest, error: personalRequestErr } = await supabase
      .from("delivery_requests").select("id,client_user_id,request_type")
      .eq("id", order.metadata.personal_request_id).maybeSingle();
    if (personalRequestErr) return json({ success: false, error: "Vérification autorisation impossible." }, 500);
    if (personalRequest?.request_type === "personal") ownerUserId = personalRequest.client_user_id;
  }
  const isOwner = !!ownerUserId && ownerUserId === caller.id;
  if (!isOwner && !isAdmin) {
    // Ne pas exposer d'information sur un paiement tiers.
    return json({ success: false, error: "Commande introuvable." }, 404);
  }

  // Déjà payé (idempotent) - seulement après contrôle d'accès
  if (order.status === "paid") {
    // Repair a prior partial failure where the payment was saved as paid but the marketplace order sync failed.
    if (order.order_id) await syncVerifiedPaidMarketplaceOrder(supabase, order, "verify-retry");
    return json({ success: true, data: { reference, status: "paid", paid_at: order.paid_at, transaction_id: order.saspay_transaction_id } });
  }

  const headers = { "Authorization": `Bearer ${SASPAY_SECRET_KEY}`, "Accept": "application/json" };
  let sessionStatus: string | null = order.saspay_status;
  let txId: string | null = order.saspay_transaction_id;
  let txRef: string | null = order.saspay_transaction_reference;

  // 1) statut session checkout (indice seulement, jamais preuve de paiement)
  if (order.saspay_checkout_id) {
    const r = await fetchFn(`${SASPAY_API_BASE}/checkout-sessions/${order.saspay_checkout_id}/status/`, { headers });
    const p = await r.json().catch(() => ({}));
    if (r.ok && p?.success) {
      const d = p.data || {};
      sessionStatus = d.status || sessionStatus;
      txId = d.transaction_id || txId;
      txRef = d.transaction_reference || txRef;
    }
  }

  // 2) verification REELLE de la transaction (source gateway) - OBLIGATOIRE avant "paid"
  let verified: any = null;
  let decision: any = { status: "pending", reason: "no_transaction_yet", verified: null };
  if (txId) {
    verified = await verifySaspayPayment({ apiBase: SASPAY_API_BASE, secretKey: SASPAY_SECRET_KEY, transactionId: txId, fetcher: fetchFn });
    decision = decidePaymentStatus({ order, verified, expectedTransactionId: txId });
    txRef = verified.reference || txRef;
  } else {
    // pas de transaction à vérifier: on ne marque jamais payé
    decision = { status: "pending", reason: "no_transaction_yet", verified: null };
  }

  // Recalcul financier serveur (frais Saspay reels si fournis par Saspay, sinon inconnu/fixe config)
  const reportedFeeXof = extractReportedFeeXof(verified?.raw);
  const { data: cfgRow, error: cfgErr } = await supabase.from("coligo_finance_config").select("*").eq("id", "default").maybeSingle();
  if (cfgErr) throw new Error("finance_config_lookup_failed");
  const financeConfig = normalizeConfig(cfgRow || DEFAULT_CONFIG);
    // The checkout-time financial snapshot is immutable: admin config changes must not
    // change the commission or fee split after the customer has started paying.
    financeConfig.coligo_commission_percent = Number(order.coligo_commission_percent ?? financeConfig.coligo_commission_percent);
    financeConfig.saspay_fee_split_enabled = Boolean(order.fee_split_applied ?? financeConfig.saspay_fee_split_enabled);
    financeConfig.saspay_fee_client_percent = Number(order.fee_split_client_percent ?? financeConfig.saspay_fee_client_percent);
    financeConfig.saspay_fee_merchant_percent = Number(order.fee_split_merchant_percent ?? financeConfig.saspay_fee_merchant_percent);
    if (order.saspay_fee_source === "coligo_estimate") financeConfig.saspay_fee_mode = "estimated_percentage";
    financeConfig.saspay_fee_estimated_rate_percent = Number(order.saspay_fee_estimated_rate_percent ?? financeConfig.saspay_fee_estimated_rate_percent);
  const breakdown = computeBreakdown({
    product_amount_xof: Number(order.product_amount_xof ?? order.amount_xof ?? 0),
    delivery_fee_xof: Number(order.delivery_fee_xof ?? 0),
    reported_fee_xof: reportedFeeXof,
    config: financeConfig,
  });
  // Keep the amount already collected from the customer unchanged. If SasPay reports
  // a different real fee, reconcile the remaining difference against the merchant share.
  if (reportedFeeXof != null && order.saspay_fee_source === "coligo_estimate") {
    const actualFee = breakdown.saspay_fee_total_xof;
    breakdown.saspay_fee_client_xof = Math.min(actualFee, Number(order.saspay_fee_client_xof || 0));
    breakdown.saspay_fee_merchant_xof = Math.max(0, actualFee - breakdown.saspay_fee_client_xof);
    breakdown.merchant_net_xof = Math.max(0, Number(order.product_amount_xof || 0) - breakdown.saspay_fee_merchant_xof);
  }

  const patch: Record<string, unknown> = {
    saspay_status: verified?.status || sessionStatus,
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
    saspay_fee_estimated_rate_percent: breakdown.saspay_fee_estimated_rate_percent,
    coligo_commission_percent: breakdown.coligo_commission_percent,
    coligo_commission_base: breakdown.coligo_commission_base,
    coligo_commission_amount_xof: breakdown.coligo_commission_amount_xof,
    merchant_net_xof: breakdown.merchant_net_xof,
    client_total_xof: Number(order.client_total_xof || order.amount_xof || breakdown.client_total_xof),
    amount_paid_xof: Number(order.amount_paid_xof || order.amount_xof || breakdown.amount_paid_xof),
    metadata: { ...(order.metadata || {}), finance_breakdown: breakdown, saspay_verify: verified ? { status: verified.status, reference: verified.reference, transaction_id: verified.transaction_id, amount: verified.requested_amount_xof, currency: verified.currency, decision: decision.reason, reported_fee_xof: reportedFeeXof } : (order.metadata?.saspay_verify || null) },
  };

  if (decision.status === "paid") {
    patch.status = "paid";
    patch.paid_at = order.paid_at || new Date().toISOString();
  } else if (decision.status === "failed") {
    patch.status = "failed";
    patch.failed_at = order.failed_at || new Date().toISOString();
  } else if (decision.status === "cancelled") {
    patch.status = "cancelled";
    patch.cancelled_at = order.cancelled_at || new Date().toISOString();
  } else if (decision.status === "mismatch") {
    patch.metadata = { ...(patch.metadata as any), verify_mismatch: { reason: decision.reason, amount: verified?.requested_amount_xof, currency: verified?.currency, expected_amount_xof: order.amount_xof } };
    patch.status = order.status === "paid" ? "paid" : (order.status === "pending" ? "initiated" : order.status);
  } else {
    // unverified/pending: jamais payé. garder statut cohérent.
    if (String(sessionStatus || "").toUpperCase() === "EXPIRED") patch.status = "expired";
    else patch.status = order.status === "pending" ? "initiated" : order.status;
  }

  const { data: paymentUpdated, error: paymentUpdateErr } = await supabase.from("coligo_payment_orders").update(patch).eq("reference", reference).select("id").maybeSingle();
  if (paymentUpdateErr || !paymentUpdated) throw new Error("payment_order_update_failed");

  // Sync marketplace order status only after server verification. Paid sync is retry-safe.
  if (decision.status === "paid") {
    if (order.order_id) await syncVerifiedPaidMarketplaceOrder(supabase, { ...order, reference, paid_at: patch.paid_at }, "verify");
  } else if (order.order_id) {
    const { data: linkedOrders, error: linkedOrdersErr } = await supabase.from("orders").select("id,status").or(order.order_id ? `id.eq.${order.order_id},payment_reference.eq.${reference}` : `payment_reference.eq.${reference}`).limit(2);
    if (linkedOrdersErr) throw new Error("marketplace_order_lookup_failed");
    for (const mo of (linkedOrders || [])) {
      if ((decision.status === "failed" || decision.status === "cancelled") && mo.status === "pending_payment") {
        const { data: failedOrder, error: failedOrderErr } = await supabase.from("orders").update({ status: "payment_failed", updated_at: new Date().toISOString() }).eq("id", mo.id).select("id").maybeSingle();
        if (failedOrderErr || !failedOrder) throw new Error("marketplace_order_failed_update_failed");
        const { error: historyErr } = await supabase.from("order_status_history").insert({ order_id: mo.id, from_status: mo.status, to_status: "payment_failed", actor_user_id: null, reason: "Paiement non confirmé/échoué (SasPay verify)" });
        if (historyErr) throw new Error("order_history_insert_failed");
      }
    }
  }

  return json({
    success: true,
    data: {
      reference,
      status: patch.status,
      paid: patch.status === "paid",
      transaction_status: verified?.status || null,
      session_status: sessionStatus,
      transaction_id: txId,
      transaction_reference: txRef,
      decision: decision.reason,
      breakdown: {
        product_amount_xof: Number(order.product_amount_xof ?? 0),
        delivery_fee_xof: Number(order.delivery_fee_xof ?? 0),
        order_gross_xof: Number(order.order_gross_xof ?? (Number(order.product_amount_xof||0)+Number(order.delivery_fee_xof||0))),
        saspay_fee_total_xof: patch.saspay_fee_total_xof,
        saspay_fee_client_xof: patch.saspay_fee_client_xof,
        saspay_fee_merchant_xof: patch.saspay_fee_merchant_xof,
        saspay_fee_source: patch.saspay_fee_source,
        saspay_fee_estimated_rate_percent: breakdown.saspay_fee_estimated_rate_percent,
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
