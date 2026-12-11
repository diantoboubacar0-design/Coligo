import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { makeSupabaseMock, setDefaultFinanceConfig } from "./supabase_mock.ts";

type MockState = { db: any; authUsers: Record<string, any>; fetchCalls: any[]; saspay: any };

function jsonResp(body: any, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

async function loadHandler(path: string, state: MockState, env: Record<string, string>) {
  (globalThis as any).__COLIGO_CREATE_CLIENT__ = (_url: string, _key: string) => makeSupabaseMock(state);
  (globalThis as any).__COLIGO_FETCH__ = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    state.fetchCalls.push({ url, init });
    return await state.saspay(url, init);
  };
  const originalServe = (Deno as any).serve;
  let captured: any = null;
  (Deno as any).serve = (fn: any) => { captured = fn; return { finished: Promise.resolve() }; };
  for (const [k, v] of Object.entries(env)) Deno.env.set(k, v);
  try {
    await import(path + `#test=${Math.random()}`);
  } finally {
    (Deno as any).serve = originalServe;
  }
  if (!captured) throw new Error("handler not captured for " + path);
  return captured;
}

function makeEnv(overrides: Record<string, string> = {}) {
  const env: Record<string, string> = {
    SUPABASE_URL: "https://example.supabase.co",
    ["SUPABASE_" + "SERVICE_ROLE_KEY"]: "service-role-" + "mock",
    ["SASPAY_" + "SECRET_KEY"]: "sk_test_" + "mock",
    SASPAY_API_BASE: "https://sandbox-api.saspay.me/api/v1",
    PUBLIC_SITE_URL: "https://coligo.test",
    ["SASPAY_" + "WEBHOOK_SECRET"]: "whsec_" + "mock",
  };
  return { ...env, ...overrides };
}

function baseState() {
  const db: any = {
    profiles: [
      { id: "admin-1", suspended_at: null },
      { id: "user-a", suspended_at: null },
      { id: "user-b", suspended_at: null },
    ],
    user_roles: [
      { user_id: "admin-1", role: "admin", status: "approved" },
      { user_id: "user-a", role: "client", status: "approved" },
      { user_id: "user-b", role: "client", status: "approved" },
    ],
    orders: [
      { id: "order-b", reference: "ORD-B", user_id: "user-b", establishment_id: "est-1", status: "pending_payment", paid_at: null, product_total_xof: 5000, delivery_fee_xof: 1000, payment_reference: "REF-B", establishments: { name: "Shop B", kind: "boutique" } },
      { id: "order-a", reference: "ORD-A", user_id: "user-a", establishment_id: "est-1", status: "pending_payment", paid_at: null, product_total_xof: 3000, delivery_fee_xof: 500, payment_reference: "REF-A", establishments: { name: "Shop A", kind: "boutique" } },
      { id: "order-paid", reference: "ORD-P", user_id: "user-a", establishment_id: "est-1", status: "paid", paid_at: null, product_total_xof: 3000, delivery_fee_xof: 500, payment_reference: "REF-PAID", establishments: { name: "Shop A", kind: "boutique" } },
    ],
    coligo_payment_orders: [],
    coligo_payment_events: [],
    order_status_history: [],
  };
  setDefaultFinanceConfig(db);
  const authUsers: Record<string, any> = {
    "token-a": { id: "user-a", email: "a@test.com" },
    "token-b": { id: "user-b", email: "b@test.com" },
    "token-admin": { id: "admin-1", email: "admin@test.com" },
    "token-admin-aal1": { id: "admin-1", email: "admin@test.com" },
  };
  return { db, authUsers, fetchCalls: [] as any[], saspay: async (_url: string, _init?: any) => jsonResp({}, 404) } as MockState;
}

