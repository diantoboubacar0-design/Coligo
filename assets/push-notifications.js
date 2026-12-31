import { supabase } from './supabase-client.js';

const firebaseConfig = {
  apiKey: "AIzaSyCeFGaIbYsXxqjCAJZsUNlc-oPf-ynbcyI",
  authDomain: "coligo-6f541.firebaseapp.com",
  projectId: "coligo-6f541",
  storageBucket: "coligo-6f541.firebasestorage.app",
  messagingSenderId: "175843413521",
  appId: "1:175843413521:web:c7cffec5d4677a73b26bb0"
};
const VAPID_KEY = "BNJSdYYCiwc2H9eskCPN_SeBZZjq08X930sNCrD-2Oz9FvxoWJ_WNHwmBbgYZ_dCPVdRdXKe9gUEL3ID1QRcFrQ";
let firebasePromise;
let lastUserId = null;

async function firebaseMessaging() {
  if (!firebasePromise) {
    firebasePromise = (async () => {
      const [{ initializeApp, getApps, getApp }, { getMessaging, getToken, isSupported }] = await Promise.all([
        import('https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js'),
        import('https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging.js')
      ]);
      if (!await isSupported()) throw new Error('Ce navigateur ne prend pas en charge les notifications push Firebase.');
      const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
      return { messaging: getMessaging(app), getToken };
    })();
  }
  return firebasePromise;
}

async function registerDevicePush() {
  if (!('serviceWorker' in navigator) || !('Notification' in window)) {
    throw new Error('Les notifications push ne sont pas prises en charge par ce navigateur.');
  }
  const { data: { user }, error: userError } = await supabase.auth.getUser();
  if (userError) throw userError;
  if (!user) throw new Error('Connectez-vous à ColiGo avant d’activer les notifications.');
  lastUserId = user.id;

  const permission = Notification.permission === 'granted'
    ? 'granted'
    : await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Autorisation refusée. Autorisez les notifications dans les paramètres du navigateur.');

  const workerUrl = new URL('../firebase-messaging-sw.js', import.meta.url);
  const scope = new URL('../', import.meta.url).pathname;
  const registration = await navigator.serviceWorker.register(workerUrl, { scope, updateViaCache: 'none' });
  const { messaging, getToken } = await firebaseMessaging();
  const token = await getToken(messaging, { vapidKey: VAPID_KEY, serviceWorkerRegistration: registration });
  if (!token) throw new Error('Firebase n’a pas fourni de jeton pour cet appareil.');

  const { error } = await supabase.from('user_push_tokens').upsert({
    user_id: user.id,
    token,
    platform: 'web',
    user_agent: navigator.userAgent.slice(0, 500),
    updated_at: new Date().toISOString(),
    last_seen_at: new Date().toISOString(),
    disabled_at: null
  }, { onConflict: 'token' });
  if (error) throw error;
  return true;
}

supabase.auth.onAuthStateChange((event) => {
  if (event === 'SIGNED_OUT' && lastUserId) {
    const oldUserId = lastUserId;
    lastUserId = null;
    void supabase.from('user_push_tokens').delete().eq('user_id', oldUserId);
  }
});

export async function enableColigoPush() {
  return registerDevicePush();
}

export async function registerColigoPushIfAllowed() {
  if (typeof window === 'undefined' || !('Notification' in window) || Notification.permission !== 'granted') return false;
  try {
    return await registerDevicePush();
  } catch (error) {
    console.warn('ColiGo push registration:', error?.message || error);
    return false;
  }
}
