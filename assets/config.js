/**
 * ColiGo config (FRONT) - NE JAMAIS mettre de clé secrète Saspay ici.
 * Renseigner après création du projet Supabase (URL + anon/publishable key).
 * Les secrets Saspay (SASPAY_SECRET_KEY, SASPAY_WEBHOOK_SECRET) vont dans:
 *   supabase secrets set --env-file ...
 */
window.COLIGO_CONFIG = {
  SUPABASE_URL: "https://vcozrlknuzfkxepllvlw.supabase.co",
  SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZjb3pybGtudXpma3hlcGxsdmx3Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTU3Mjk5OTUsImV4cCI6MjExMTMwNTk5NX0.6IXjAX4som_r5ZutAngiRX9fq5Fg2KupumK2nBPIdmc"      // clé publique/anon uniquement
};
