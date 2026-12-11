import { supabase } from './supabase-client.js';
export async function guardPage({ rolesAllowed = null, requireApprovedRole = false, requireAAL2 = false, loginPath = '../connexion/' } = {}) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) { location.href = loginPath + '?next=' + encodeURIComponent(location.pathname + location.search); return null; }
  const [{ data: profile }, { data: roles, error }, aalRes] = await Promise.all([
    supabase.from('profiles').select('id,display_name,suspended_at,suspended_reason').eq('id', user.id).maybeSingle(),
    supabase.from('user_roles').select('role,status').eq('user_id', user.id),
    supabase.auth.mfa.getAuthenticatorAssuranceLevel()
  ]);
  if (error) console.warn('roles load error', error.message);
  if (profile?.suspended_at) {
    await supabase.auth.signOut();
    location.href = loginPath + '?suspended=1';
    return null;
  }
  const approved = (roles||[]).filter(r=>r.status==='approved').map(r=>r.role);
  const aal = aalRes?.data?.currentLevel || null;
  if (requireApprovedRole && !approved.length) { location.href = '../compte/'; return { user, profile, roles: roles||[], approved, aal }; }
  if (rolesAllowed && rolesAllowed.length) {
    const ok = approved.some(r=>rolesAllowed.includes(r));
    if (!ok) { location.href = '../compte/'; return { user, profile, roles: roles||[], approved, aal }; }
  }
  if (requireAAL2 && aal !== 'aal2') { location.href = '../compte/?mfa=required'; return { user, profile, roles: roles||[], approved, aal }; }
  return { user, profile, roles: roles||[], approved, aal };
}
export async function bindLogout(selector='#logout-btn'){
  const el=document.querySelector(selector);
  if(!el) return;
  el.addEventListener('click', async (e)=>{ e.preventDefault(); await supabase.auth.signOut(); location.href='../connexion/'; });
}
