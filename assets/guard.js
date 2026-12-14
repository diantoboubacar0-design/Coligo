import { supabase } from './supabase-client.js';

export async function guardPage({ rolesAllowed = null, requireApprovedRole = false, requireAAL2 = false, loginPath = '../connexion/' } = {}) {
  const { data: { user }, error: userError } = await supabase.auth.getUser();
  if (userError || !user) {
    location.href = loginPath + '?next=' + encodeURIComponent(location.pathname + location.search);
    return null;
  }

  // Une adresse non confirmée ou un compte non approuvé ne doit jamais ouvrir un espace métier.
  if (!user.email_confirmed_at) {
    await supabase.auth.signOut();
    location.href = loginPath + '?email=required';
    return null;
  }

  const [profileRes, rolesRes, aalRes] = await Promise.all([
    supabase.from('profiles').select('id,display_name,suspended_at,suspended_reason').eq('id', user.id).maybeSingle(),
    supabase.from('user_roles').select('role,status').eq('user_id', user.id),
    supabase.auth.mfa.getAuthenticatorAssuranceLevel()
  ]);
  const profile = profileRes.data || null;
  const roles = rolesRes.data || [];
  if (profileRes.error || rolesRes.error || !profile) {
    console.error('ColiGo access verification failed', profileRes.error || rolesRes.error || 'profile_missing');
    await supabase.auth.signOut();
    location.href = loginPath + '?access_check=failed';
    return null;
  }

  if (profile.suspended_at) {
    await supabase.auth.signOut();
    location.href = loginPath + '?suspended=1';
    return null;
  }

  const approved = roles.filter(r => r.status === 'approved').map(r => r.role);
  const aal = aalRes?.data?.currentLevel || null;

  // Tous les espaces privés exigent au moins un rôle explicitement approuvé par un admin.
  if (requireApprovedRole && !approved.length) {
    location.href = '../compte/?approval=pending';
    return null;
  }
  if (rolesAllowed && rolesAllowed.length && !approved.some(r => rolesAllowed.includes(r))) {
    location.href = '../compte/?approval=pending';
    return null;
  }
  if (requireAAL2 && aal !== 'aal2') {
    location.href = '../compte/?mfa=required';
    return null;
  }
  // Accueil personnalisé commun à tous les espaces privés ColiGo.
  const metadata = user.user_metadata || {};
  const rawName = profile.display_name || metadata.first_name || metadata.given_name || metadata.prenom || metadata.full_name || metadata.name || '';
  const firstName = String(rawName).trim().split(/\\s+/)[0] || '';
  const greeting = firstName ? 'Bonjour ' + firstName : 'Bonjour';
  const heading = document.querySelector('.admin-top h1');
  if (heading) heading.textContent = greeting;
  if (heading) document.title = greeting + ' - ColiGo';

  return { user, profile, roles, approved, aal, firstName, greeting };
}

export async function bindLogout(selector = '#logout-btn') {
  const el = document.querySelector(selector);
  if (!el) return;
  el.addEventListener('click', async (e) => {
    e.preventDefault();
    await supabase.auth.signOut();
    location.href = '../connexion/';
  });
}
