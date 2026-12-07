import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-coligo-admin-token",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "GET") return json({ success:false, error:"Method not allowed" }, 405);
  const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
  const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const ADMIN_TOKEN = Deno.env.get("COLIGO_ADMIN_CONFIG_TOKEN") || "";
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) return json({ success:false, error:"Configuration serveur manquante." }, 500);
  const token = req.headers.get("x-coligo-admin-token") || "";
  if (!ADMIN_TOKEN || token !== ADMIN_TOKEN) return json({ success:false, error:"Non autoris?." }, 401);
  const url = new URL(req.url);
  const space = url.searchParams.get("merchant_space");
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") || 50)));
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
  let q = supabase.from("coligo_payment_orders").select("reference,created_at,status,merchant_space,product_amount_xof,delivery_fee_xof,order_gross_xof,saspay_fee_total_xof,saspay_fee_client_xof,saspay_fee_merchant_xof,saspay_fee_source,fee_split_applied,coligo_commission_percent,coligo_commission_amount_xof,merchant_net_xof,amount_paid_xof,client_total_xof,currency").order("created_at", { ascending:false }).limit(limit);
  if (space && ["boutique","restaurant","none"].includes(space)) q = q.eq("merchant_space", space);
  const { data, error } = await q;
  if (error) return json({ success:false, error:error.message }, 500);
  return json({ success:true, data: data || [] });
});