async function hmacHex(secret: string, message: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function makeCheckoutSaspay(_state: MockState, opts: { status?: string; amount?: number; currency?: string } = {}) {
  return async (url: string, _init?: RequestInit) => {
    if (url.includes("/checkout-sessions/")) {
      return jsonResp({ success: true, data: { id: "cs_1", slug: "slug", checkout_url: "https://sandbox.saspay.test/checkout/cs_1", status: "PENDING", transaction: "tx_1" } });
    }
    if (url.includes("/payments/tx_1/verify/")) {
      return jsonResp({ success: true, data: { status: opts.status ?? "SUCCESS", reference: "SASPAY-REF", requested_amount: opts.amount ?? 3500, currency: opts.currency ?? "XOF", id: "tx_1" } });
    }
    return jsonResp({ success: false, error: { message: "not mocked" } }, 404);
  };
}

Deno.test("saspay payment HTTP integration (mocked Supabase/SasPay sandbox only, no real payments)", async (t) => {
  await t.step("init: rejects missing JWT", async () => {
    const state = baseState();
    const handler = await loadHandler("../../supabase/functions/saspay-init/index.ts", state, makeEnv());
    const res = await handler(new Request("http://local/functions/v1/saspay-init", { method: "POST", body: JSON.stringify({ order_id: "order-a" }) }));
    const body = await res.json();
    assertEquals(res.status, 401);
    assertEquals(body.success, false);
  });

  await t.step("init: suspended account cannot start checkout", async () => {
    const state = baseState();
    state.db.profiles.find((p: any) => p.id === "user-b").suspended_at = "2026-12-11T00:00:00Z";
    state.saspay = makeCheckoutSaspay(state);
    const handler = await loadHandler("../../supabase/functions/saspay-init/index.ts", state, makeEnv());
    const res = await handler(new Request("http://local/functions/v1/saspay-init", { method: "POST", headers: { "Authorization": "Bearer token-b" }, body: JSON.stringify({ order_id: "order-b" }) }));
    const body = await res.json();
    assertEquals(res.status, 403);
    assertEquals(body.success, false);
    assertEquals(state.fetchCalls.length, 0);
  });

  await t.step("init: user A cannot init payment for user B order", async () => {
    const state = baseState();
    state.saspay = makeCheckoutSaspay(state);
    const handler = await loadHandler("../../supabase/functions/saspay-init/index.ts", state, makeEnv());
    const res = await handler(new Request("http://local/functions/v1/saspay-init", { method: "POST", headers: { "Authorization": "Bearer token-a" }, body: JSON.stringify({ order_id: "order-b" }) }));
    const body = await res.json();
    assertEquals(res.status, 403);
    assertEquals(body.error, "Accès refusé.");
    assertEquals(state.fetchCalls.length, 0);
  });

  await t.step("init: non-admin cannot do manual init without order", async () => {
    const state = baseState();
    state.saspay = makeCheckoutSaspay(state);
    const handler = await loadHandler("../../supabase/functions/saspay-init/index.ts", state, makeEnv());
    const res = await handler(new Request("http://local/functions/v1/saspay-init", { method: "POST", headers: { "Authorization": "Bearer token-a" }, body: JSON.stringify({ reference: "MAN-1", product_amount_xof: 1000, delivery_fee_xof: 0, customer_name: "A", customer_email: "a@test.com" }) }));
    const body = await res.json();
    assertEquals(res.status, 400);
    assertEquals(body.error, "Commande requise pour initialiser un paiement.");
    assertEquals(state.fetchCalls.length, 0);
  });

  await t.step("init: admin at AAL1 cannot use manual payment path", async () => {
    const state = baseState();
    state.saspay = makeCheckoutSaspay(state);
    const handler = await loadHandler("../../supabase/functions/saspay-init/index.ts", state, makeEnv());
    const res = await handler(new Request("http://local/functions/v1/saspay-init", { method: "POST", headers: { "Authorization": "Bearer token-admin-aal1" }, body: JSON.stringify({ reference: "MAN-AAL1", product_amount_xof: 1000, delivery_fee_xof: 0, customer_name: "Admin", customer_email: "admin@test.com" }) }));
    const body = await res.json();
    assertEquals(res.status, 400);
    assertEquals(body.error, "Commande requise pour initialiser un paiement.");
    assertEquals(state.fetchCalls.length, 0);
  });

  await t.step("init: owner gets checkout and DB amounts are authoritative", async () => {
    const state = baseState();
    state.saspay = makeCheckoutSaspay(state);
    const handler = await loadHandler("../../supabase/functions/saspay-init/index.ts", state, makeEnv());
    const res = await handler(new Request("http://local/functions/v1/saspay-init", { method: "POST", headers: { "Authorization": "Bearer token-b" }, body: JSON.stringify({ order_id: "order-b", product_amount_xof: 1, delivery_fee_xof: 1, currency: "XOF", customer_name: "B", customer_email: "b@test.com", description: "test" }) }));
    const body = await res.json();
    assertEquals(res.status, 200);
    assertEquals(body.success, true);
    assertEquals(body.data.breakdown.product_amount_xof, 5000);
    assertEquals(body.data.breakdown.delivery_fee_xof, 1000);
    assertEquals(body.data.breakdown.currency, "XOF");
    const checkout = state.fetchCalls.find((c: any) => c.url.includes("/checkout-sessions/"));
    assert(checkout);
    const sent = JSON.parse(checkout.init.body);
    assertEquals(sent.amount, (body.data.breakdown.amount_paid_xof).toFixed(2));
    assertEquals(sent.currency, "XOF");
  });

  await t.step("init: persisted row keyed by order payment_reference is marked initiated with checkout url", async () => {
    const state = baseState();
    state.saspay = makeCheckoutSaspay(state);
    const handler = await loadHandler("../../supabase/functions/saspay-init/index.ts", state, makeEnv());
    const res = await handler(new Request("http://local/functions/v1/saspay-init", { method: "POST", headers: { "Authorization": "Bearer token-b" }, body: JSON.stringify({ order_id: "order-b", customer_name: "B", customer_email: "b@test.com" }) }));
    const body = await res.json();
    assertEquals(res.status, 200);
    // effective reference must be the order's payment_reference, not a random CG- reference
    assertEquals(body.data.reference, "REF-B");
    const row = state.db.coligo_payment_orders.find((o: any) => o.reference === "REF-B");
    assert(row, "payment order must be persisted under the order payment_reference");
    assertEquals(row.status, "initiated");
    assertEquals(row.saspay_checkout_id, "cs_1");
    assertEquals(row.saspay_checkout_url, "https://sandbox.saspay.test/checkout/cs_1");
    // no stray row left under a different generated reference
    assertEquals(state.db.coligo_payment_orders.filter((o: any) => o.reference !== "REF-B").length, 0);
  });

  await t.step("init: repeated init for same order reuses session (single checkout call, idempotent)", async () => {
    const state = baseState();
    state.saspay = makeCheckoutSaspay(state);
    const handler = await loadHandler("../../supabase/functions/saspay-init/index.ts", state, makeEnv());
    const makeReq = () => new Request("http://local/functions/v1/saspay-init", { method: "POST", headers: { "Authorization": "Bearer token-b" }, body: JSON.stringify({ order_id: "order-b", customer_name: "B", customer_email: "b@test.com" }) });
    const body1 = await (await handler(makeReq())).json();
    assertEquals(body1.data.reference, "REF-B");
    const body2 = await (await handler(makeReq())).json();
    assertEquals(body2.success, true);
    assertEquals(body2.data.reused, true);
    assertEquals(body2.data.reference, "REF-B");
    const checkoutCalls = state.fetchCalls.filter((c: any) => c.url.includes("/checkout-sessions/"));
    assertEquals(checkoutCalls.length, 1);
    // Idempotency-Key must be the stable effective reference (same key across retries)
    const keys = new Set(checkoutCalls.map((c: any) => c.init.headers["Idempotency-Key"]));
    assertEquals(keys.size, 1);
    assertEquals([...keys][0], "REF-B");
  });

  await t.step("init: wrong currency rejected (no SasPay call)", async () => {
    const state = baseState();
    state.saspay = makeCheckoutSaspay(state);
    const handler = await loadHandler("../../supabase/functions/saspay-init/index.ts", state, makeEnv());
    const res = await handler(new Request("http://local/functions/v1/saspay-init", { method: "POST", headers: { "Authorization": "Bearer token-b" }, body: JSON.stringify({ order_id: "order-b", currency: "USD", customer_name: "B", customer_email: "b@test.com" }) }));
    const body = await res.json();
    assertEquals(res.status, 400);
    assert(String(body.error).includes("XOF"));
    assertEquals(state.fetchCalls.length, 0);
  });
  await t.step("schema guard: mock rejects nonexistent selected column", async () => {
    const state = baseState();
    const mock = makeSupabaseMock(state);
    const r = await (mock as any).from("orders").select("id,reference:effectiveReference").eq("id", "order-b").maybeSingle();
    assertEquals(r.data, null);
    assertEquals(r.error?.code, "42703");
  });


  await t.step("verify: user A cannot verify payment of user B (no leak)", async () => {
    const state = baseState();
    state.db.coligo_payment_orders.push({ reference: "REF-B", order_id: "order-b", amount_xof: 3500, currency: "XOF", status: "initiated", saspay_transaction_id: "tx_1", product_amount_xof: 5000, delivery_fee_xof: 1000, metadata: {} });
    state.saspay = makeCheckoutSaspay(state);
    const handler = await loadHandler("../../supabase/functions/saspay-verify/index.ts", state, makeEnv());
    const res = await handler(new Request("http://local/functions/v1/saspay-verify?reference=REF-B", { method: "GET", headers: { "Authorization": "Bearer token-a" } }));
    const body = await res.json();
    assertEquals(res.status, 404);
    assertEquals(body.error, "Commande introuvable.");
    assertEquals(body.data, undefined);
  });

  await t.step("verify: admin at AAL1 cannot inspect another user's payment", async () => {
    const state = baseState();
    state.db.coligo_payment_orders.push({ reference: "REF-B", order_id: "order-b", amount_xof: 3500, currency: "XOF", status: "initiated", saspay_transaction_id: "tx_1", product_amount_xof: 5000, delivery_fee_xof: 1000, metadata: {} });
    state.saspay = makeCheckoutSaspay(state);
    const handler = await loadHandler("../../supabase/functions/saspay-verify/index.ts", state, makeEnv());
    const res = await handler(new Request("http://local/functions/v1/saspay-verify?reference=REF-B", { method: "GET", headers: { "Authorization": "Bearer token-admin-aal1" } }));
    const body = await res.json();
    assertEquals(res.status, 404);
    assertEquals(body.error, "Commande introuvable.");
    assertEquals(state.fetchCalls.length, 0);
  });

  await t.step("verify: AAL2 admin can verify another user's payment", async () => {
    const state = baseState();
    state.db.coligo_payment_orders.push({ reference: "REF-B", order_id: "order-b", amount_xof: 3500, currency: "XOF", status: "initiated", saspay_transaction_id: "tx_1", product_amount_xof: 5000, delivery_fee_xof: 1000, metadata: {} });
    state.saspay = makeCheckoutSaspay(state);
    const handler = await loadHandler("../../supabase/functions/saspay-verify/index.ts", state, makeEnv());
    const res = await handler(new Request("http://local/functions/v1/saspay-verify?reference=REF-B", { method: "GET", headers: { "Authorization": "Bearer token-admin" } }));
    const body = await res.json();
    assertEquals(res.status, 200);
    assertEquals(body.success, true);
    assertEquals(state.db.coligo_payment_orders.find((o: any) => o.reference === "REF-B").status, "paid");
  });

  await t.step("verify: unverified/pending SasPay status never becomes paid", async () => {
    const state = baseState();
    state.db.coligo_payment_orders.push({ reference: "REF-A", order_id: "order-a", amount_xof: 3500, currency: "XOF", status: "initiated", saspay_transaction_id: "tx_1", product_amount_xof: 3000, delivery_fee_xof: 500, metadata: {} });
    state.saspay = makeCheckoutSaspay(state, { status: "PENDING", amount: 3500, currency: "XOF" });
    const handler = await loadHandler("../../supabase/functions/saspay-verify/index.ts", state, makeEnv());
    const res = await handler(new Request("http://local/functions/v1/saspay-verify?reference=REF-A", { method: "GET", headers: { "Authorization": "Bearer token-a" } }));
    const body = await res.json();
    assertEquals(res.status, 200);
    assertEquals(body.data.paid, false);
    assert(body.data.status !== "paid");
    const order = state.db.coligo_payment_orders.find((o: any) => o.reference === "REF-A");
    assert(order.status !== "paid");
  });

  await t.step("verify: amount mismatch never becomes paid", async () => {
    const state = baseState();
    state.db.coligo_payment_orders.push({ reference: "REF-A", order_id: "order-a", amount_xof: 3500, currency: "XOF", status: "initiated", saspay_transaction_id: "tx_1", product_amount_xof: 3000, delivery_fee_xof: 500, metadata: {} });
    state.saspay = makeCheckoutSaspay(state, { status: "SUCCESS", amount: 100, currency: "XOF" });
    const handler = await loadHandler("../../supabase/functions/saspay-verify/index.ts", state, makeEnv());
    const res = await handler(new Request("http://local/functions/v1/saspay-verify?reference=REF-A", { method: "GET", headers: { "Authorization": "Bearer token-a" } }));
    const body = await res.json();
    assertEquals(body.data.paid, false);
    assert(String(body.data.decision).includes("amount_mismatch"));
  });

  await t.step("verify: currency mismatch never becomes paid", async () => {
    const state = baseState();
    state.db.coligo_payment_orders.push({ reference: "REF-A", order_id: "order-a", amount_xof: 3500, currency: "XOF", status: "initiated", saspay_transaction_id: "tx_1", product_amount_xof: 3000, delivery_fee_xof: 500, metadata: {} });
    state.saspay = makeCheckoutSaspay(state, { status: "SUCCESS", amount: 3500, currency: "USD" });
    const handler = await loadHandler("../../supabase/functions/saspay-verify/index.ts", state, makeEnv());
    const res = await handler(new Request("http://local/functions/v1/saspay-verify?reference=REF-A", { method: "GET", headers: { "Authorization": "Bearer token-a" } }));
    const body = await res.json();
    assertEquals(body.data.paid, false);
    assert(String(body.data.decision).includes("currency_mismatch"));
  });

  await t.step("verify: already paid remains paid on repeated call (idempotent)", async () => {
    const state = baseState();
    state.db.coligo_payment_orders.push({ reference: "REF-PAID", order_id: "order-paid", amount_xof: 3500, currency: "XOF", status: "paid", paid_at: "2026-01-01T00:00:00Z", saspay_transaction_id: "tx_1", product_amount_xof: 3000, delivery_fee_xof: 500, metadata: {} });
    state.saspay = makeCheckoutSaspay(state, { status: "SUCCESS", amount: 3500, currency: "XOF" });
    const handler = await loadHandler("../../supabase/functions/saspay-verify/index.ts", state, makeEnv());
    const res = await handler(new Request("http://local/functions/v1/saspay-verify?reference=REF-PAID", { method: "GET", headers: { "Authorization": "Bearer token-a" } }));
    const body = await res.json();
    assertEquals(body.success, true);
    assertEquals(body.data.status, "paid");
    // no SasPay verification needed for already-paid short-circuit
    assertEquals(state.fetchCalls.filter((c: any) => c.url.includes("/verify/")).length, 0);
  });

  await t.step("webhook: invalid signature rejected", async () => {
    const state = baseState();
    state.saspay = makeCheckoutSaspay(state);
    const handler = await loadHandler("../../supabase/functions/saspay-webhook/index.ts", state, makeEnv());
    const raw = JSON.stringify({ data: { id: "tx_1", status: "SUCCESS", reference: "REF-A" } });
    const res = await handler(new Request("http://local/functions/v1/saspay-webhook", { method: "POST", headers: { "x-webhook-signature": "bad", "x-webhook-timestamp": String(Math.floor(Date.now() / 1000)), "x-webhook-event": "payment.success" }, body: raw }));
    const body = await res.json();
    assertEquals(res.status, 401);
    assertEquals(body.ok, false);
  });

  await t.step("webhook: expired timestamp rejected (anti-replay window)", async () => {
    const state = baseState();
    state.saspay = makeCheckoutSaspay(state);
    const handler = await loadHandler("../../supabase/functions/saspay-webhook/index.ts", state, makeEnv());
    const raw = JSON.stringify({ data: { id: "tx_1", status: "SUCCESS", reference: "REF-A" } });
    const ts = String(Math.floor(Date.now() / 1000) - 3600);
    const sig = await hmacHex("whsec_" + "mock", `${ts}.` + raw);
    const res = await handler(new Request("http://local/functions/v1/saspay-webhook", { method: "POST", headers: { "x-webhook-signature": sig, "x-webhook-timestamp": ts, "x-webhook-event": "payment.success" }, body: raw }));
    const body = await res.json();
    assertEquals(res.status, 401);
    assert(String(body.error).toLowerCase().includes("horodatage"));
  });

  await t.step("webhook: valid signature but SasPay verify mismatch => never paid", async () => {
    const state = baseState();
    state.db.coligo_payment_orders.push({ reference: "REF-A", order_id: "order-a", amount_xof: 3500, currency: "XOF", status: "initiated", saspay_transaction_id: "tx_1", product_amount_xof: 3000, delivery_fee_xof: 500, metadata: {} });
    state.saspay = makeCheckoutSaspay(state, { status: "SUCCESS", amount: 999, currency: "XOF" }); // mismatch amount
    const handler = await loadHandler("../../supabase/functions/saspay-webhook/index.ts", state, makeEnv());
    const raw = JSON.stringify({ data: { id: "tx_1", status: "SUCCESS", reference: "REF-A", requested_amount: 999, currency: "XOF" } });
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = await hmacHex("whsec_" + "mock", `${ts}.` + raw);
    const res = await handler(new Request("http://local/functions/v1/saspay-webhook", { method: "POST", headers: { "x-webhook-signature": sig, "x-webhook-timestamp": ts, "x-webhook-event": "payment.success" }, body: raw }));
    const body = await res.json();
    assertEquals(res.status, 200);
    assertEquals(body.ok, true);
    const order = state.db.coligo_payment_orders.find((o: any) => o.reference === "REF-A");
    assert(order.status !== "paid");
  });

  await t.step("webhook: valid signature but SasPay verify not SUCCESS => never paid", async () => {
    const state = baseState();
    state.db.coligo_payment_orders.push({ reference: "REF-A", order_id: "order-a", amount_xof: 3500, currency: "XOF", status: "initiated", saspay_transaction_id: "tx_1", product_amount_xof: 3000, delivery_fee_xof: 500, metadata: {} });
    state.saspay = makeCheckoutSaspay(state, { status: "FAILED", amount: 3500, currency: "XOF" });
    const handler = await loadHandler("../../supabase/functions/saspay-webhook/index.ts", state, makeEnv());
    const raw = JSON.stringify({ data: { id: "tx_1", status: "SUCCESS", reference: "REF-A" } }); // webhook claims success
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = await hmacHex("whsec_" + "mock", `${ts}.` + raw);
    const res = await handler(new Request("http://local/functions/v1/saspay-webhook", { method: "POST", headers: { "x-webhook-signature": sig, "x-webhook-timestamp": ts, "x-webhook-event": "payment.success" }, body: raw }));
    const body = await res.json();
    assertEquals(body.ok, true);
    const order = state.db.coligo_payment_orders.find((o: any) => o.reference === "REF-A");
    assert(order.status !== "paid");
  });

  await t.step("webhook: duplicate replay returns duplicate and does not double-process", async () => {
    const state = baseState();
    state.db.coligo_payment_orders.push({ reference: "REF-A", order_id: "order-a", amount_xof: 3500, currency: "XOF", status: "initiated", saspay_transaction_id: "tx_1", product_amount_xof: 3000, delivery_fee_xof: 500, metadata: {} });
    let verifyCalls = 0;
    state.saspay = async (url: string, _init?: RequestInit) => {
      if (url.includes("/checkout-sessions/")) return jsonResp({ success: true, data: { id: "cs_1", checkout_url: "https://sandbox.saspay.test/checkout/cs_1", status: "PENDING", transaction: "tx_1" } });
      if (url.includes("/payments/tx_1/verify/")) { verifyCalls++; return jsonResp({ success: true, data: { status: "SUCCESS", reference: "SASPAY-REF", requested_amount: 3500, currency: "XOF", id: "tx_1" } }); }
      return jsonResp({ success: false }, 404);
    };
    const handler = await loadHandler("../../supabase/functions/saspay-webhook/index.ts", state, makeEnv());
    const raw = JSON.stringify({ data: { id: "tx_1", status: "SUCCESS", reference: "REF-A", requested_amount: 3500, currency: "XOF" } });
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = await hmacHex("whsec_" + "mock", `${ts}.` + raw);
    const req1 = new Request("http://local/functions/v1/saspay-webhook", { method: "POST", headers: { "x-webhook-signature": sig, "x-webhook-timestamp": ts, "x-webhook-event": "payment.success" }, body: raw });
    const body1 = await (await handler(req1)).json();
    assertEquals(body1.ok, true);
    const orderAfter1 = state.db.coligo_payment_orders.find((o: any) => o.reference === "REF-A");
    assertEquals(orderAfter1.status, "paid");

    const req2 = new Request("http://local/functions/v1/saspay-webhook", { method: "POST", headers: { "x-webhook-signature": sig, "x-webhook-timestamp": ts, "x-webhook-event": "payment.success" }, body: raw });
    const body2 = await (await handler(req2)).json();
    assertEquals(body2.ok, true);
    assertEquals(body2.duplicate, true);
    assertEquals(verifyCalls, 1);
  });

  async function deliverWebhook(handler: any, raw: string, ts: number, sigOverride?: string) {
    const sig = sigOverride ?? await hmacHex("whsec_" + "mock", `${ts}.` + raw);
    const req = new Request("http://local/functions/v1/saspay-webhook", {
      method: "POST",
      headers: { "x-webhook-signature": sig, "x-webhook-timestamp": String(ts), "x-webhook-event": "payment.success" },
      body: raw,
    });
    return await (await handler(req)).json();
  }

  await t.step("webhook: re-delivery with different timestamp/signature is deduped (no double process/paid)", async () => {
    const state = baseState();
    state.db.coligo_payment_orders.push({ reference: "REF-A", order_id: "order-a", amount_xof: 3500, currency: "XOF", status: "initiated", saspay_transaction_id: "tx_1", product_amount_xof: 3000, delivery_fee_xof: 500, metadata: {} });
    let verifyCalls = 0;
    state.saspay = async (url: string) => {
      if (url.includes("/payments/tx_1/verify/")) { verifyCalls++; return jsonResp({ success: true, data: { status: "SUCCESS", reference: "SASPAY-REF", requested_amount: 3500, currency: "XOF", id: "tx_1" } }); }
      return jsonResp({ success: false }, 404);
    };
    const handler = await loadHandler("../../supabase/functions/saspay-webhook/index.ts", state, makeEnv());
    const raw = JSON.stringify({ data: { id: "tx_1", status: "SUCCESS", reference: "REF-A", requested_amount: 3500, currency: "XOF" } });
    const now = Math.floor(Date.now() / 1000);
    const r1 = await deliverWebhook(handler, raw, now);
    assertEquals(r1.ok, true);
    const row1 = state.db.coligo_payment_orders.find((o: any) => o.reference === "REF-A");
    assertEquals(row1.status, "paid");
    const paidAt1 = row1.paid_at;
    assertEquals(state.db.order_status_history.filter((h: any) => h.order_id === "order-a").length, 1);
    // Same logical event, DIFFERENT valid timestamp => different signature. Must NOT reprocess.
    const r2 = await deliverWebhook(handler, raw, now + 7);
    assertEquals(r2.ok, true);
    assertEquals(r2.duplicate, true);
    const r3 = await deliverWebhook(handler, raw, now + 150);
    assertEquals(r3.ok, true);
    assertEquals(r3.duplicate, true);
    const row2 = state.db.coligo_payment_orders.find((o: any) => o.reference === "REF-A");
    assertEquals(row2.status, "paid");
    assertEquals(row2.paid_at, paidAt1); // paid_at never rewritten (no double marking)
    assertEquals(verifyCalls, 1); // no extra provider verification on replays
    assertEquals(state.db.coligo_payment_events.length, 1); // single event row
    assertEquals(state.db.order_status_history.filter((h: any) => h.order_id === "order-a").length, 1);
  });

  await t.step("webhook: distinct status events for same transaction are processed separately", async () => {
    const state = baseState();
    state.db.coligo_payment_orders.push({ reference: "REF-A", order_id: "order-a", amount_xof: 3500, currency: "XOF", status: "initiated", saspay_transaction_id: "tx_1", product_amount_xof: 3000, delivery_fee_xof: 500, metadata: {} });
    let verifyCalls = 0;
    state.saspay = async (url: string) => {
      if (url.includes("/payments/tx_1/verify/")) {
        verifyCalls++;
        const status = verifyCalls === 1 ? "PENDING" : "SUCCESS";
        return jsonResp({ success: true, data: { status, reference: "SASPAY-REF", requested_amount: 3500, currency: "XOF", id: "tx_1" } });
      }
      return jsonResp({ success: false }, 404);
    };
    const handler = await loadHandler("../../supabase/functions/saspay-webhook/index.ts", state, makeEnv());
    const now = Math.floor(Date.now() / 1000);
    const pendingRaw = JSON.stringify({ data: { id: "tx_1", status: "PENDING", reference: "REF-A" } });
    const successRaw = JSON.stringify({ data: { id: "tx_1", status: "SUCCESS", reference: "REF-A", requested_amount: 3500, currency: "XOF" } });
    const r1 = await deliverWebhook(handler, pendingRaw, now);
    assertEquals(r1.ok, true);
    assert(state.db.coligo_payment_orders.find((o: any) => o.reference === "REF-A").status !== "paid");
    const r2 = await deliverWebhook(handler, successRaw, now + 1);
    assertEquals(r2.ok, true);
    assert(r2.duplicate !== true); // a different status is a different logical event
    assertEquals(state.db.coligo_payment_orders.find((o: any) => o.reference === "REF-A").status, "paid");
    assertEquals(verifyCalls, 2);
    assertEquals(state.db.coligo_payment_events.length, 2);
  });

  await t.step("webhook: dedup never bypasses HMAC or anti-replay window", async () => {
    const state = baseState();
    state.db.coligo_payment_orders.push({ reference: "REF-A", order_id: "order-a", amount_xof: 3500, currency: "XOF", status: "initiated", saspay_transaction_id: "tx_1", product_amount_xof: 3000, delivery_fee_xof: 500, metadata: {} });
    state.saspay = async (url: string) => {
      if (url.includes("/payments/tx_1/verify/")) return jsonResp({ success: true, data: { status: "SUCCESS", reference: "SASPAY-REF", requested_amount: 3500, currency: "XOF", id: "tx_1" } });
      return jsonResp({ success: false }, 404);
    };
    const handler = await loadHandler("../../supabase/functions/saspay-webhook/index.ts", state, makeEnv());
    const raw = JSON.stringify({ data: { id: "tx_1", status: "SUCCESS", reference: "REF-A", requested_amount: 3500, currency: "XOF" } });
    const now = Math.floor(Date.now() / 1000);
    const ok1 = await deliverWebhook(handler, raw, now);
    assertEquals(ok1.ok, true);
    // Invalid signature on an already-seen logical event must still be rejected.
    const badSig = await deliverWebhook(handler, raw, now + 1, "deadbeef");
    assertEquals(badSig.ok, false);
    // Valid signature but expired timestamp must still be rejected (anti-replay).
    const expired = await deliverWebhook(handler, raw, now - 3600);
    assertEquals(expired.ok, false);
    assert(String(expired.error).toLowerCase().includes("horodatage"));
    assertEquals(state.db.coligo_payment_events.length, 1);
  });
});
