/**
 * ColiGo - webhook SasPay securise (Edge Function).
 * Doc officielle: https://docs.saspay.me/api-reference/webhooks
 * Verification signature:
 *   signed = `${timestamp}.` + raw_body
 *   expected = HMAC_SHA256_HEX(signing_secret, signed) (hex lowercase)
 * Headers: X-Webhook-Signature, X-Webhook-Timestamp, X-Webhook-Event
 * Regle: comparer en temps constant + tolerance anti-rejeu.
 * IMPORTANT: on ne marque "payé" qu'apres verification serveur du statut transaction (GET /payments/{id}/verify/).
 */
const injectedCreateClient = (globalThis as any).__COLIGO_CREATE_CLIENT__;
const _createClient = injectedCreateClient ? null : (await import("https://esm.sh/@supabase/supabase-js@2")).createClient;
const createClient: any = injectedCreateClient ?? _createClient;
const fetchFn: any = (globalThis as any).__COLIGO_FETCH__ ?? fetch;
import { computeBreakdown, normalizeConfig, DEFAULT_CONFIG, extractReportedFeeXof } from "../_shared/finance.ts";
import { verifySaspayPayment, decidePaymentStatus } from "../_shared/saspay.ts";
import { syncVerifiedPaidMarketplaceOrder } from "../_shared/marketplace-payment-sync.ts";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type,x-webhook-signature,x-webhook-timestamp,x-webhook-event" };
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

function hex(bytes: ArrayBuffer) {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function hmacSha256Hex(secret: string, message: Uint8Array) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, message);
  return hex(sig);
}

async function sha256Hex(bytes: Uint8Array) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return hex(digest);
}

function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
}

