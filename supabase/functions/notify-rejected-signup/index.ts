import { createClient } from "npm:@supabase/supabase-js@2.49.1";

const corsHeaders = {
  "Access-Control-Allow-Origin": "https://diantoboubacar0-design.github.io",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};

const json = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Méthode non autorisée." }, 405);
  if (req.headers.get("origin") !== "https://diantoboubacar0-design.github.io") {
    return json({ error: "Origine non autorisée." }, 403);
  }

  let email = "";
  try {
    const body = await req.json();
    email = String(body?.email ?? "").trim().toLowerCase();
  } catch {
    return json({ error: "Requête invalide." }, 400);
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320) {
    return json({ error: "Adresse e-mail invalide." }, 400);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const resendApiKey = Deno.env.get("RESEND_API_KEY");
  const sender = Deno.env.get("COLIGO_EMAIL_FROM");
  if (!supabaseUrl || !serviceRoleKey || !resendApiKey || !sender) {
    console.error("Configuration d'envoi email incomplète.");
    return json({ error: "Service e-mail non configuré." }, 503);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: roleLabel, error: lookupError } = await admin.rpc(
    "claim_rejected_signup_email_notice",
    { p_email: email },
  );
  if (lookupError) {
    console.error("Échec de vérification de la demande refusée:", lookupError.message);
    return json({ error: "Vérification momentanément indisponible." }, 503);
  }

  // Always return the same success response when no matching rejected request exists.
  // This prevents the endpoint from becoming an account-enumeration oracle.
  if (!roleLabel) return json({ ok: true });

  const accountUrl = "https://diantoboubacar0-design.github.io/Coligo/compte/";
  const subject = "ColiGo — Vous pouvez renouveler votre demande";
  const text = [
    "Bonjour,",
    "",
    `Votre précédente demande pour le rôle ${roleLabel} a été refusée.`,
    "Vous pouvez déposer une nouvelle demande avec la même adresse e-mail : il n'est pas nécessaire de créer un autre compte.",
    "",
    "Connectez-vous à votre compte ColiGo, ouvrez « Demander un rôle professionnel », vérifiez vos justificatifs puis envoyez à nouveau votre demande.",
    "",
    `Accéder à mon compte : ${accountUrl}`,
    "",
    "La nouvelle demande restera soumise à la vérification et à l'approbation de l'administration.",
    "",
    "L'équipe ColiGo",
  ].join("\n");
  const html = `<div style="font-family:Arial,sans-serif;line-height:1.6;color:#0b1220;max-width:600px;margin:auto"><h2>Votre demande peut être renouvelée</h2><p>Bonjour,</p><p>Votre précédente demande pour le rôle <strong>${roleLabel}</strong> a été refusée.</p><p>Vous pouvez déposer une nouvelle demande avec la même adresse e-mail : <strong>il n'est pas nécessaire de créer un autre compte.</strong></p><p>Connectez-vous à votre compte ColiGo, ouvrez « Demander un rôle professionnel », vérifiez vos justificatifs puis envoyez à nouveau votre demande.</p><p><a href="${accountUrl}" style="display:inline-block;background:#ff6b00;color:white;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:bold">Accéder à mon compte</a></p><p>La nouvelle demande restera soumise à la vérification et à l'approbation de l'administration.</p><p>L'équipe ColiGo</p></div>`;

  const sent = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${resendApiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: sender,
      to: [email],
      reply_to: "supportcoligo@gmail.com",
      subject,
      text,
      html,
    }),
  });

  if (!sent.ok) {
    const detail = await sent.text();
    console.error("Échec du fournisseur d'e-mail:", sent.status, detail.slice(0, 500));
    return json({ error: "Envoi momentanément indisponible." }, 502);
  }
  return json({ ok: true, sent: true });
});
