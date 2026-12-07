import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { DEFAULT_CONFIG, normalizeConfig } from "../_shared/finance.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-coligo-admin-token",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "GET" && req.method !== "POST") return json({ success:false, error:"Method not allowed" }, 405);

  const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
  const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const ADMIN_TOKEN = Deno.env.get("COLIGO_ADMIN_CONFIG_TOKEN") || "";
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) return json({ success:false, error:"Configuration serveur manquante." }, 500);

  const token = req.headers.get("x-coligo-admin-token") || "";
  if (!ADMIN_TOKEN || token !== ADMIN_TOKEN) return json({ success:false, error:"Non autoris?." }, 401);

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
  const { data: existing } = await supabase.from("coligo_finance_config").select("*").eq("id","default").maybeSingle();
  const current = normalizeConfig(existing || DEFAULT_CONFIG);

  if (req.method === "GET") {
    return json({ success:true, data: current });
  }

  let body: any = {};
  try { body = await req.json(); } catch { return json({ success:false, error:"JSON invalide." }, 400); }
  const next = normalizeConfig({
    ...current,
    coligo_commission_percent: body.coligo_commission_percent ?? current.coligo_commission_percent,
    saspay_fee_split_enabled: body.saspay_fee_split_enabled ?? current.saspay_fee_split_enabled,
    saspay_fee_client_percent: body.saspay_fee_client_percent ?? current.saspay_fee_client_percent,
    saspay_fee_merchant_percent: body.saspay_fee_merchant_percent ?? current.saspay_fee_merchant_percent,
    saspay_fee_min_xof: body.saspay_fee_min_xof === "" ? null : (body.saspay_fee_min_xof ?? current.saspay_fee_min_xof),
    saspay_fee_max_xof: body.saspay_fee_max_xof === "" ? null : (body.saspay_fee_max_xof ?? current.saspay_fee_max_xof),
    saspay_fee_mode: body.saspay_fee_mode ?? current.saspay_fee_mode,
    saspay_fee_fixed_xof: body.saspay_fee_fixed_xof === "" ? null : (body.saspay_fee_fixed_xof ?? current.saspay_fee_fixed_xof),
  });
  // enforce sum 100
  if (Math.round((next.saspay_fee_client_percent + next.saspay_fee_merchant_percent) * 100) / 100 !== 100) {
    return json({ success:false, error:"La somme client + commer?ant doit ?tre ?gale ? 100%." }, 400);
  }
  const { error } = await supabase.from("coligo_finance_config").upsert({
    id: "default",
    coligo_commission_percent: next.coligo_commission_percent,
    commission_base: "delivery_fee_only",
    saspay_fee_split_enabled: next.saspay_fee_split_enabled,
    saspay_fee_client_percent: next.saspay_fee_client_percent,
    saspay_fee_merchant_percent: next.saspay_fee_merchant_percent,
    saspay_fee_min_xof: next.saspay_fee_min_xof,
    saspay_fee_max_xof: next.saspay_fee_max_xof,
    saspay_fee_mode: next.saspay_fee_mode,
    saspay_fee_fixed_xof: next.saspay_fee_fixed_xof,
    updated_at: new Date().toISOString(),
    updated_by: body.actor || "admin",
  }, { onConflict: "id" });
  if (error) return json({ success:false, error:"Enregistrement impossible.", detail:error.message }, 500);

  await supabase.from("coligo_finance_config_audit").insert({
    config_id: "default",
    actor: body.actor || "admin",
    action: "update_finance_config",
    old_value: current,
    new_value: next,
  });

  return json({ success:true, data: next });
});