function asString(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function pick(obj: any, ...keys: string[]) {
  for (const k of keys) {
    const v = obj?.[k];
    if (v !== undefined && v !== null && String(v) !== "") return v;
  }
  return null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);

  const SASPAY_WEBHOOK_SECRET = Deno.env.get("SASPAY_WEBHOOK_SECRET");
  const SASPAY_SECRET_KEY = Deno.env.get("SASPAY_SECRET_KEY");
  function validateSaspayApiBase(raw: string, secretKey: string) {
    const value = String(raw || "").trim();
    let url: URL;
    try { url = new URL(value); } catch { return { ok: false as const, value: "" }; }
    if (url.protocol !== "https:" || url.username || url.password) return { ok: false as const, value: "" };
    if (url.port && url.port !== "443") return { ok: false as const, value: "" };
    const path = url.pathname.replace(/\/+$/, "");
    if (path !== "/api/v1") return { ok: false as const, value: "" };
    if (!new Set(["sandbox-api.saspay.me", "api.saspay.me"]).has(url.hostname)) return { ok: false as const, value: "" };
    const host = url.hostname.toLowerCase();
    const isSandbox = host === "sandbox-api.saspay.me" && secretKey.startsWith("sk_test_");
    const isLive = host === "api.saspay.me" && secretKey.startsWith("sk_live_");
    if (!isSandbox && !isLive) return { ok: false as const, value: "" };
    return { ok: true as const, value: url.origin + path };
  }
  const apiDefault = SASPAY_SECRET_KEY?.startsWith("sk_live_") ? "https://api.saspay.me/api/v1" : "https://sandbox-api.saspay.me/api/v1";
  const baseCheck = validateSaspayApiBase(Deno.env.get("SASPAY_API_BASE") || apiDefault, SASPAY_SECRET_KEY || "");
  if (!baseCheck.ok) {
    return json({ ok: false, error: "Configuration SasPay invalide : hôte API et préfixe de clé incompatibles." }, 500);
  }
  const SASPAY_API_BASE = baseCheck.value;
  const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
  const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!SASPAY_WEBHOOK_SECRET || !SASPAY_SECRET_KEY || !SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    return json({ ok: false, error: "Configuration serveur manquante." }, 500);
  }
  if (!SASPAY_SECRET_KEY.startsWith("sk_test_") && !SASPAY_SECRET_KEY.startsWith("sk_live_")) {
    return json({ ok: false, error: "Clé secrète SasPay invalide." }, 500);
  }

  const raw = new Uint8Array(await req.arrayBuffer());
  const signature = (req.headers.get("X-Webhook-Signature") || "").toLowerCase();
  const timestamp = req.headers.get("X-Webhook-Timestamp") || "";
  const eventType = req.headers.get("X-Webhook-Event") || "";

  // 1) Signature obligatoire
  if (!signature || !timestamp) return json({ ok: false, error: "Signature manquante." }, 401);
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(Math.floor(Date.now() / 1000) - ts) > 300) {
    return json({ ok: false, error: "Horodatage webhook invalide." }, 401);
  }
  const signed = new Uint8Array([...new TextEncoder().encode(`${timestamp}.`), ...raw]);
  const expected = await hmacSha256Hex(SASPAY_WEBHOOK_SECRET, signed);
  if (!safeEqual(expected, signature)) return json({ ok: false, error: "Signature invalide." }, 401);

  let payload: any = {};
  try { payload = JSON.parse(new TextDecoder().decode(raw)); } catch { return json({ ok: false, error: "JSON invalide." }, 400); }

  // 2) Idempotence: clé d'événement stable
  const body = payload?.data ?? payload;
  const txId = asString(pick(body, "transaction_id", "id", "payment_id", "transaction"));
  // SasPay's data.reference is its own transaction reference. ColiGo's checkout
  // reference is carried in metadata.reference and must take precedence.
  const reference = asString(pick(body?.metadata, "reference", "order_reference", "merchant_reference") ||
    pick(body, "merchant_reference", "order_reference", "reference"));
  const statusHint = asString(pick(body, "status", "transaction_status"));
  // Idempotence: cle STABLE basee sur l'identite logique de l'evenement (type + transaction/reference + statut).
  // NE PAS inclure la signature ni l'horodatage: ils changent a chaque re-livraison du meme evenement.
  // HMAC + fenetre anti-rejeu sont deja verifies AVANT cette etape; la fusion ne les affaiblit pas.
  const stableId = txId || reference || "";
  const fallbackHash = stableId ? "" : (await sha256Hex(raw)).slice(0, 32);
  const eventKey = `${eventType || "event"}:${stableId || "na"}:${statusHint || "na"}${fallbackHash ? ":" + fallbackHash : ""}`;

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

  const { error: insErr } = await supabase.from("coligo_payment_events").insert({
    provider: "saspay",
    event_key: eventKey,
    event_type: eventType || null,
    saspay_transaction_id: txId,
    order_reference: reference,
    signature,
    payload,
    processing_status: "received",
  });

  // doublon => déjà traité/reçu (ou reclaim si erreur précédente)
  if (insErr) {
    const msg = String((insErr as any).message || "");
    if (msg.toLowerCase().includes("duplicate") || String((insErr as any).code) === "23505") {
      const { data: existingEvent } = await supabase.from("coligo_payment_events").select("processing_status").eq("event_key", eventKey).maybeSingle();
      const st = String((existingEvent as any)?.processing_status || "");
      if (st === "processed" || st === "ignored") return json({ ok: true, duplicate: true });
      // reclaim uniquement les événements en erreur (retry contrôlé)
      const { data: reclaimed } = await supabase.from("coligo_payment_events")
        .update({ processing_status: "received", error: null, processed_at: null })
        .eq("event_key", eventKey).eq("processing_status", "error").select("event_key").maybeSingle();
      if (!reclaimed) return json({ ok: true, duplicate: true, in_progress: true });
    } else {
      return json({ ok: false, error: "Erreur stockage événement." }, 500);
    }
  }

  try {
    // 3) Retrouver la commande locale
    let order: any = null;
    if (reference) {
      const r = await supabase.from("coligo_payment_orders").select("*").eq("reference", reference).maybeSingle();
      if (r.error) throw new Error("payment_order_lookup_failed");
      order = r.data;
    }
    if (!order && txId) {
      const r = await supabase.from("coligo_payment_orders").select("*").eq("saspay_transaction_id", txId).maybeSingle();
      if (r.error) throw new Error("payment_order_lookup_failed");
      order = r.data;
    }
    if (!order) {
      const { error: ignoredErr } = await supabase.from("coligo_payment_events").update({ processing_status: "ignored", processed_at: new Date().toISOString(), error: "order_not_found" }).eq("event_key", eventKey);
      if (ignoredErr) throw new Error("event_ignore_update_failed");
      return json({ ok: true, ignored: true });
    }

    // Un paiement déjà confirmé est immuable : ne pas recalculer son instantané financier
    // avec une configuration éventuellement modifiée depuis le règlement initial.
    if (order.status === "paid") {
      // Preserve the original financial snapshot, but repair marketplace sync before closing this event.
      if (order.order_id) await syncVerifiedPaidMarketplaceOrder(supabase, order, "webhook-retry");
      const { error: paidEventErr } = await supabase.from("coligo_payment_events").update({
        processing_status: "processed",
        processed_at: new Date().toISOString(),
        order_reference: order.reference,
        saspay_transaction_id: txId || order.saspay_transaction_id,
        error: null,
      }).eq("event_key", eventKey);
      if (paidEventErr) throw new Error("event_processed_update_failed");
      return json({ ok: true, duplicate: true, reference: order.reference, status: "paid", decision: "already_paid_snapshot_preserved" });
    }

    // 4) Vérification serveur OBLIGATOIRE auprès de SasPay avant marquer payé
    const verifyId = txId || asString(order.saspay_transaction_id);
    if (!verifyId) {
      const { error: ignoredErr } = await supabase.from("coligo_payment_events").update({ processing_status: "ignored", processed_at: new Date().toISOString(), error: "missing_transaction_id" }).eq("event_key", eventKey);
      if (ignoredErr) throw new Error("event_ignore_update_failed");
      return json({ ok: true, ignored: true, reason: "missing_transaction_id" });
    }

    const verified = await verifySaspayPayment({ apiBase: SASPAY_API_BASE, secretKey: SASPAY_SECRET_KEY, transactionId: verifyId, fetcher: fetchFn });
    const decision = decidePaymentStatus({ order, verified, expectedTransactionId: verifyId });

    // Recalcul financier serveur (frais Saspay réels si fournis, sinon inconnu/fixe config)
    const reportedFeeXof = extractReportedFeeXof(verified.raw);
    const { data: cfgRow, error: cfgErr } = await supabase.from("coligo_finance_config").select("*").eq("id", "default").maybeSingle();
    if (cfgErr) throw new Error("finance_config_lookup_failed");
    const financeConfig = normalizeConfig(cfgRow || DEFAULT_CONFIG);
    // Freeze commission and fee split at checkout; later admin edits apply only to new payments.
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
    // If SasPay reports a different real fee after checkout, never change what the
    // customer already paid. Keep the collected customer share and reconcile the
    // remaining actual fee against the merchant share before wallet settlement.
    if (reportedFeeXof != null && order.saspay_fee_source === "coligo_estimate") {
      const actualFee = breakdown.saspay_fee_total_xof;
      breakdown.saspay_fee_client_xof = Math.min(actualFee, Number(order.saspay_fee_client_xof || 0));
      breakdown.saspay_fee_merchant_xof = Math.max(0, actualFee - breakdown.saspay_fee_client_xof);
      breakdown.merchant_net_xof = Math.max(0, Number(order.product_amount_xof || 0) - breakdown.saspay_fee_merchant_xof);
      breakdown.saspay_fee_source = "saspay_reported_reconciled";
    }

    const patch: Record<string, unknown> = {
      saspay_status: verified.status || statusHint,
      saspay_transaction_id: verifyId,
      saspay_transaction_reference: asString(verified.reference) || order.saspay_transaction_reference,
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
      metadata: {
        ...(order.metadata || {}),
        finance_breakdown: breakdown,
        saspay_verify: { status: verified.status, reference: verified.reference, transaction_id: verified.transaction_id, amount: verified.requested_amount_xof, currency: verified.currency, decision: decision.reason, reported_fee_xof: reportedFeeXof },
      },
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
      patch.metadata = { ...(patch.metadata as any), verify_mismatch: { reason: decision.reason, amount: verified.requested_amount_xof, currency: verified.currency, expected_amount_xof: order.amount_xof, expected_currency: order.currency } };
      // ne pas marquer payé / ne pas appliquer un statut non vérifié
    } else {
      // unverified/pending: ne jamais marquer payé
      patch.status = order.status === "paid" ? "paid" : (order.status === "pending" ? "initiated" : order.status);
    }

    const { data: paymentUpdated, error: paymentUpdateErr } = await supabase.from("coligo_payment_orders").update(patch).eq("id", order.id).select("id").maybeSingle();
    if (paymentUpdateErr || !paymentUpdated) throw new Error("payment_order_update_failed");

    // Sync marketplace order status only after server verification. Paid sync is retry-safe.
    if (decision.status === "paid") {
      if (order.order_id) await syncVerifiedPaidMarketplaceOrder(supabase, { ...order, reference: order.reference, paid_at: patch.paid_at }, "webhook");
    } else if (order.order_id) {
      const { data: linkedOrders, error: linkedOrdersErr } = await supabase.from("orders").select("id,status").or(order.order_id ? `id.eq.${order.order_id},payment_reference.eq.${order.reference}` : `payment_reference.eq.${order.reference}`).limit(2);
      if (linkedOrdersErr) throw new Error("marketplace_order_lookup_failed");
      for (const mo of (linkedOrders || [])) {
        if ((decision.status === "failed" || decision.status === "cancelled") && mo.status === "pending_payment") {
          const { data: failedOrder, error: failedOrderErr } = await supabase.from("orders").update({ status: "payment_failed", updated_at: new Date().toISOString() }).eq("id", mo.id).select("id").maybeSingle();
          if (failedOrderErr || !failedOrder) throw new Error("marketplace_order_failed_update_failed");
          const { error: historyErr } = await supabase.from("order_status_history").insert({ order_id: mo.id, from_status: mo.status, to_status: "payment_failed", actor_user_id: null, reason: "Paiement non confirmé/échoué (webhook SasPay)" });
          if (historyErr) throw new Error("order_history_insert_failed");
        }
      }
    }
    const isRetryableVerificationFailure = decision.status === "unverified";
    const { error: processedErr } = await supabase.from("coligo_payment_events").update({
      processing_status: isRetryableVerificationFailure ? "error" : "processed",
      processed_at: isRetryableVerificationFailure ? null : new Date().toISOString(),
      order_reference: order.reference,
      saspay_transaction_id: verifyId,
      error: decision.status === "mismatch" || isRetryableVerificationFailure ? decision.reason : null,
    }).eq("event_key", eventKey);
    if (processedErr) throw new Error("event_processed_update_failed");

    if (isRetryableVerificationFailure) {
      // Laisser le provider réessayer et permettre au prochain webhook de réclamer cet événement en erreur.
      return json({ ok: false, retry: true, error: "payment_verification_inconclusive", reference: order.reference }, 503);
    }
    return json({ ok: true, processed: true, reference: order.reference, status: patch.status || order.status, decision: decision.reason });
  } catch (e) {
    await supabase.from("coligo_payment_events").update({ processing_status: "error", error: String(e), processed_at: new Date().toISOString() }).eq("event_key", eventKey);
    return json({ ok: false, error: "Erreur traitement." }, 500);
  }
});
