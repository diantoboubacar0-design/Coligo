export type FinanceConfig = {
  coligo_commission_percent: number;
  commission_base: string;
  saspay_fee_split_enabled: boolean;
  saspay_fee_client_percent: number;
  saspay_fee_merchant_percent: number;
  saspay_fee_min_xof: number | null;
  saspay_fee_max_xof: number | null;
  saspay_fee_mode: "reported_by_saspay" | "fixed_amount" | "estimated_percentage";
  saspay_fee_estimated_rate_percent: number;
  saspay_fee_fixed_xof: number | null;
};

export const DEFAULT_CONFIG: FinanceConfig = {
  coligo_commission_percent: 20,
  commission_base: "delivery_fee_only",
  saspay_fee_split_enabled: true,
  saspay_fee_client_percent: 50,
  saspay_fee_merchant_percent: 50,
  saspay_fee_min_xof: null,
  saspay_fee_max_xof: null,
  saspay_fee_mode: "estimated_percentage",
  saspay_fee_fixed_xof: null,
  saspay_fee_estimated_rate_percent: 3,
};

export function asInt(v: unknown, fallback = 0) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(n);
}

export function roundMoney(v: number) {
  return Math.round((v + Number.EPSILON) * 100) / 100;
}

export function normalizeConfig(row: any): FinanceConfig {
  const c = { ...DEFAULT_CONFIG, ...(row || {}) };
  c.coligo_commission_percent = Number(c.coligo_commission_percent ?? 20);
  c.saspay_fee_client_percent = Number(c.saspay_fee_client_percent ?? 50);
  c.saspay_fee_merchant_percent = Number(c.saspay_fee_merchant_percent ?? 50);
  c.saspay_fee_split_enabled = Boolean(c.saspay_fee_split_enabled);
  c.saspay_fee_mode = c.saspay_fee_mode === "fixed_amount" ? "fixed_amount" : c.saspay_fee_mode === "estimated_percentage" ? "estimated_percentage" : "reported_by_saspay";
  c.saspay_fee_estimated_rate_percent = Number(c.saspay_fee_estimated_rate_percent ?? 3);
  if (!Number.isFinite(c.saspay_fee_estimated_rate_percent) || c.saspay_fee_estimated_rate_percent < 0 || c.saspay_fee_estimated_rate_percent > 100) c.saspay_fee_estimated_rate_percent = 3;
  c.saspay_fee_fixed_xof = c.saspay_fee_fixed_xof == null ? null : asInt(c.saspay_fee_fixed_xof, 0);
  c.saspay_fee_min_xof = c.saspay_fee_min_xof == null ? null : asInt(c.saspay_fee_min_xof, 0);
  c.saspay_fee_max_xof = c.saspay_fee_max_xof == null ? null : asInt(c.saspay_fee_max_xof, 0);
  // safety: enforce total 100
  const total = roundMoney(c.saspay_fee_client_percent + c.saspay_fee_merchant_percent);
  if (total !== 100) {
    c.saspay_fee_client_percent = 50;
    c.saspay_fee_merchant_percent = 50;
  }
  if (c.coligo_commission_percent < 0 || c.coligo_commission_percent > 100) c.coligo_commission_percent = 20;
  c.commission_base = "delivery_fee_only";
  return c;
}

export function clampFeeByMinMax(fee: number, cfg: FinanceConfig) {
  let f = Math.max(0, asInt(fee, 0));
  if (cfg.saspay_fee_min_xof != null) f = Math.max(f, cfg.saspay_fee_min_xof);
  if (cfg.saspay_fee_max_xof != null) f = Math.min(f, cfg.saspay_fee_max_xof);
  return Math.max(0, asInt(f, 0));
}

export function resolveKnownFeeTotal(cfg: FinanceConfig, reportedFeeXof?: number | null, estimateBaseXof = 0) {
  // Priority: actual fee reported by Saspay (source of truth). Fallback: fixed config amount when mode=fixed_amount.
  if (reportedFeeXof != null && Number.isFinite(Number(reportedFeeXof))) {
    return { fee_total_xof: clampFeeByMinMax(Number(reportedFeeXof), cfg), source: "saspay_reported" as const };
  }
  if (cfg.saspay_fee_mode === "fixed_amount" && cfg.saspay_fee_fixed_xof != null) {
    return { fee_total_xof: clampFeeByMinMax(Number(cfg.saspay_fee_fixed_xof), cfg), source: "fixed_config" as const };
  }
  if (cfg.saspay_fee_mode === "estimated_percentage" && estimateBaseXof > 0) {
    const estimated = Math.round((estimateBaseXof * cfg.saspay_fee_estimated_rate_percent) / 100);
    return { fee_total_xof: clampFeeByMinMax(estimated, cfg), source: "coligo_estimate" as const };
  }
  return { fee_total_xof: 0, source: "unknown_pending_saspay" as const };
}

