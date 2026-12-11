import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
const cfg = window.COLIGO_CONFIG || {};
export const supabase = createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
});
export function q(id){ return document.getElementById(id); }
export function setMsg(el, text, kind){ if(!el) return; el.textContent=text||''; el.className='pay-msg '+(kind||''); }
export async function getProfile(){
  const { data: { user } } = await supabase.auth.getUser();
  if(!user) return { user:null, profile:null, roles:[] };
  const [{ data: profile }, { data: roles }] = await Promise.all([
    supabase.from('profiles').select('id,display_name,suspended_at,suspended_reason').eq('id', user.id).maybeSingle(),
    supabase.from('user_roles').select('role,status').eq('user_id', user.id)
  ]);
  return { user, profile: profile||null, roles: roles||[] };
}
export function roleHome(role, requestedEstablishmentKind=null){
  // GitHub Pages sert ce dépôt sous /Coligo/. Ne jamais rediriger vers la racine du domaine.
  const moduleUrl = new URL(import.meta.url);
  const basePath = moduleUrl.hostname.endsWith('github.io')
    ? '/Coligo'
    : new URL('../', import.meta.url).pathname.replace(/\/$/, '');
  const routes = role === 'commerce'
    ? (requestedEstablishmentKind === 'restaurant' ? 'espace-restaurant/' : 'espace-boutique/')
    : ({client:'client/',livreur:'livreur/',entreprise:'entreprise/',admin:'admin/'}[role] || 'client/');
  return `${basePath}/${routes}`;
}
