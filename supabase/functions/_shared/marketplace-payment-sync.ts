/**
 * Idempotently reconcile a server-verified paid SasPay payment with its marketplace order.
 * If an earlier attempt updated the order but failed before writing history, a retry repairs history.
 */
export async function syncVerifiedPaidMarketplaceOrder(supabase: any, payment: any, source: string) {
  const reference = String(payment?.reference || "");
  if (!payment?.order_id && !reference) return;

  const { data: linkedOrders, error: lookupError } = await supabase
    .from("orders")
    .select("id,status,paid_at,payment_reference")
    .or(payment.order_id
      ? `id.eq.${payment.order_id},payment_reference.eq.${reference}`
      : `payment_reference.eq.${reference}`)
    .limit(2);
  if (lookupError) throw new Error("marketplace_order_lookup_failed");

  for (const marketplaceOrder of linkedOrders || []) {
    let fromStatus = marketplaceOrder.status;
    if (["pending_payment", "payment_failed"].includes(marketplaceOrder.status)) {
      const { data: updated, error: updateError } = await supabase
        .from("orders")
        .update({
          status: "paid",
          paid_at: marketplaceOrder.paid_at || payment.paid_at || new Date().toISOString(),
          payment_reference: reference,
          updated_at: new Date().toISOString(),
        })
        .eq("id", marketplaceOrder.id)
        .select("id")
        .maybeSingle();
      if (updateError || !updated) throw new Error("marketplace_order_paid_update_failed");
    } else if (marketplaceOrder.status !== "paid") {
      // Never rewind an order that has already entered fulfillment.
      continue;
    }

    const { data: history, error: historyLookupError } = await supabase
      .from("order_status_history")
      .select("id")
      .eq("order_id", marketplaceOrder.id)
      .eq("to_status", "paid")
      .limit(1)
      .maybeSingle();
    if (historyLookupError) throw new Error("order_history_lookup_failed");
    if (!history) {
      const { error: historyError } = await supabase.from("order_status_history").insert({
        order_id: marketplaceOrder.id,
        from_status: ["pending_payment", "payment_failed"].includes(fromStatus) ? fromStatus : "pending_payment",
        to_status: "paid",
        actor_user_id: null,
        reason: `Paiement confirmé serveur SasPay (${source})`,
      });
      if (historyError) throw new Error("order_history_insert_failed");
    }
  }
}
