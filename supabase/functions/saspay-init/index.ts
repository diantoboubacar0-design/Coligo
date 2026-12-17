/**
 * ColiGo - endpoint Supabase Edge Function (Deno) : initialisation paiement Saspay.
 * Source officielle (SasPay docs):
 * - POST /checkout-sessions/  https://docs.saspay.me (OpenAPI: /checkout-sessions/)
 * - Auth: Authorization: Bearer sk_... (secret, serveur uniquement)
 * - Idempotency-Key recommand�
 *
 * Secrets requis (Supabase Edge secrets, JAMAIS dans le front):
 *   SASPAY_SECRET_KEY=sk_...
 *   SASPAY_API_BASE=https://api.saspay.me/api/v1
 *   SUPABASE_URL=...
 *   SUPABASE_SERVICE_ROLE_KEY=...
 *   PUBLIC_SITE_URL=https://<site-coligo>
 */
const injectedCreateClient = (globalThis as any).__COLIGO_CREATE_CLIENT__;
const _createClient = injectedCreateClient ? null : (await import("https://esm.sh/@supabase/supabase-js@2")).createClient;
const createClient: any = injectedCreateClient ?? _createClient;
const fetchFn: any = (globalThis as any).__COLIGO_FETCH__ ?? fetch;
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

function validateSaspayApiBase(raw: string, secretKey: string) {
  const value = String(raw || "").trim();
  let url: URL;
  try { url = new URL(value); } catch { return { ok: false as const, value: "" }; }
  if (url.protocol !== "https:" || url.username || url.password) return { ok: false as const, value: "" };
  if (url.port && url.port !== "443") return { ok: false as const, value: "" };
  const path = url.pathname.replace(/\/+$/, "");
  if (path !== "/api/v1") return { ok: false as const, value: "" };
  const host = url.hostname.toLowerCase();
  if (url.hostname !== "sandbox-api.saspay.me" && url.hostname !== "api.saspay.me") return { ok: false as const, value: "" };
  const isSandbox = host === "sandbox-api.saspay.me" && secretKey.startsWith("sk_test_");
  const isLive = host === "api.saspay.me" && secretKey.startsWith("sk_live_");
  if (!isSandbox && !isLive) return { ok: false as const, value: "" };
  return { ok: true as const, value: url.origin + path };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ success: false, error: "Method not allowed" }, 405);

  const SASPAY_SECRET_KEY = Deno.env.get("SASPAY_SECRET_KEY") || "";
  const baseCheck = validateSaspayApiBase(Deno.env.get("SASPAY_API_BASE") || "https://sandbox-api.saspay.me/api/v1", SASPAY_SECRET_KEY);
  if (!baseCheck.ok) {
    return json({ success: false, ok: false, error: "Refus�: SASPAY_API_BASE sandbox invalide (HTTPS + sandbox-api.saspay.me/api/v1 requis, aucun prod)." }, 500);
  }
  const SASPAY_API_BASE = baseCheck.value;
  const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
  const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const PUBLIC_SITE_URL = (Deno.env.get("PUBLIC_SITE_URL") || "").replace(/\/$/, "");

  if (!SASPAY_SECRET_KEY.startsWith("sk_test_") && !SASPAY_SECRET_KEY.startsWith("sk_live_")) {
    return json({ success: false, ok: false, error: "Clé secrète SasPay invalide." }, 500);
  }
  if (!SASPAY_SECRET_KEY || !SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !PUBLIC_SITE_URL) {
    return json({ success: false, error: "Configuration serveur manquante." }, 500);
  }

  // Authentification obligatoire (JWT). Ne jamais faire confiance � un order_id client sans contr�le propri�taire.
  const authHeader = req.headers.get("Authorization") || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (!token) return json({ success: false, error: "Authentification requise." }, 401);

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
  const { data: userData, error: userErr } = await supabase.auth.getUser(token);
  const caller = userData?.user;
  if (userErr || !caller) return json({ success: false, error: "Session invalide." }, 401);

  const { data: callerProfile, error: callerProfileErr } = await supabase
    .from("profiles")
    .select("suspended_at")
    .eq("id", caller.id)
    .maybeSingle();
  if (callerProfileErr) return json({ success: false, error: "Vérification du compte impossible." }, 500);
  if (!callerProfile || callerProfile.suspended_at) return json({ success: false, error: "Ce compte est suspendu ou indisponible." }, 403);

  const { data: claimsData, error: claimsError } = await supabase.auth.getClaims(token);
  // getUser() above validates the session; use the verified JWT AAL claim for admin-only paths.
  const aal = claimsError ? "aal1" : String(claimsData?.claims?.aal || "aal1");
  const { data: adminRole, error: adminRoleErr } = await supabase
    .from("user_roles")
    .select("role,status")
    .eq("user_id", caller.id)
    .eq("role", "admin")
    .eq("status", "approved")
    .maybeSingle();
  if (adminRoleErr) return json({ success: false, error: "Vérification des autorisations impossible." }, 500);
  // AAL1 users may pay their own orders; only AAL2 admins may use admin-only/manual payment paths.
  const isAdmin = !!adminRole && aal === "aal2";

  let body: any;
  try { body = await req.json(); } catch { return json({ success: false, error: "JSON invalide." }, 400); }

  let product_amount_xof = Math.max(0, Math.round(Number(body?.product_amount_xof ?? body?.amount_xof ?? body?.amount ?? 0)));
  let delivery_fee_xof = Math.max(0, Math.round(Number(body?.delivery_fee_xof ?? 0)));
  let customer_name = String(body?.customer_name || body?.customer?.name || "").trim();
  const referenceInput = String(body?.reference || "").trim();
  const reference = referenceInput || ref();
  const order_id_in = String(body?.order_id || "").trim() || null;
  const enterpriseRequestIdIn = String(body?.enterprise_request_id || "").trim() || null;
  const personalRequestIdIn = String(body?.personal_request_id || "").trim() || null;
  if ([order_id_in, enterpriseRequestIdIn, personalRequestIdIn].filter(Boolean).length > 1) return json({ success: false, error: "Type de commande invalide." }, 400);

  const description = String(body?.description || "Paiement ColiGo").trim().slice(0, 140);

  // S�curit�: tout paiement li� � une commande doit �tre autoris� c�t� serveur.
  let linkedOrder: any = null;
  if (order_id_in) {
    const { data: ord, error: ordErr } = await supabase
      .from("orders")
      .select("id,reference,user_id,establishment_id,status,product_total_xof,delivery_fee_xof,payment_reference,establishments(name,kind)")
      .eq("id", order_id_in)
      .maybeSingle();
    if (ordErr) return json({ success: false, error: "Lecture commande impossible." }, 500);
    if (!ord) return json({ success: false, error: "Commande introuvable." }, 404);
    if (ord.user_id !== caller.id && !isAdmin) return json({ success: false, error: "Accès refusé." }, 403);
    if (!['pending_payment','payment_failed'].includes(String(ord.status))) return json({ success: false, error: "Commande non payable." }, 409);
    if (referenceInput && ord.payment_reference && ord.payment_reference !== referenceInput) return json({ success: false, error: "R�f�rence paiement incoh�rente pour cette commande." }, 409);
    linkedOrder = ord;
  } else if (!enterpriseRequestIdIn && !personalRequestIdIn) {
    const { data: ordByRef, error: refErr } = await supabase
      .from("orders")
      .select("id,reference,user_id,establishment_id,status,product_total_xof,delivery_fee_xof,payment_reference,establishments(name,kind)")
      .eq("payment_reference", reference)
      .maybeSingle();
    if (refErr) return json({ success: false, error: "Lecture commande impossible." }, 500);
    if (ordByRef) {
      if (ordByRef.user_id !== caller.id && !isAdmin) return json({ success: false, error: "Accès refusé." }, 403);
      if (!['pending_payment','payment_failed'].includes(String(ordByRef.status))) return json({ success: false, error: "Commande non payable." }, 409);
      linkedOrder = ordByRef;
    } else {
      // Paiement hors commande marketplace: r�serv� aux admins (pas d'owner commande � v�rifier).
      if (!isAdmin) return json({ success: false, error: "Commande requise pour initialiser un paiement." }, 400);
      linkedOrder = null;
    }
  } else {
    linkedOrder = null;
  }

  let effectiveReference = reference;
  let linkedEnterpriseRequest: any = null;
  let enterpriseRequestId: string | null = null;
  let linkedPersonalRequest: any = null;
  let personalRequestId: string | null = null;
  if (personalRequestIdIn) {
    const { data: req, error: reqErr } = await supabase.from("delivery_requests")
      .select("id,client_user_id,request_type,status,fee_locked,accepted_fee_xof,assigned_driver_user_id,payment_reference")
      .eq("id", personalRequestIdIn).maybeSingle();
    if (reqErr) return json({ success: false, error: "Lecture de l’envoi personnel impossible." }, 500);
    if (!req || req.request_type !== "personal" || req.client_user_id !== caller.id) return json({ success: false, error: "Envoi personnel introuvable." }, 404);
    if (req.status !== "locked" || req.fee_locked !== true || !req.assigned_driver_user_id || Number(req.accepted_fee_xof || 0) <= 0) return json({ success: false, error: "Le livreur doit avoir accepté le prix avant le paiement." }, 409);
    const { data: mission, error: missionErr } = await supabase.from("delivery_missions").select("id").eq("request_id", req.id).maybeSingle();
    if (missionErr) return json({ success: false, error: "Vérification de la livraison impossible." }, 500);
    if (!mission) return json({ success: false, error: "La mission de livraison n’est pas encore créée." }, 409);
    let paymentReference = req.payment_reference || reference;
    if (!req.payment_reference) {
      const { data: claimed, error: claimErr } = await supabase.from("delivery_requests")
        .update({ payment_reference: paymentReference }).eq("id", req.id).is("payment_reference", null)
        .select("payment_reference").maybeSingle();
      if (claimErr) return json({ success: false, error: "Réservation de la référence de paiement impossible." }, 500);
      if (!claimed) {
        const { data: refreshed, error: refreshErr } = await supabase.from("delivery_requests").select("payment_reference").eq("id", req.id).maybeSingle();
        if (refreshErr || !refreshed?.payment_reference) return json({ success: false, error: "Référence de paiement indisponible." }, 500);
        paymentReference = refreshed.payment_reference;
      } else paymentReference = claimed.payment_reference;
    }
    linkedPersonalRequest = req;
    personalRequestId = req.id;
    product_amount_xof = 0;
    delivery_fee_xof = Math.round(Number(req.accepted_fee_xof));
    body.order_id = null;
    body.order_type = "personal_delivery";
    body.merchant_space = "none";
    effectiveReference = paymentReference;
  } else if (enterpriseRequestIdIn) {
    const { data: req, error: reqErr } = await supabase.from("delivery_requests")
      .select("id,client_user_id,request_type,status,fee_locked,accepted_fee_xof,assigned_driver_user_id,payment_reference,photo_requested")
      .eq("id", enterpriseRequestIdIn).maybeSingle();
    if (reqErr) return json({ success: false, error: "Lecture de l’expédition impossible." }, 500);
    if (!req || req.request_type !== "enterprise" || req.client_user_id !== caller.id) return json({ success: false, error: "Expédition introuvable." }, 404);
    if (req.status !== "locked" || req.fee_locked !== true || !req.assigned_driver_user_id || Number(req.accepted_fee_xof || 0) <= 0) return json({ success: false, error: "Accord livreur non verrouillé ou montant invalide." }, 409);
    const [{ data: companyRole, error: companyRoleErr }, { data: driverRole, error: driverRoleErr }, { data: driverProfile, error: driverProfileErr }, { data: companyProfile, error: companyProfileErr }] = await Promise.all([
      supabase.from("user_roles").select("user_id").eq("user_id", caller.id).eq("role", "entreprise").eq("status", "approved").maybeSingle(),
      supabase.from("user_roles").select("user_id").eq("user_id", req.assigned_driver_user_id).eq("role", "livreur").eq("status", "approved").maybeSingle(),
      supabase.from("driver_profiles").select("user_id,driver_type,company_user_id,status").eq("user_id", req.assigned_driver_user_id).maybeSingle(),
      supabase.from("profiles").select("suspended_at").eq("id", caller.id).maybeSingle(),
    ]);
    if (companyRoleErr || driverRoleErr || driverProfileErr || companyProfileErr) return json({ success: false, error: "Vérification des autorisations d’expédition impossible." }, 500);
    if (!companyRole || companyProfile?.suspended_at) return json({ success: false, error: "Compte Entreprise non autorisé." }, 403);
    if (!driverRole || !driverProfile || driverProfile.status !== "approved" || driverProfile.driver_type !== "enterprise" || driverProfile.company_user_id !== caller.id) return json({ success: false, error: "Le livreur rattaché n’est plus approuvé pour cette entreprise." }, 409);
    const { data: driverProfileState, error: driverProfileStateErr } = await supabase.from("profiles").select("suspended_at").eq("id", req.assigned_driver_user_id).maybeSingle();
    if (driverProfileStateErr) return json({ success: false, error: "Vérification du livreur impossible." }, 500);
    if (!driverProfileState || driverProfileState.suspended_at) return json({ success: false, error: "Le livreur rattaché est suspendu ou indisponible." }, 409);
    const { data: mission, error: missionErr } = await supabase.from("delivery_missions").select("id").eq("request_id", req.id).maybeSingle();
    if (missionErr) return json({ success: false, error: "Vérification de la mission impossible." }, 500);
    if (mission) return json({ success: false, error: "Cette expédition possède déjà une mission." }, 409);
    if (referenceInput && req.payment_reference && referenceInput !== req.payment_reference) return json({ success: false, error: "Référence de paiement incohérente." }, 409);
    let paymentReference = req.payment_reference || reference;
    if (!req.payment_reference) {
      const { data: claimed, error: claimErr } = await supabase.from("delivery_requests")
        .update({ payment_reference: paymentReference }).eq("id", req.id).is("payment_reference", null)
        .select("payment_reference").maybeSingle();
      if (claimErr) return json({ success: false, error: "Réservation de la référence de paiement impossible." }, 500);
      if (!claimed) {
        const { data: refreshed, error: refreshErr } = await supabase.from("delivery_requests").select("payment_reference").eq("id", req.id).maybeSingle();
        if (refreshErr || !refreshed?.payment_reference) return json({ success: false, error: "Référence de paiement indisponible." }, 500);
        paymentReference = refreshed.payment_reference;
      } else paymentReference = claimed.payment_reference;
    }
    linkedEnterpriseRequest = req;
    enterpriseRequestId = req.id;
    body.order_id = null;
    body.order_type = "enterprise_delivery";
    body.merchant_space = "none";
    product_amount_xof = 0;
    delivery_fee_xof = Math.round(Number(req.accepted_fee_xof));
    effectiveReference = paymentReference;
  }

  // Forcer montants/référence depuis la DB quand une commande est liée (jamais depuis le client)
  if (linkedOrder) {
    product_amount_xof = Math.max(0, Math.round(Number(linkedOrder.product_total_xof || 0)));
    delivery_fee_xof = Math.max(0, Math.round(Number(linkedOrder.delivery_fee_xof || 0)));
    body.order_id = linkedOrder.id;
    body.order_type = 'marketplace';
    body.merchant_space = linkedOrder.establishments?.kind === 'restaurant' ? 'restaurant' : 'boutique';
    effectiveReference = linkedOrder.payment_reference || referenceInput || reference;
    if (referenceInput && linkedOrder.payment_reference && referenceInput !== linkedOrder.payment_reference) {
      return json({ success: false, error: "R�f�rence paiement incoh�rente pour cette commande." }, 409);
    }
  } else {
    body.order_id = null;
    body.order_type = String(body?.order_type || 'manual_admin').trim().slice(0, 40);
    body.merchant_space = String(body?.merchant_space || 'general').trim().slice(0, 80);
  }

  const order_gross_xof = product_amount_xof + delivery_fee_xof;
  const customer_email = String(body?.customer_email || body?.customer?.email || caller.email || "").trim().toLowerCase();
  const customer_phone = String(body?.customer_phone || body?.customer?.phone || "").trim();
  if (!customer_name) {
    const { data: profile, error: profileErr } = await supabase.from("profiles").select("display_name").eq("id", caller.id).maybeSingle();
    if (profileErr) return json({ success: false, error: "Lecture du profil impossible." }, 500);
    customer_name = String(profile?.display_name || caller.email || "Client ColiGo").trim();
  }
  const order_type = String(body?.order_type || "marketplace").trim();
  const merchant_space = String(body?.merchant_space || "general").trim();

  if (!Number.isInteger(product_amount_xof) || product_amount_xof < 0 || (product_amount_xof === 0 && !linkedEnterpriseRequest && !linkedPersonalRequest)) return json({ success: false, error: "Montant produits XOF invalide." }, 400);
  if (!Number.isInteger(delivery_fee_xof) || delivery_fee_xof < 0) return json({ success: false, error: "Frais de livraison XOF invalides." }, 400);
  if (order_gross_xof <= 0) return json({ success: false, error: "Montant total commande invalide." }, 400);
  if (!customer_name || !customer_email) return json({ success: false, error: "Nom et email client requis." }, 400);
  if (String(body?.currency || 'XOF').toUpperCase() !== 'XOF') return json({ success: false, error: "Devise invalide (XOF requis)." }, 400);

  const { data: cfgRow, error: cfgErr } = await supabase.from('coligo_finance_config').select('*').eq('id', 'default').maybeSingle();
  if (cfgErr) return json({ success: false, error: "Configuration financière indisponible." }, 500);
  const financeConfig = cfgRow ? normalizeConfig(cfgRow) : DEFAULT_CONFIG;
  const breakdown = computeBreakdown({ product_amount_xof, delivery_fee_xof, reported_fee_xof: null, config: financeConfig });
  const amount = breakdown.amount_paid_xof; // montant total facture au client (produits + livraison + part client frais Saspay connue)

  // Idempotence locale: si la reference existe deja avec une session, renvoyer la session (m�me propri�taire uniquement).
  const { data: existing, error: existingErr } = await supabase
    .from("coligo_payment_orders")
    .select("reference,status,saspay_checkout_url,saspay_checkout_id,amount_xof,client_total_xof,product_amount_xof,delivery_fee_xof,saspay_fee_total_xof,saspay_fee_client_xof,saspay_fee_merchant_xof,coligo_commission_amount_xof,merchant_net_xof,fee_split_applied,saspay_fee_source,saspay_fee_estimated_rate_percent,order_id,metadata")
    .eq("reference", effectiveReference)
    .maybeSingle();
  if (existingErr) return json({ success: false, error: "Lecture du paiement existant impossible." }, 500);

  const linkedOrderId = linkedOrder?.id || null;
  if (existing && linkedEnterpriseRequest && !existing.metadata?.enterprise_request_id) return json({ success: false, error: "Référence de paiement déjà utilisée." }, 409);
  if (existing && linkedPersonalRequest && existing.metadata?.personal_request_id !== personalRequestId) return json({ success: false, error: "Référence de paiement déjà liée à un autre envoi." }, 409);
  if (existing?.metadata?.enterprise_request_id && existing.metadata.enterprise_request_id !== enterpriseRequestId) return json({ success: false, error: "Référence de paiement déjà liée à une autre expédition." }, 409);
  if (existing?.status === "paid") {
    return json({
      success: true,
      data: {
        reference: existing.reference,
        status: "paid",
        paid: true,
        already_paid: true,
        checkout_url: null,
      },
    });
  }
  if (existing && ["failed", "cancelled", "expired"].includes(existing.status)) {
    return json({ success: false, error: "Le paiement précédent est terminé sans succès. Créez une nouvelle expédition pour relancer une demande de livraison." }, 409);
  }
  if (existing?.order_id && linkedOrderId && existing.order_id !== linkedOrderId) {
    return json({ success: false, error: "R�f�rence paiement d�j� li�e � une autre commande." }, 409);
  }
  if (existing?.order_id && !linkedOrderId && !isAdmin) {
    return json({ success: false, error: "R�f�rence paiement d�j� li�e � une commande." }, 409);
  }
  if (existing && !existing.order_id && !linkedEnterpriseRequest && !linkedPersonalRequest && !isAdmin) {
    // R�f�rence existante sans lien commande: refuser pour �viter d�tournement
    return json({ success: false, error: "R�f�rence paiement invalide pour cette commande." }, 409);
  }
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
          saspay_fee_estimated_rate_percent: existing.saspay_fee_estimated_rate_percent,
        },
      },
    });
  }

  // Creer l'ordre local (pending) avant l'appel Saspay.
  const { error: upsertErr } = await supabase.from("coligo_payment_orders").upsert({
    reference: effectiveReference,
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
    saspay_fee_estimated_rate_percent: breakdown.saspay_fee_estimated_rate_percent,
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
    order_id: existing?.order_id || linkedOrder?.id || null,
    metadata: { ...(existing?.metadata || {}), order_type, source: existing?.metadata?.source || "coligo-web", merchant_space, finance_breakdown: breakdown, market_order_id: existing?.metadata?.market_order_id || body?.order_id || null, ...(linkedEnterpriseRequest ? { enterprise_request_id: enterpriseRequestId, enterprise_owner_user_id: caller.id } : {}), ...(linkedPersonalRequest ? { personal_request_id: personalRequestId, personal_owner_user_id: caller.id } : {}) },
  }, { onConflict: "reference" });
  if (upsertErr) return json({ success: false, error: "Impossible de creer la commande.", detail: upsertErr.message }, 500);

  const return_url = `${PUBLIC_SITE_URL}/paiement/retour.html?reference=${encodeURIComponent(effectiveReference)}`;

  // Appel officiel Saspay checkout-session (doc: POST /checkout-sessions/)
    const saspayRes = await fetchFn(`${SASPAY_API_BASE}/checkout-sessions/`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${SASPAY_SECRET_KEY}`,
      "Content-Type": "application/json",
      "Idempotency-Key": effectiveReference, // meme intention => meme cle stable (doc SasPay idempotence)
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
        reference: effectiveReference, order_type, app: "coligo", merchant_space,
        product_amount_xof: breakdown.product_amount_xof,
        delivery_fee_xof: breakdown.delivery_fee_xof,
        coligo_commission_amount_xof: breakdown.coligo_commission_amount_xof,
        saspay_fee_client_xof: breakdown.saspay_fee_client_xof,
        saspay_fee_merchant_xof: breakdown.saspay_fee_merchant_xof,
        saspay_fee_source: breakdown.saspay_fee_source,
        saspay_fee_estimated_rate_percent: breakdown.saspay_fee_estimated_rate_percent,
      },
    }),
  });

  const payload = await saspayRes.json().catch(() => ({}));
  if (!saspayRes.ok || !payload?.success) {
    const { error: failedUpdateErr } = await supabase.from("coligo_payment_orders").update({
      status: "failed",
      failed_at: new Date().toISOString(),
      metadata: {
        ...(existing?.metadata || {}),
        ...(linkedEnterpriseRequest ? { enterprise_request_id: enterpriseRequestId, enterprise_owner_user_id: caller.id } : {}),
        ...(linkedPersonalRequest ? { personal_request_id: personalRequestId, personal_owner_user_id: caller.id } : {}),
        order_type, source: "coligo-web", saspay_error: payload,
      },
    }).eq("reference", effectiveReference);
    if (failedUpdateErr) return json({ success: false, error: "Initialisation SasPay échouée et statut local non confirmé." }, 500);
    return json({ success: false, error: payload?.error?.message || "SasPay: initialisation échouée.", detail: payload }, 502);
  }

  const d = payload.data || {};
  if (!d.checkout_url || !d.id) {
    return json({ success: false, error: "Réponse SasPay incomplète : session de paiement non enregistrée." }, 502);
  }
  const { data: initiatedPayment, error: initiatedUpdateErr } = await supabase.from("coligo_payment_orders").update({
    status: "initiated",
    saspay_checkout_id: d.id,
    saspay_checkout_slug: d.slug || null,
    saspay_checkout_url: d.checkout_url,
    saspay_status: d.status || "PENDING",
    metadata: {
      ...(existing?.metadata || {}),
      ...(linkedEnterpriseRequest ? { enterprise_request_id: enterpriseRequestId, enterprise_owner_user_id: caller.id } : {}),
      ...(linkedPersonalRequest ? { personal_request_id: personalRequestId, personal_owner_user_id: caller.id } : {}),
      order_type, source: "coligo-web", saspay_checkout: d,
    },
  }).eq("reference", effectiveReference).select("reference").maybeSingle();
  if (initiatedUpdateErr || !initiatedPayment) {
    return json({ success: false, error: "Session SasPay créée mais enregistrement local impossible. Réessayez la vérification avant tout nouveau paiement." }, 500);
  }

  // IMPORTANT: ne jamais marquer "paye" ici. Le client doit etre redirige puis verifie cote serveur.
  return json({
    success: true,
    data: {
      reference: effectiveReference,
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
        saspay_fee_estimated_rate_percent: breakdown.saspay_fee_estimated_rate_percent,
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
