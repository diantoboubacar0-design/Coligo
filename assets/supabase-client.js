import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
const cfg = window.COLIGO_CONFIG || {};
export const supabase = createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
});

// One authenticated Realtime channel for workspace updates. Postgres RLS remains
// the authority: clients receive only rows they are already allowed to read.
const COLIGO_REALTIME_TABLES = ["driver_profiles","user_roles","establishments","products","product_stock_movements","orders","delivery_requests","delivery_request_offers","delivery_missions","delivery_mission_events","user_notifications","coligo_conversations","coligo_messages","merchant_wallets","merchant_wallet_transactions","withdrawal_requests","driver_wallets","driver_wallet_transactions","driver_withdrawal_requests"];
let coligoRealtimeChannel = null;
let coligoRealtimeRetry = null;
let coligoRealtimeConnected = false;
let coligoRealtimeHasSession = false;
function emitColigoRealtimeStatus(status) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('coligo:realtime-status', { detail: { status } }));
}
function scheduleColigoRealtimeReconnect() {
  if (!coligoRealtimeHasSession || coligoRealtimeRetry || typeof document === 'undefined' || document.visibilityState === 'hidden') return;
  coligoRealtimeRetry = window.setTimeout(() => {
    coligoRealtimeRetry = null;
    connectColigoRealtime();
  }, 3000);
}
function connectColigoRealtime() {
  if (coligoRealtimeChannel || typeof window === 'undefined') return;
  let channel = supabase.channel('coligo-workspace-live');
  for (const table of COLIGO_REALTIME_TABLES) {
    channel = channel.on('postgres_changes', { event: '*', schema: 'public', table }, payload => {
      window.dispatchEvent(new CustomEvent('coligo:db-change', {
        detail: { table, eventType: payload.eventType, commitTimestamp: payload.commit_timestamp || null }
      }));
    });
  }
  coligoRealtimeChannel = channel.subscribe(status => {
    coligoRealtimeConnected = status === 'SUBSCRIBED';
    emitColigoRealtimeStatus(status);
    if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
      coligoRealtimeChannel = null;
      scheduleColigoRealtimeReconnect();
    }
  });
}
supabase.auth.onAuthStateChange((event, session) => {
  if (session) {
    coligoRealtimeHasSession = true;
    if (typeof window !== 'undefined') window.setTimeout(connectColigoRealtime, 0);
  } else if (event === 'SIGNED_OUT') {
    coligoRealtimeHasSession = false;
    const oldChannel = coligoRealtimeChannel;
    coligoRealtimeChannel = null;
    coligoRealtimeConnected = false;
    if (oldChannel) supabase.removeChannel(oldChannel);
    if (coligoRealtimeRetry) window.clearTimeout(coligoRealtimeRetry);
    coligoRealtimeRetry = null;
    emitColigoRealtimeStatus('SIGNED_OUT');
  }
});
supabase.auth.getSession().then(({ data }) => {
  coligoRealtimeHasSession = !!data?.session;
  if (coligoRealtimeHasSession) connectColigoRealtime();
}).catch(error => console.warn('ColiGo Realtime session check:', error));
if (typeof document !== 'undefined') {
  window.setInterval(() => {
    if (coligoRealtimeHasSession && !coligoRealtimeConnected && document.visibilityState === 'visible') {
      window.dispatchEvent(new Event('coligo:live-fallback'));
    }
  }, 5000);
  document.addEventListener('visibilitychange', () => {
    if (coligoRealtimeHasSession && document.visibilityState === 'visible' && !coligoRealtimeChannel) scheduleColigoRealtimeReconnect();
  });
}

export function q(id){ return document.getElementById(id); }
export function setMsg(el, text, kind){ if(!el) return; el.textContent=text||''; el.className='pay-msg '+(kind||''); }
export async function getProfile(){
  const { data: { user } } = await supabase.auth.getUser();
  if(!user) return { user:null, profile:null, roles:[] };
  const [{ data: profile }, { data: roles }] = await Promise.all([
    supabase.from('profiles').select('id,display_name,suspended_at,suspended_reason').eq('id', user.id).maybeSingle(),
    supabase.from('user_roles').select('role,status,requested_establishment_kind').eq('user_id', user.id)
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
