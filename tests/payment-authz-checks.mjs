import assert from 'node:assert/strict';
import { canInitOrderPayment, canVerifyPayment, paymentAmountsMatch, assertSandboxSaspayApiBase } from '../supabase/functions/_shared/payment_authz.js';

function test(name, fn) {
  try { fn(); console.log('OK -', name); return true; }
  catch (e) { console.error('FAIL -', name); console.error(e.stack || e.message); return false; }
}

let ok = true;

ok = test('user A cannot init payment for user B order', () => {
  const r = canInitOrderPayment({ callerId: 'user-a', isAdmin: false, orderUserId: 'user-b', orderStatus: 'pending_payment' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'forbidden');
}) && ok;

ok = test('owner can init payment for own payable order', () => {
  const r = canInitOrderPayment({ callerId: 'user-a', isAdmin: false, orderUserId: 'user-a', orderStatus: 'pending_payment' });
  assert.equal(r.ok, true);
}) && ok;

ok = test('admin can init payment for another user order (explicit admin check)', () => {
  const r = canInitOrderPayment({ callerId: 'admin-1', isAdmin: true, orderUserId: 'user-b', orderStatus: 'payment_failed' });
  assert.equal(r.ok, true);
}) && ok;

ok = test('non-admin cannot use admin privilege by identity alone', () => {
  const r = canInitOrderPayment({ callerId: 'user-a', isAdmin: false, orderUserId: 'user-b', orderStatus: 'pending_payment' });
  assert.equal(r.ok, false);
}) && ok;

ok = test('user A cannot verify payment of user B', () => {
  const r = canVerifyPayment({ callerId: 'user-a', isAdmin: false, ownerUserId: 'user-b' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'forbidden');
}) && ok;

ok = test('owner can verify own payment', () => {
  const r = canVerifyPayment({ callerId: 'user-a', isAdmin: false, ownerUserId: 'user-a' });
  assert.equal(r.ok, true);
}) && ok;

ok = test('admin can verify payment (explicit admin role)', () => {
  const r = canVerifyPayment({ callerId: 'admin-1', isAdmin: true, ownerUserId: 'user-b' });
  assert.equal(r.ok, true);
}) && ok;

ok = test('invalid amount cannot match expected paid amount', () => {
  const r = paymentAmountsMatch({ expectedAmountXof: 5000, expectedCurrency: 'XOF', actualAmountXof: 1000, actualCurrency: 'XOF' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'amount_mismatch');
}) && ok;

ok = test('invalid currency cannot be marked as valid XOF payment', () => {
  const r = paymentAmountsMatch({ expectedAmountXof: 5000, expectedCurrency: 'XOF', actualAmountXof: 5000, actualCurrency: 'USD' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'currency_mismatch');
}) && ok;

ok = test('valid XOF amount matches', () => {
  const r = paymentAmountsMatch({ expectedAmountXof: 5000, expectedCurrency: 'XOF', actualAmountXof: 5000, actualCurrency: 'XOF' });
  assert.equal(r.ok, true);
}) && ok;

ok = test('non-payable status is rejected', () => {
  const r = canInitOrderPayment({ callerId: 'user-a', isAdmin: false, orderUserId: 'user-a', orderStatus: 'paid' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'order_not_payable');
}) && ok;

ok = test('sandbox SasPay base URL accepts exact sandbox endpoint', () => {
  const r = assertSandboxSaspayApiBase('https://sandbox-api.saspay.me/api/v1');
  assert.equal(r.ok, true);
}) && ok;

ok = test('sandbox SasPay base URL rejects production host', () => {
  assert.equal(assertSandboxSaspayApiBase('https://api.saspay.me/api/v1').ok, false);
}) && ok;

ok = test('sandbox SasPay base URL rejects http/non-https', () => {
  assert.equal(assertSandboxSaspayApiBase('http://sandbox-api.saspay.me/api/v1').ok, false);
}) && ok;

ok = test('sandbox SasPay base URL rejects host spoofing', () => {
  assert.equal(assertSandboxSaspayApiBase('https://sandbox-api.saspay.me.evil.com/api/v1').ok, false);
  assert.equal(assertSandboxSaspayApiBase('https://sandbox-api.saspay.me@evil.com/api/v1').ok, false);
}) && ok;

ok = test('sandbox SasPay base URL rejects wrong path/port/creds', () => {
  assert.equal(assertSandboxSaspayApiBase('https://sandbox-api.saspay.me/').ok, false);
  assert.equal(assertSandboxSaspayApiBase('https://sandbox-api.saspay.me/api/v2').ok, false);
  assert.equal(assertSandboxSaspayApiBase('https://user@sandbox-api.saspay.me/api/v1').ok, false);
}) && ok;

if (!ok) { process.exit(1); }
console.log('ALL PAYMENT AUTHZ TESTS PASSED');
