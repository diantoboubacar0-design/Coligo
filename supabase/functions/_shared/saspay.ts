export type SaspayVerified = {
  ok: boolean;
  transaction_id: string;
  status: string | null;
  reference: string | null;
  requested_amount_xof: number | null;
  currency: string | null;
  raw: any;
  http_ok: boolean;
};

export type PaymentDecision = {
  status: 'paid' | 'failed' | 'cancelled' | 'pending' | 'unverified' | 'mismatch';
  reason: string;
  verified: SaspayVerified | null;
};

function asString(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

function asAmountXof(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100) / 100;
}

export function normalizeVerifyPayload(payload: any, transactionId: string): SaspayVerified {
  const d = payload?.data ?? payload ?? {};
  const status = asString(d.status);
  const reference = asString(d.reference ?? d.transaction_reference);
  const amount = asAmountXof(d.requested_amount ?? d.amount ?? d.amount_xof);
  const currency = asString(d.currency);
  const id = asString(d.id ?? d.transaction_id ?? d.payment_id) || transactionId;
  return {
    ok: Boolean(payload?.success) && Boolean(status),
    transaction_id: id,
    status,
    reference,
    requested_amount_xof: amount,
    currency,
    raw: d,
    http_ok: true,
  };
}

export async function verifySaspayPayment(args: {
  apiBase: string;
  secretKey: string;
  transactionId: string;
  fetcher?: typeof fetch;
}): Promise<SaspayVerified> {
  const fetcher = args.fetcher ?? fetch;
  const url = args.apiBase.replace(/\/$/, '') + '/payments/' + encodeURIComponent(args.transactionId) + '/verify/';
  const r = await fetcher(url, {
    headers: { 'Authorization': 'Bearer ' + args.secretKey, 'Accept': 'application/json' },
  });
  const p = await r.json().catch(() => ({}));
  if (!r.ok || !p?.success) {
    return {
      ok: false,
      transaction_id: args.transactionId,
      status: asString((p as any)?.data?.status),
      reference: asString((p as any)?.data?.reference),
      requested_amount_xof: asAmountXof((p as any)?.data?.requested_amount),
      currency: asString((p as any)?.data?.currency),
      raw: p,
      http_ok: r.ok,
    };
  }
  return normalizeVerifyPayload(p, args.transactionId);
}

export function decidePaymentStatus(args: {
  order: {
    reference?: string | null;
    amount_xof: number;
    currency?: string | null;
    status?: string | null;
    saspay_transaction_id?: string | null;
    saspay_transaction_reference?: string | null;
  };
  verified: SaspayVerified | null;
  expectedTransactionId?: string | null;
}): PaymentDecision {
  const { order, verified, expectedTransactionId } = args;

  if (order.status === 'paid') {
    return { status: 'paid', reason: 'already_paid', verified };
  }
  if (!verified) {
    return { status: 'unverified', reason: 'missing_server_verification', verified: null };
  }
  if (!verified.ok || !verified.status) {
    return { status: 'unverified', reason: 'verification_inconclusive', verified };
  }

  const status = String(verified.status).toUpperCase();
  const currency = String(verified.currency || '').toUpperCase();
  const expectedCurrency = String(order.currency || 'XOF').toUpperCase();
  const amount = verified.requested_amount_xof;
  const expectedAmount = Number(order.amount_xof);
  const txId = String(verified.transaction_id || '').trim();
  const expTx = String(expectedTransactionId || order.saspay_transaction_id || '').trim();

  if (expTx && txId && expTx !== txId) {
    return { status: 'mismatch', reason: 'transaction_id_mismatch', verified };
  }
  if (!currency || currency !== expectedCurrency) {
    return { status: 'mismatch', reason: 'currency_mismatch', verified };
  }
  if (amount == null || !Number.isFinite(amount) || Number(amount) !== Number(expectedAmount)) {
    return { status: 'mismatch', reason: 'amount_mismatch', verified };
  }
  const knownTxRef = asString(order.saspay_transaction_reference);
  const verifiedRef = asString(verified.reference);
  if (knownTxRef && verifiedRef && knownTxRef !== verifiedRef) {
    return { status: 'mismatch', reason: 'transaction_reference_mismatch', verified };
  }

  if (status === 'SUCCESS') return { status: 'paid', reason: 'server_verified_success', verified };
  if (status === 'FAILED') return { status: 'failed', reason: 'server_verified_failed', verified };
  if (status === 'CANCELLED' || status === 'CANCELED') return { status: 'cancelled', reason: 'server_verified_cancelled', verified };
  return { status: 'pending', reason: 'server_verified_' + status.toLowerCase(), verified };
}
