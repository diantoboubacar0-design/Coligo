import { supabase } from './supabase-client.js';
import { guardPage } from './guard.js';

const $ = (id) => document.getElementById(id);
const money = (value) => Number(value || 0).toLocaleString('fr-FR') + ' FCFA';
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const paidStatuses = ['paid','confirmed','preparing','ready','delivering','delivered'];
const activeStatuses = ['paid','confirmed','preparing','ready','delivering'];
const statusLabels = {
  paid: 'À confirmer', confirmed: 'Confirmée', preparing: 'En préparation',
  ready: 'Prête', delivering: 'En livraison', delivered: 'Livrée',
  cancelled: 'Annulée', payment_failed: 'Paiement échoué', pending_payment: 'Paiement en attente'
};
let establishment = null;
let orders = [];
let courierRefreshBusy = false;

function message(id, value, error = false) {
  const node = $(id);
  if (!node) return;
  node.textContent = value || '';
  node.dataset.error = error ? 'true' : 'false';
}

function setRestaurantOpenState(label, buttonText, disabled = false) {
  const labelNode = $('restaurant-open-label');
  const button = $('restaurant-open-toggle');
  if (labelNode) labelNode.textContent = label;
  if (button) {
    button.textContent = buttonText;
    button.disabled = disabled;
    button.classList.toggle('btn-primary', buttonText === 'Fermer le restaurant');
    button.classList.toggle('btn-outline', buttonText === 'Ouvrir le restaurant');
  }
}

async function loadEstablishment() {
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) throw authError || new Error('Session non disponible. Reconnectez-vous.');
  const { data, error } = await supabase.from('establishments')
    .select('id,name,kind,status,is_available,hours_enabled,opening_hours')
    .eq('owner_user_id', user.id).eq('kind', 'restaurant')
    .order('created_at', { ascending: false }).limit(1);
  if (error) throw error;
  establishment = data?.[0] || null;
  if (!establishment) {
    setRestaurantOpenState('Aucun restaurant lié à ce compte.', 'Indisponible', true);
    message('restaurant-dashboard-message', 'Créez votre établissement Restaurant et faites-le approuver pour activer la gestion.', true);
    return false;
  }
  const title = $('restaurant-welcome-title');
  if (title) title.textContent = establishment.name || 'Votre restaurant';
  if (establishment.status !== 'approved') {
    setRestaurantOpenState('Établissement non approuvé', 'Modification bloquée', true);
    message('restaurant-dashboard-message', 'Votre établissement doit être approuvé avant de recevoir des commandes.', true);
    return false;
  }
  updateOpenLabel();
  return true;
}

function isWithinOpeningHours() {
  if (!establishment || !establishment.hours_enabled) return establishment?.is_available !== false;
  const now = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Ouagadougou', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
  const parts = Object.fromEntries(now.map(part => [part.type, part.value]));
  const days = { Mon: 'mon', Tue: 'tue', Wed: 'wed', Thu: 'thu', Fri: 'fri', Sat: 'sat', Sun: 'sun' };
  const day = days[parts.weekday];
  const minutes = Number(parts.hour) * 60 + Number(parts.minute);
  const slots = establishment.opening_hours?.[day] || [];
  return establishment.is_available !== false && slots.some(slot => {
    const [openHour, openMinute] = String(slot.open || '').split(':').map(Number);
    const [closeHour, closeMinute] = String(slot.close || '').split(':').map(Number);
    const open = openHour * 60 + openMinute;
    const close = closeHour * 60 + closeMinute;
    return Number.isFinite(open) && Number.isFinite(close) && minutes >= open && minutes < close;
  });
}

function updateOpenLabel(acceptingNow = null) {
  if (!establishment) return;
  const available = establishment.is_available !== false;
  const state = acceptingNow === null ? isWithinOpeningHours() : Boolean(acceptingNow);
  const text = state ? 'Ouvert aux commandes' : 'Fermé aux commandes';
  setRestaurantOpenState(text, available ? 'Fermer le restaurant' : 'Ouvrir le restaurant', false);
  const subtitle = $('restaurant-welcome-subtitle');
  if (subtitle) subtitle.textContent = state
    ? 'Votre restaurant accepte les nouvelles commandes selon ses horaires.'
    : 'Votre restaurant ne reçoit pas de nouvelles commandes.';
}

async function toggleRestaurantAvailability() {
  if (!establishment || establishment.status !== 'approved') return;
  const button = $('restaurant-open-toggle');
  const next = establishment.is_available === false;
  button.disabled = true;
  button.textContent = 'Enregistrement…';
  try {
    const { data, error } = await supabase.rpc('merchant_update_establishment_availability', {
      p_establishment_id: establishment.id,
      p_is_available: next,
      p_hours_enabled: Boolean(establishment.hours_enabled),
      p_opening_hours: establishment.opening_hours || {}
    });
    if (error) throw error;
    establishment = { ...establishment, is_available: data.is_available, hours_enabled: data.hours_enabled, opening_hours: data.opening_hours };
    updateOpenLabel(data.accepting_orders_now);
    message('restaurant-dashboard-message', data.accepting_orders_now
      ? 'Votre restaurant est maintenant ouvert aux commandes.'
      : 'Disponibilité enregistrée. Les horaires configurés peuvent encore empêcher les commandes à cette heure.');
  } catch (error) {
    message('restaurant-dashboard-message', error.message || 'Impossible de modifier la disponibilité.', true);
    updateOpenLabel();
  } finally {
    button.disabled = false;
  }
}