export function computeBreakdown(input: {
  product_amount_xof: number;
  delivery_fee_xof: number;
  reported_fee_xof?: number | null;
  config: FinanceConfig;
}) {
  const cfg = normalizeConfig(input.config);
  const product_amount_xof = Math.max(0, asInt(input.product_amount_xof, 0));
  const delivery_fee_xof = Math.max(0, asInt(input.delivery_fee_xof, 0));
  const order_gross_xof = product_amount_xof + delivery_fee_xof;
  const fee = resolveKnownFeeTotal(cfg, input.reported_fee_xof, product_amount_xof);
  const saspay_fee_total_xof = Math.max(0, asInt(fee.fee_total_xof, 0));

  let saspay_fee_client_xof = 0;
  let saspay_fee_merchant_xof = 0;
  const fee_split_applied = Boolean(cfg.saspay_fee_split_enabled) && saspay_fee_total_xof > 0;
  if (fee_split_applied) {
    // round half to nearest integer XOF; merchant gets remainder to avoid losing/gaining centimes
    saspay_fee_client_xof = Math.round((saspay_fee_total_xof * cfg.saspay_fee_client_percent) / 100);
    saspay_fee_merchant_xof = saspay_fee_total_xof - saspay_fee_client_xof;
    // ensure non-negative
    if (saspay_fee_client_xof < 0) saspay_fee_client_xof = 0;
    if (saspay_fee_merchant_xof < 0) saspay_fee_merchant_xof = 0;
  } else if (!cfg.saspay_fee_split_enabled && saspay_fee_total_xof > 0) {
    // split disabled: default to merchant bears all (no client surcharge)
    saspay_fee_client_xof = 0;
    saspay_fee_merchant_xof = saspay_fee_total_xof;
  }

  // Commission ColiGo: ONLY on delivery fee, NEVER on products.
  const coligo_commission_percent = cfg.coligo_commission_percent;
  const coligo_commission_amount_xof = Math.round((delivery_fee_xof * coligo_commission_percent) / 100);
  // ColiGo withholds only the merchant share from the order principal.
  // SasPay adds/collects its own checkout fees on the amount sent by ColiGo.
  const client_total_xof = Math.max(0, order_gross_xof - saspay_fee_merchant_xof);
  // Merchant earnings exclude delivery entirely; delivery is settled separately to the driver and ColiGo.
  const merchant_net_xof = Math.max(0, product_amount_xof - saspay_fee_merchant_xof);

  return {
    product_amount_xof,
    delivery_fee_xof,
    order_gross_xof,
    saspay_fee_total_xof,
    saspay_fee_client_xof,
    saspay_fee_merchant_xof,
    saspay_fee_source: fee.source,
    saspay_fee_estimated_rate_percent: cfg.saspay_fee_estimated_rate_percent,
    fee_split_applied: Boolean(cfg.saspay_fee_split_enabled),
    fee_split_client_percent: cfg.saspay_fee_client_percent,
    fee_split_merchant_percent: cfg.saspay_fee_merchant_percent,
    coligo_commission_percent,
    coligo_commission_base: "delivery_fee_only",
    coligo_commission_amount_xof,
    client_total_xof,
    amount_paid_xof: client_total_xof, // order principal less merchant fee share; SasPay adds its fees
    merchant_net_xof,
    currency: "XOF",
  };
}

export function extractReportedFeeXof(payload: any): number | null {
  if (!payload || typeof payload !== "object") return null;
  const candidates = [
    payload.fee, payload.fees, payload.total_fee, payload.transaction_fee,
    payload.fee_amount, payload.charge, payload.charges, payload.commission,
    payload?.data?.fee, payload?.data?.fees, payload?.data?.total_fee,
    payload?.data?.transaction_fee, payload?.data?.fee_amount,
  ];
  for (const c of candidates) {
    if (c == null || c === "") continue;
    const n = Number(c);
    if (Number.isFinite(n) && n >= 0) return Math.round(n);
  }
  return null;
}
