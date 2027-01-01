import { supabase } from './supabase-client.js?v=20270101-gps-session-cachefix';

function showRetry(message) {
  document.body.innerHTML = `
    <main style="min-height:100vh;display:grid;place-items:center;padding:24px;background:#f4f6fa;font-family:system-ui,sans-serif;color:#0B1220">
      <section style="width:min(100%,480px);padding:24px;border-radius:18px;background:#fff;box-shadow:0 8px 30px #0b122015">
        <h1 style="font-size:22px;margin:0 0 10px">Connexion temporairement indisponible</h1>
        <p style="line-height:1.6;color:#475569">${message}</p>
        <button id="coligo-auth-retry" type="button" style="border:0;border-radius:10px;background:#FF6B00;color:white;padding:12px 18px;font-weight:700;cursor:pointer">Réessayer</button>
        <a href="../connexion/" style="display:inline-block;margin-left:12px;color:#0B1220">Retour à la connexion</a>
      </section>
    </main>`;
  document.getElementById('coligo-auth-retry')?.addEventListener('click', () => location.reload());
}

const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const withTimeout = (promise, ms, label) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(label + '_timeout')), ms))]);

export async function guardPage({ rolesAllowed = null, requireApprovedRole = false, requireAAL2 = false, loginPath = '../connexion/' } = {}) {
  // Sur Android, le navigateur peut restaurer la session locale un peu après
  // le chargement de la page. Lire d'abord la session persistée évite un faux
  // renvoi à la connexion pendant cette restauration.
  let sessionResult;
  try { sessionResult = await withTimeout(supabase.auth.getSession(), 8000, 'session_check'); }
  catch (error) { console.error('ColiGo session check timed out', error); showRetry('La vérification de connexion prend trop de temps. Votre session est conservée. Vérifiez Internet puis réessayez.'); return null; }
  let session = sessionResult.data?.session || null;

  if (!session) {
    // Une seconde lecture couvre les démarrages mobiles où le stockage n'est
    // pas immédiatement disponible au premier cycle.
    await wait(350);
    try { sessionResult = await withTimeout(supabase.auth.getSession(), 8000, 'session_check'); }
    catch (error) { console.error('ColiGo session retry timed out', error); showRetry('La restauration de votre session prend trop de temps. Votre session est conservée. Réessayez.'); return null; }
    session = sessionResult.data?.session || null;
  }
  if (!session) {
    location.href = loginPath + '?next=' + encodeURIComponent(location.pathname + location.search);
    return null;
  }

  // Vérification serveur de l'utilisateur. Une panne réseau momentanée ne
  // doit pas effacer la session ni renvoyer l'utilisateur vers la connexion.
  let userResult;
  try { userResult = await withTimeout(supabase.auth.getUser(), 10000, 'user_check'); }
  catch (error) { console.error('ColiGo user check timed out', error); showRetry('La vérification du compte prend trop de temps. Votre session est conservée. Vérifiez Internet puis réessayez.'); return null; }
  if (userResult.error) {
    await wait(700);
    try { userResult = await withTimeout(supabase.auth.getUser(), 10000, 'user_check'); }
    catch (error) { console.error('ColiGo user retry timed out', error); showRetry('Le serveur met trop de temps à répondre. Votre session est conservée. Réessayez avec une connexion stable.'); return null; }
  }
  if (userResult.error) {
    console.error('ColiGo authentication temporarily unavailable', userResult.error);
    showRetry('Votre session est présente sur cet appareil, mais le serveur ne répond pas correctement. Vérifiez Internet puis réessayez. Vous n’avez pas été déconnecté.');
    return null;
  }
  const user = userResult.data?.user || null;
  if (!user) {
    await supabase.auth.signOut();
    location.href = loginPath + '?next=' + encodeURIComponent(location.pathname + location.search);
    return null;
  }

  if (!user.email_confirmed_at) {
    await supabase.auth.signOut();
    location.href = loginPath + '?email=required';
    return null;
  }

  let profileRes, rolesRes, aalRes;
  try {
    [profileRes, rolesRes, aalRes] = await withTimeout(Promise.all([
      supabase.from('profiles').select('id,display_name,suspended_at,suspended_reason').eq('id', user.id).maybeSingle(),
      supabase.from('user_roles').select('role,status').eq('user_id', user.id),
      supabase.auth.mfa.getAuthenticatorAssuranceLevel()
    ]), 12000, 'access_check');
  } catch (error) {
    console.error('ColiGo access checks timed out', error);
    showRetry('La vérification du profil et des autorisations prend trop de temps. Votre session est conservée. Vérifiez Internet puis réessayez.');
    return null;
  }

  // Ne jamais déconnecter un utilisateur à cause d'une erreur réseau ou SQL
  // temporaire pendant la lecture de son profil ou de ses rôles.
  if (profileRes.error || rolesRes.error) {
    console.error('ColiGo access verification temporarily failed', profileRes.error || rolesRes.error);
    showRetry('Nous n’avons pas pu vérifier votre profil ou vos autorisations. Votre session est conservée. Vérifiez Internet puis réessayez.');
    return null;
  }

  const profile = profileRes.data || null;
  const roles = rolesRes.data || [];
  if (!profile) {
    showRetry('Le profil associé à ce compte est introuvable pour le moment. Réessayez dans quelques instants ou contactez le support si le problème continue.');
    return null;
  }

  if (profile.suspended_at) {
    await supabase.auth.signOut();
    location.href = loginPath + '?suspended=1';
    return null;
  }

  const canonicalRole = value => {
    const role=String(value||'').trim().toLowerCase();
    if(['driver','courier','delivery_driver','delivery-driver'].includes(role)) return 'livreur';
    if(['merchant','shop','store','restaurant'].includes(role)) return 'commerce';
    return role;
  };
  const approved = roles.filter(r => r.status === 'approved').map(r => canonicalRole(r.role));
  const aal = aalRes?.data?.currentLevel || null;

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

  const metadata = user.user_metadata || {};
  const rawName = profile.display_name || metadata.first_name || metadata.given_name || metadata.prenom || metadata.full_name || metadata.name || '';
  const firstName = String(rawName).trim().split(/\s+/)[0] || '';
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
