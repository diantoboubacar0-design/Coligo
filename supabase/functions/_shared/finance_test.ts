import assert from "node:assert/strict";
import { computeBreakdown, DEFAULT_CONFIG } from "./finance.ts";

const split = computeBreakdown({
  product_amount_xof: 10000,
  delivery_fee_xof: 2000,
  reported_fee_xof: 100,
  config: { ...DEFAULT_CONFIG, coligo_commission_percent: 20, saspay_fee_split_enabled: true, saspay_fee_client_percent: 50, saspay_fee_merchant_percent: 50 },
});
assert.equal(split.saspay_fee_client_xof, 50);
assert.equal(split.saspay_fee_merchant_xof, 50);
assert.equal(split.coligo_commission_amount_xof, 400);
assert.equal(split.merchant_net_xof, 9950, "merchant receives products less merchant SasPay share only");
assert.equal(2000 - split.coligo_commission_amount_xof, 1600, "driver receives delivery less 20% commission");
assert.equal(split.merchant_net_xof + 1600 + split.coligo_commission_amount_xof, 11950, "settlement equals gross less merchant fee share");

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
assert.equal(estimatedMarketplace.saspay_fee_client_xof, 1725);
assert.equal(estimatedMarketplace.saspay_fee_merchant_xof, 1725);
assert.equal(estimatedMarketplace.client_total_xof, 113275, "checkout principal is reduced by the merchant fee share only");
assert.equal(estimatedMarketplace.amount_paid_xof, 113275, "SasPay receives 115000 less 1725; SasPay adds its own fees");
assert.equal(estimatedMarketplace.merchant_net_xof, 113275);
assert.equal(estimatedMarketplace.saspay_fee_source, "coligo_estimate");

const merchantBearsAll = computeBreakdown({
  product_amount_xof: 100,
  delivery_fee_xof: 0,
  reported_fee_xof: 150,
  config: { ...DEFAULT_CONFIG, saspay_fee_split_enabled: false },
});
assert.equal(merchantBearsAll.merchant_net_xof, 0, "merchant wallet cannot become negative");
console.log("ALL FINANCE TESTS PASSED");
