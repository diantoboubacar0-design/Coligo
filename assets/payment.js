/* Paiement ColiGo (Saspay checkout hosted) - frontend local, sans secret.
 * Configure window.COLIGO_SUPABASE_URL + window.COLIGO_SUPABASE_ANON_KEY avant ce script.
 * Le backend (Edge Functions) fait l'init + la verification serveur aupres de Saspay.
 */
(function () {
  const cfg = window.COLIGO_CONFIG || {};
  const SUPABASE_URL = (cfg.SUPABASE_URL || '').replace(/\/$/, '');
  const ANON = cfg.SUPABASE_ANON_KEY || '';
  const FUNCTIONS_BASE = SUPABASE_URL ? `${SUPABASE_URL}/functions/v1` : '';

  const $ = (id) => document.getElementById(id);

  function moneyXof(v) {
    const n = Number(v || 0);
    return n.toLocaleString('fr-FR') + ' FCFA';
  }

  function setMsg(el, text, kind) {
    if (!el) return;
    el.textContent = text;
    el.className = 'pay-msg ' + (kind || '');
  }

  function refFromUrl() {
    return new URLSearchParams(location.search).get('reference') || '';
  }

  function configured() {
    return Boolean(SUPABASE_URL && ANON && FUNCTIONS_BASE);
  }

  async function getAccessToken() {
    try {
      if (window.coligoSupabase?.auth?.getSession) {
        const { data } = await window.coligoSupabase.auth.getSession();
        if (data?.session?.access_token) return data.session.access_token;
      }
    } catch {}
    return ANON;
  }

  async function postFn(name, body) {
    const token = await getAccessToken();
    const res = await fetch(`${FUNCTIONS_BASE}/${name}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
        'apikey': ANON,
      },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.success === false) {
      const msg = data.error || data.message || 'Erreur serveur.';
      throw new Error(msg);
    }
    return data;
  }

  async function getFn(name, params) {
    const u = new URL(`${FUNCTIONS_BASE}/${name}`);
    Object.entries(params || {}).forEach(([k, v]) => u.searchParams.set(k, v));
    const token = await getAccessToken();
    const res = await fetch(u.toString(), {
      headers: { 'Authorization': `Bearer ${token}`, 'apikey': ANON },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.success === false) throw new Error(data.error || 'Erreur serveur.');
    return data;
  }

  // ---- Page checkout ----
  async function initCheckoutPage() {
    const form = $('pay-form');
    if (!form) return;
    const submit = $('pay-submit');
    const msg = $('pay-msg');
    const box = $('pay-breakdown');

    function renderBreakdown(b) {
      if (!box) return;
      if (!b) { box.innerHTML = '<p class="muted" style="font-size:13px">Le détail sera calculé côté serveur avant redirection Saspay.</p>'; return; }
      const src = b.saspay_fee_source === 'saspay_reported' ? 'frais Saspay réels (vérifiés)' : (b.saspay_fee_source === 'fixed_config' ? 'montant fixe configuré' : 'en attente du montant réel Saspay');
      box.innerHTML = `
        <div class="bd-row"><span>Produits</span><strong>${moneyXof(b.product_amount_xof)}</strong></div>
        <div class="bd-row"><span>Livraison</span><strong>${moneyXof(b.delivery_fee_xof)}</strong></div>
        <div class="bd-row"><span>Frais Saspay (total)</span><strong>${moneyXof(b.saspay_fee_total_xof)}</strong></div>
        <div class="bd-row"><span>Part client frais Saspay (${Number(b.fee_split_client_percent ?? 50)}%)</span><strong>${moneyXof(b.saspay_fee_client_xof)}</strong></div>
        <div class="bd-row"><span>Part commerçant frais Saspay (${Number(b.fee_split_merchant_percent ?? 50)}%)</span><strong>${moneyXof(b.saspay_fee_merchant_xof)}</strong></div>
        <div class="bd-row"><span>Commission ColiGo (livraison uniquement, ${Number(b.coligo_commission_percent ?? 20)}%)</span><strong>${moneyXof(b.coligo_commission_amount_xof)}</strong></div>
        <div class="bd-row total"><span>Total à payer par le client</span><strong>${moneyXof(b.client_total_xof ?? b.amount_paid_xof)}</strong></div>
        <p class="muted" style="font-size:12px;margin-top:10px;line-height:1.6">Source frais Saspay: ${src}. La commission ColiGo s'applique uniquement aux frais de livraison, jamais au prix des produits. Aucun frais caché ajouté après validation.</p>`;
    }

    renderBreakdown(null);

    if (!configured()) {
      setMsg(msg, "Configuration manquante: renseignez SUPABASE_URL et SUPABASE_ANON_KEY dans coligo/assets/config.js (la cle Saspay reste cote serveur).", 'err');
      if (submit) submit.disabled = true;
      return;
    }

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const product_amount_xof = Number($('product_amount_xof').value);
      const delivery_fee_xof = Number($('delivery_fee_xof').value || 0);
      const customer_name = $('customer_name').value.trim();
      const customer_email = $('customer_email').value.trim();
      const customer_phone = $('customer_phone').value.trim();
      const description = $('description').value.trim() || 'Commande ColiGo';
      const merchant_space = ($('merchant_space') ? $('merchant_space').value : 'boutique');
      if (!product_amount_xof || product_amount_xof < 100) return setMsg(msg, 'Montant produits minimum: 100 FCFA.', 'err');
      if (delivery_fee_xof < 0) return setMsg(msg, 'Frais de livraison invalides.', 'err');
      if (!customer_name || !customer_email) return setMsg(msg, 'Nom et email requis.', 'err');

      submit.disabled = true;
      setMsg(msg, 'Calcul serveur et initialisation du paiement sécurisé...', 'info');
      try {
        // Endpoint serveur: saspay-init (Edge Function) - calcule la répartition côté serveur
        const out = await postFn('saspay-init', {
          product_amount_xof,
          delivery_fee_xof,
          currency: 'XOF',
          country: 'BF',
          customer_name,
          customer_email,
          customer_phone,
          description,
          order_type: 'commande',
          merchant_space,
        });
        const d = out.data || {};
        if (!d.checkout_url) throw new Error('URL de paiement absente.');
        if (d.breakdown) renderBreakdown(d.breakdown);
        setMsg(msg, `Référence ${d.reference}. Total à payer: ${moneyXof((d.breakdown && (d.breakdown.client_total_xof||d.breakdown.amount_paid_xof)) || 0)}. Redirection vers Saspay...`, 'ok');
        sessionStorage.setItem('coligo_last_reference', d.reference);
        location.href = d.checkout_url;
      } catch (err) {
        setMsg(msg, err.message || 'Initialisation impossible.', 'err');
        submit.disabled = false;
      }
    });
  }
  // ---- Page retour / verification ----
  async function initReturnPage() {
    const box = $('return-box');
    if (!box) return;
    const reference = refFromUrl() || sessionStorage.getItem('coligo_last_reference') || '';
    const refEl = $('return-reference');
    if (refEl) refEl.textContent = reference || '—';

    if (!reference) {
      renderReturn('error', 'Référence manquante.', 'Aucune référence de commande fournie.');
      return;
    }
    if (!configured()) {
      renderReturn('error', 'Configuration manquante.', 'Renseignez SUPABASE_URL et SUPABASE_ANON_KEY dans coligo/assets/config.js.');
      return;
    }

    renderReturn('pending', 'Vérification du paiement...', 'Nous vérifions le statut réel auprès de Saspay. Ne fermez pas cette page.');
    try {
      const out = await getFn('saspay-verify', { reference });
      const d = out.data || {};
      const st = String(d.status || '').toLowerCase();
      if (st === 'paid' || d.paid === true) {
        renderReturn('success', 'Paiement confirmé', `Commande ${reference} payée. Statut vérifié côté serveur auprès de Saspay.`);
      } else if (st === 'failed') {
        renderReturn('failed', 'Paiement échoué', `Commande ${reference} non payée. Aucun débit confirmé.`);
      } else if (st === 'cancelled') {
        renderReturn('cancelled', 'Paiement annulé', `Commande ${reference} annulée.`);
      } else if (st === 'expired') {
        renderReturn('failed', 'Session expirée', `La session de paiement ${reference} a expiré.`);
      } else {
        renderReturn('pending', 'Paiement en attente', `Commande ${reference} en attente de confirmation. Rechargez dans quelques instants.`);
      }
    } catch (err) {
      renderReturn('error', 'Vérification impossible', err.message || 'Erreur de vérification.');
    }
  }

  function renderReturn(kind, title, text) {
    const box = $('return-box');
    if (!box) return;
    const icon = { success: '✓', failed: '!', cancelled: '×', pending: '…', error: '!' }[kind] || '…';
    const cls = { success: 'is-success', failed: 'is-failed', cancelled: 'is-cancelled', pending: 'is-pending', error: 'is-failed' }[kind] || 'is-pending';
    box.innerHTML = `
      <div class="return-icon ${cls}">${icon}</div>
      <p class="eyebrow">Paiement Saspay</p>
      <h1>${title}</h1>
      <p class="sub" style="margin:10px auto 0">${text}</p>
      <p class="return-ref">Référence : <strong id="return-reference">${refFromUrl() || sessionStorage.getItem('coligo_last_reference') || '—'}</strong></p>
      <div class="hero-cta" style="justify-content:center;margin-top:24px">
        <a class="btn btn-primary" href="../index.html">Retour à l'accueil</a>
        <a class="btn btn-outline" href="./index.html">Nouveau paiement</a>
      </div>`;
  }

  document.addEventListener('DOMContentLoaded', function () {
    initCheckoutPage();
    initReturnPage();
  });
})();
