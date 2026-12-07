/**
 * ColiGo config (FRONT) - NE JAMAIS mettre de clé secrète Saspay ici.
 * Renseigner après création du projet Supabase (URL + anon/publishable key).
 * Les secrets Saspay (SASPAY_SECRET_KEY, SASPAY_WEBHOOK_SECRET) vont dans:
 *   supabase secrets set --env-file ...
 */
window.COLIGO_CONFIG = {
  SUPABASE_URL: "",          // ex: https://xxxxx.supabase.co
  SUPABASE_ANON_KEY: ""      // clé publique/anon uniquement
};
