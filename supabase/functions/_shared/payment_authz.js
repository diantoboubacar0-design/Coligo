export function isPayableOrderStatus(status) {
  return ['pending_payment', 'payment_failed'].includes(String(status || ''));
}

export function canInitOrderPayment({ callerId, isAdmin, orderUserId, orderStatus }) {
  if (!callerId) return { ok: false, reason: 'auth_required' };
  if (!orderUserId) return { ok: false, reason: 'order_owner_missing' };
  if (orderUserId !== callerId && !isAdmin) return { ok: false, reason: 'forbidden' };
  if (!isPayableOrderStatus(orderStatus)) return { ok: false, reason: 'order_not_payable' };
  return { ok: true, reason: 'ok' };
}

export function canVerifyPayment({ callerId, isAdmin, ownerUserId }) {
  if (!callerId) return { ok: false, reason: 'auth_required' };
  if (isAdmin) return { ok: true, reason: 'admin' };
  if (ownerUserId && ownerUserId === callerId) return { ok: true, reason: 'owner' };
  return { ok: false, reason: 'forbidden' };
}

export function normalizeXofAmount(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  const r = Math.round(n);
  if (Math.abs(n - r) > 0.000001) return null;
  if (r < 0) return null;
  return r;
}

export function paymentAmountsMatch({ expectedAmountXof, expectedCurrency = 'XOF', actualAmountXof, actualCurrency }) {
  const expected = normalizeXofAmount(expectedAmountXof);
  const actual = normalizeXofAmount(actualAmountXof);
  const cur = String(actualCurrency || '').toUpperCase();
  const expCur = String(expectedCurrency || 'XOF').toUpperCase();
  if (expected === null || actual === null) return { ok: false, reason: 'invalid_amount' };
  if (cur !== expCur) return { ok: false, reason: 'currency_mismatch' };
  if (expCur !== 'XOF') return { ok: false, reason: 'currency_not_supported' };
  if (expected !== actual) return { ok: false, reason: 'amount_mismatch' };
  return { ok: true, reason: 'ok' };
}
