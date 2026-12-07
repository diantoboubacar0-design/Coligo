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
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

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

function mapTxStatus(txStatus?: string | null) {
  const tx = String(txStatus || "").toUpperCase();
  if (tx === "SUCCESS") return "paid";
  if (tx === "FAILED") return "failed";
  if (tx === "CANCELLED") return "cancelled";
  return "pending";
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);

  const SASPAY_WEBHOOK_SECRET = Deno.env.get("SASPAY_WEBHOOK_SECRET");
  const SASPAY_SECRET_KEY = Deno.env.get("SASPAY_SECRET_KEY");
  const SASPAY_API_BASE = (Deno.env.get("SASPAY_API_BASE") || "https://api.saspay.me/api/v1").replace(/\/$/, "");
  const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
  const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!SASPAY_WEBHOOK_SECRET || !SASPAY_SECRET_KEY || !SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    return json({ ok: false, error: "Configuration serveur manquante." }, 500);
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
  const reference = asString(pick(body, "reference", "merchant_reference", "order_reference") ||
    pick(body?.metadata, "reference", "order_reference", "merchant_reference"));
  const statusHint = asString(pick(body, "status", "transaction_status"));
  const eventKey = `${eventType || "event"}:${txId || "na"}:${statusHint || "na"}:${signature.slice(0, 24)}`;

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

  // doublon => déjà traité/reçu
  if (insErr) {
    const msg = String((insErr as any).message || "");
    if (msg.toLowerCase().includes("duplicate") || String((insErr as any).code) === "23505") {
      return json({ ok: true, duplicate: true });
    }
    return json({ ok: false, error: "Erreur stockage événement." }, 500);
  }

  try {
    // 3) Retrouver la commande locale
    let order: any = null;
    if (reference) {
      const r = await supabase.from("coligo_payment_orders").select("*").eq("reference", reference).maybeSingle();
      order = r.data;
    }
    if (!order && txId) {
      const r = await supabase.from("coligo_payment_orders").select("*").eq("saspay_transaction_id", txId).maybeSingle();
      order = r.data;
    }
    if (!order) {
      await supabase.from("coligo_payment_events").update({ processing_status: "ignored", processed_at: new Date().toISOString(), error: "order_not_found" }).eq("event_key", eventKey);
      return json({ ok: true, ignored: true });
    }

    // 4) Vérification serveur OBLIGATOIRE auprès de SasPay avant marquer payé
    let verifiedStatus: string | null = statusHint;
    let verifiedRef: string | null = null;
    let verifiedAmount: string | null = null;
    let verifiedCurrency: string | null = null;
    const verifyId = txId || order.saspay_transaction_id;
    if (verifyId) {
      const vr = await fetch(`${SASPAY_API_BASE}/payments/${verifyId}/verify/`, {
        headers: { "Authorization": `Bearer ${SASPAY_SECRET_KEY}`, "Accept": "application/json" },
      });
      const vp = await vr.json().catch(() => ({}));
      if (vr.ok && vp?.success) {
        const d = vp.data || {};
        verifiedStatus = asString(d.status) || verifiedStatus;
        verifiedRef = asString(d.reference);
        verifiedAmount = asString(d.requested_amount);
        verifiedCurrency = asString(d.currency);
      }
    }

    const amountOk = verifiedAmount == null
      ? true
      : (Number(verifiedAmount) === Number(order.amount_xof));
    const currencyOk = verifiedCurrency == null ? true : verifiedCurrency.toUpperCase() === "XOF";
    const mapped = mapTxStatus(verifiedStatus);

    const patch: Record<string, unknown> = {
      saspay_status: verifiedStatus,
      saspay_transaction_id: verifyId || order.saspay_transaction_id,
      saspay_transaction_reference: verifiedRef || order.saspay_transaction_reference,
      last_verified_at: new Date().toISOString(),
    };

    if (mapped === "paid" && String(verifiedStatus || "").toUpperCase() === "SUCCESS" && amountOk && currencyOk) {
      patch.status = "paid";
      patch.paid_at = order.paid_at || new Date().toISOString();
    } else if (!amountOk || !currencyOk) {
      patch.metadata = { ...(order.metadata || {}), webhook_mismatch: { verifiedAmount, verifiedCurrency } };
      // ne pas marquer payé
    } else if (mapped === "failed") {
      patch.status = "failed";
      patch.failed_at = order.failed_at || new Date().toISOString();
    } else if (mapped === "cancelled") {
      patch.status = "cancelled";
      patch.cancelled_at = order.cancelled_at || new Date().toISOString();
    }

    await supabase.from("coligo_payment_orders").update(patch).eq("id", order.id);
    await supabase.from("coligo_payment_events").update({
      processing_status: "processed",
      processed_at: new Date().toISOString(),
      order_reference: order.reference,
      saspay_transaction_id: verifyId,
    }).eq("event_key", eventKey);

    return json({ ok: true, processed: true, reference: order.reference, status: patch.status || order.status });
  } catch (e) {
    await supabase.from("coligo_payment_events").update({ processing_status: "error", error: String(e), processed_at: new Date().toISOString() }).eq("event_key", eventKey);
    return json({ ok: false, error: "Erreur traitement." }, 500);
  }
});
