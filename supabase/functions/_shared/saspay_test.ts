import assert from "node:assert/strict";
import { decidePaymentStatus, normalizeVerifyPayload } from "./saspay.ts";

const baseOrder = {
  reference: "CG-TEST-1",
  amount_xof: 2500,
  currency: "XOF",
  status: "initiated",
  saspay_transaction_id: "tx-1",
  saspay_transaction_reference: "SASPAY-REF-1",
};

function verified(overrides: any = {}) {
  return {
    ok: true,
    transaction_id: "tx-1",
    status: "SUCCESS",
    reference: "SASPAY-REF-1",
    requested_amount_xof: 2500,
    currency: "XOF",
    raw: { status: "SUCCESS", requested_amount: "2500.00", currency: "XOF", reference: "SASPAY-REF-1", id: "tx-1" },
    http_ok: true,
    ...overrides,
  };
}

const cases: Array<[string, any, string]> = [
  ["valid SUCCESS => paid", { order: baseOrder, verified: verified(), expectedTransactionId: "tx-1" }, "paid"],
  ["FAILED verified => failed (never paid)", { order: baseOrder, verified: verified({ status: "FAILED", raw: { status: "FAILED" } }), expectedTransactionId: "tx-1" }, "failed"],
  ["CANCELLED verified => cancelled (never paid)", { order: baseOrder, verified: verified({ status: "CANCELLED" }), expectedTransactionId: "tx-1" }, "cancelled"],
  ["amount mismatch => mismatch (never paid)", { order: baseOrder, verified: verified({ requested_amount_xof: 1000, raw: { requested_amount: "1000.00" } }), expectedTransactionId: "tx-1" }, "mismatch"],
  ["currency mismatch => mismatch (never paid)", { order: baseOrder, verified: verified({ currency: "USD" }), expectedTransactionId: "tx-1" }, "mismatch"],
  ["transaction id mismatch => mismatch", { order: baseOrder, verified: verified({ transaction_id: "tx-other" }), expectedTransactionId: "tx-1" }, "mismatch"],
  ["reference mismatch => mismatch", { order: baseOrder, verified: verified({ reference: "OTHER-REF" }), expectedTransactionId: "tx-1" }, "mismatch"],
  ["missing verification => unverified (never paid)", { order: baseOrder, verified: null, expectedTransactionId: "tx-1" }, "unverified"],
  ["inconclusive verify => unverified (never paid)", { order: baseOrder, verified: verified({ ok: false, status: null }), expectedTransactionId: "tx-1" }, "unverified"],
  ["payload says SUCCESS but verify failed => failed", { order: baseOrder, verified: verified({ status: "FAILED" }), expectedTransactionId: "tx-1" }, "failed"],
  ["already paid stays paid (idempotent)", { order: { ...baseOrder, status: "paid" }, verified: null, expectedTransactionId: "tx-1" }, "paid"],
];

let failed = 0;
for (const [name, args, expected] of cases) {
  const got = decidePaymentStatus(args as any).status;
  try {
    assert.equal(got, expected, name);
    console.log("OK  - " + name);
  } catch (e: any) {
    failed++;
    console.log("ERR - " + name + " => got " + got + " expected " + expected);
  }
}

const norm = normalizeVerifyPayload({ success: true, data: { id: "tx-1", status: "SUCCESS", reference: "SASPAY-REF-1", requested_amount: "2500.00", currency: "XOF" } }, "tx-1");
assert.equal(norm.ok, true);
assert.equal(norm.requested_amount_xof, 2500);
console.log("OK  - normalize verify payload");

if (failed) {
  console.error("FAILED=" + failed);
  process.exit(1);
}
console.log("ALL TESTS PASSED");