async function loadOrders() {
  if (!establishment) return [];
  const { data, error } = await supabase.from('orders')
    .select('id,reference,status,product_total_xof,delivery_fee_xof,payment_reference,created_at,paid_at')
    .eq('establishment_id', establishment.id)
    .order('created_at', { ascending: false }).limit(100);
  if (error) throw error;
  const rows = data || [];
  const ids = rows.map(order => order.id);
  let itemsByOrder = new Map();
  if (ids.length) {
    const { data: itemRows, error: itemError } = await supabase.from('order_items')
      .select('order_id,name_snapshot,qty,unit_price_xof,line_total_xof')
      .in('order_id', ids);
    if (itemError) throw itemError;
    for (const item of itemRows || []) {
      if (!itemsByOrder.has(item.order_id)) itemsByOrder.set(item.order_id, []);
      itemsByOrder.get(item.order_id).push(item);
    }
  }
  orders = rows.map(order => ({ ...order, items: itemsByOrder.get(order.id) || [] }));
  return orders;
}

async function loadDashboard() {
  if (!establishment) return;
  const rows = await loadOrders();
  const paid = rows.filter(order => paidStatuses.includes(order.status));
  const active = rows.filter(order => activeStatuses.includes(order.status));
  const gross = paid.reduce((sum, order) => sum + Number(order.product_total_xof || 0), 0);
  if ($('k-orders')) $('k-orders').textContent = String(rows.length);
  if ($('k-active')) $('k-active').textContent = String(active.length);
  if ($('k-gross')) $('k-gross').textContent = money(gross);

  const { data: wallet, error: walletError } = await supabase.from('merchant_wallets')
    .select('available_xof,currency').eq('owner_user_id', (await supabase.auth.getUser()).data.user.id)
    .eq('merchant_space', 'restaurant').maybeSingle();
  if ($('k-net')) $('k-net').textContent = walletError ? '—' : wallet ? money(wallet.available_xof) : '0 FCFA';
  if (walletError && $('k-net')) $('k-net').title = 'Solde indisponible : ' + walletError.message;
}

function nextKitchenAction(status) {
  if (status === 'paid') return ['confirmed', 'Confirmer'];
  if (status === 'confirmed') return ['preparing', 'Démarrer la préparation'];
  if (status === 'preparing') return ['ready', 'Marquer prête'];
  return null;
}

function kitchenCard(order) {
  const action = nextKitchenAction(order.status);
  return `<article class="restaurant-kitchen-card">
    <div class="restaurant-kitchen-card-head"><strong>Commande #${esc(order.reference || String(order.id).slice(0, 8))}</strong><span class="restaurant-status-pill">${esc(statusLabels[order.status] || order.status)}</span></div>
    <p>Reçue le ${esc(new Date(order.created_at).toLocaleString('fr-FR'))}</p>
    <ul class="restaurant-kitchen-items">${(order.items || []).map(item => `<li><span>${esc(item.name_snapshot)}</span><strong>× ${Number(item.qty || 0)}</strong></li>`).join('') || '<li>Détail des plats indisponible</li>'}</ul>
    <div class="restaurant-kitchen-total">${money(order.product_total_xof)}</div>
    ${action ? `<button class="btn btn-primary btn-sm" type="button" data-kitchen-order="${esc(order.id)}" data-kitchen-status="${action[0]}">${action[1]}</button>` : ''}
  </article>`;
}

function renderKitchen() {
  const groups = [
    ['restaurant-kitchen-paid', orders.filter(order => order.status === 'paid')],
    ['restaurant-kitchen-confirmed', orders.filter(order => order.status === 'confirmed')],
    ['restaurant-kitchen-preparing', orders.filter(order => order.status === 'preparing')],
    ['restaurant-kitchen-ready', orders.filter(order => order.status === 'ready')]
  ];
  for (const [id, rows] of groups) {
    const node = $(id);
    if (!node) continue;
    node.innerHTML = rows.length ? rows.map(kitchenCard).join('') : '<p class="restaurant-empty">Aucune commande dans cette étape.</p>';
  }
}

async function updateKitchenOrder(orderId, status) {
  const button = document.querySelector('[data-kitchen-order="' + CSS.escape(orderId) + '"]');
  if (button) button.disabled = true;
  message('restaurant-kitchen-message', 'Mise à jour de la commande…');
  try {
    const { error } = await supabase.rpc('merchant_set_order_status', {
      p_order_id: orderId, p_status: status, p_reason: null
    });
    if (error) throw error;
    await loadOrders();
    renderKitchen();
    await loadDashboard();
    message('restaurant-kitchen-message', 'Statut de la commande mis à jour.');
  } catch (error) {
    message('restaurant-kitchen-message', error.message || 'Mise à jour impossible.', true);
    if (button) button.disabled = false;
  }
}

