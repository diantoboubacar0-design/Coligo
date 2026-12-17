import assert from "node:assert/strict";
import { computeBreakdown, DEFAULT_CONFIG } from "./finance.ts";

const split = computeBreakdown({
  product_amount_xof: 10000,
  delivery_fee_xof: 2000,
  reported_fee_xof: 100,
  config: { ...DEFAULT_CONFIG, coligo_commission_percent: 20, saspay_fee_split_enabled: true, saspay_fee_client_percent: 50, saspay_fee_merchant_percent: 50 },
});
assert.equal(split.saspay_fee_client_xof, 0);
assert.equal(split.saspay_fee_merchant_xof, 100);
assert.equal(split.coligo_commission_amount_xof, 400);
assert.equal(split.merchant_net_xof, 9900, "boutique bears all SasPay fees");
assert.equal(2000 - split.coligo_commission_amount_xof, 1600, "driver receives delivery less 20% commission");
assert.equal(split.merchant_net_xof + 1600 + split.coligo_commission_amount_xof, 11900, "settlement equals gross less all merchant SasPay fees");

const noKnownFee = computeBreakdown({
  product_amount_xof: 10000,
  delivery_fee_xof: 2000,
  reported_fee_xof: null,
  config: { ...DEFAULT_CONFIG, saspay_fee_mode: "reported_by_saspay" },
});
assert.equal(noKnownFee.merchant_net_xof, 10000, "unknown SasPay fees must not be invented or deducted");
assert.equal(noKnownFee.coligo_commission_amount_xof, 400);

const estimatedMarketplace = computeBreakdown({
  product_amount_xof: 115000,
  delivery_fee_xof: 0,
  reported_fee_xof: null,
  config: DEFAULT_CONFIG,
});
assert.equal(estimatedMarketplace.saspay_fee_total_xof, 3450);
assert.equal(estimatedMarketplace.saspay_fee_client_xof, 0);
assert.equal(estimatedMarketplace.saspay_fee_merchant_xof, 3450);
assert.equal(estimatedMarketplace.client_total_xof, 111550, "checkout principal is reduced by all boutique SasPay fees");
assert.equal(estimatedMarketplace.amount_paid_xof, 111550, "SasPay receives 115000 less 3450; SasPay adds its own fees");
assert.equal(estimatedMarketplace.merchant_net_xof, 111550);
assert.equal(estimatedMarketplace.saspay_fee_source, "coligo_estimate");

const merchantBearsAll = computeBreakdown({
  product_amount_xof: 100,
  delivery_fee_xof: 0,
  reported_fee_xof: 150,
  config: { ...DEFAULT_CONFIG, saspay_fee_split_enabled: false },
});
assert.equal(merchantBearsAll.merchant_net_xof, 0, "merchant wallet cannot become negative");
console.log("ALL FINANCE TESTS PASSED");