async function refreshKitchen() {
  try {
    await loadOrders();
    renderKitchen();
    message('restaurant-kitchen-message', '');
  } catch (error) {
    message('restaurant-kitchen-message', error.message || 'Chargement des commandes impossible.', true);
  }
}

async function loadRestaurantCouriers() {
  if (courierRefreshBusy || !establishment) return;
  courierRefreshBusy = true;
  const root = $('restaurant-couriers-list');
  if (root) root.innerHTML = '<p class="muted">Actualisation de votre équipe…</p>';
  try {
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) throw authError || new Error('Session non disponible.');
    // driver_profiles.company_user_id rattache plusieurs livreurs privés au même propriétaire.
    // La requête est limitée au compte du restaurant connecté et au type privé.
    const { data, error } = await supabase.from('driver_profiles')
      .select('user_id,status,zone,vehicle_type,created_at,updated_at')
      .eq('company_user_id', user.id)
      .eq('driver_type', 'private')
      .order('created_at', { ascending: true });
    if (error) throw error;
    const rows = data || [];
    const ids = rows.map(row => row.user_id);
    let names = new Map();
    if (ids.length) {
      const { data: profiles, error: profileError } = await supabase.from('profiles')
        .select('id,display_name,avatar_path')
        .in('id', ids);
      if (profileError) throw profileError;
      for (const profile of profiles || []) names.set(profile.id, profile);
    }
    const count = (status) => rows.filter(row => row.status === status).length;
    if ($('restaurant-couriers-total')) $('restaurant-couriers-total').textContent = String(rows.length);
    if ($('restaurant-couriers-approved')) $('restaurant-couriers-approved').textContent = String(count('approved'));
    if ($('restaurant-couriers-pending')) $('restaurant-couriers-pending').textContent = String(count('pending'));
    if (!root) return;
    if (!rows.length) {
      root.innerHTML = '<div class="restaurant-empty">Aucun livreur privé n’est encore rattaché à votre restaurant. Vous pouvez en accueillir 5 ou plus, sans limite fixe.</div>';
      return;
    }
    const labels = { approved: 'Validé · peut recevoir des missions', pending: 'En attente de validation', rejected: 'Refusé', suspended: 'Suspendu' };
    root.innerHTML = rows.map((row, index) => {
      const profile = names.get(row.user_id);
      const name = profile?.display_name?.trim() || 'Livreur ColiGo';
      const state = labels[row.status] || row.status || 'Statut inconnu';
      const tone = row.status === 'approved' ? 'ok' : (row.status === 'rejected' || row.status === 'suspended' ? 'bad' : 'warn');
      return `<article class="restaurant-courier-row">
        <span class="restaurant-courier-icon">${index + 1}</span>
        <div style="min-width:0;flex:1"><strong>${esc(name)}</strong><p>${esc(row.zone || 'Zone non renseignée')} · ${esc(row.vehicle_type || 'Véhicule non renseigné')}</p></div>
        <span class="pill ${tone}">${esc(state)}</span>
      </article>`;
    }).join('');
  } catch (error) {
    if (root) root.innerHTML = '<p class="restaurant-empty">Impossible de charger l’équipe : ' + esc(error.message || 'erreur de chargement') + '.</p>';
  } finally {
    courierRefreshBusy = false;
  }
}

async function start() {
  if (!document.body?.matches('[data-merchant-space="restaurant"]')) return;
  const page = new URLSearchParams(location.search).get('page') || 'accueil';
  const guard = await guardPage({ loginPath: '../connexion/', rolesAllowed: ['commerce','admin'], requireApprovedRole: true });
  if (!guard) return;
  try {
    const found = await loadEstablishment();
    if (!found) return;
    if (page === 'accueil' || page === 'statistiques') await loadDashboard();
    if (page === 'cuisine') {
      await refreshKitchen();
      $('restaurant-kitchen-refresh')?.addEventListener('click', refreshKitchen);
      $('restaurant-kitchen')?.addEventListener('click', event => {
        const button = event.target.closest('[data-kitchen-order]');
        if (button) updateKitchenOrder(button.dataset.kitchenOrder, button.dataset.kitchenStatus);
      });
    }
    if (page === 'livreurs') {
      await loadRestaurantCouriers();
      $('restaurant-couriers-refresh')?.addEventListener('click', loadRestaurantCouriers);
    }
    if (page === 'accueil') $('restaurant-open-toggle')?.addEventListener('click', toggleRestaurantAvailability);
  } catch (error) {
    message('restaurant-dashboard-message', error.message || 'Impossible de charger le tableau de bord.', true);
    message('restaurant-kitchen-message', error.message || 'Impossible de charger la cuisine.', true);
  }
}

start().catch(error => {
  console.error('ColiGo restaurant operations:', error);
  message('restaurant-dashboard-message', error.message || 'Erreur de chargement.', true);
});
