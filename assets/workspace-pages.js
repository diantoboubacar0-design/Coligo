/* ColiGo — dedicated pages inside each workspace. */
(function () {
  'use strict';
  const params = new URLSearchParams(location.search);
  const path = location.pathname;
  const isClient = document.body.classList.contains('client-space');
  const merchant = document.body.dataset.merchantSpace || '';
  const isDriver = /\/livreur\//.test(path);
  const kind = isClient ? 'client' : merchant ? 'merchant' : isDriver ? 'driver' : '';
  if (!kind) return;

  const maps = {
    client: {
      accueil: ['.admin-main > .kpi-grid'],
      gps: ['#available-couriers-map'],
      acheter: ['#nouvelle'],
      panier: ['#panier'],
      envoi: ['#envoi-personnel'],
      commandes: ['#historique'],
      suivi: ['#suivi-livraison'],
      negociation: ['#negociation-livraison'],
      messagerie: ['#coligo-chat'],
      notifications: ['#notifications-client'],
      paiement: ['#paiement-client'],
      securite: ['#securite']
    },
    merchant: {
      accueil: ['.merchant-dashboard-grid'],
      gps: ['.space-live-map-panel'],
      commandes: ['#commandes'],
      produits: ['#produits', '#stock'],
      livraisons: ['#livraisons'],
      finance: ['#finance'],
      retraits: ['#withdrawals', '#earnings-history'],
      vitrine: ['#vitrine'],
      disponibilite: ['#availability'],
      profil: ['#etablissement', '#merchant-profile'],
      messagerie: ['#coligo-chat']
    },
    driver: {
      accueil: ['.admin-main > .kpi-grid'],
      profil: ['#driver-profile-completion'],
      gps: ['#driver-public-gps', '.space-live-map-panel', '#mission-progress-panel'],
      missions: ['#missions', '#mission-negotiation-panel', '#mission-progress-panel'],
      suivi: ['#mission-progress-panel'],
      messagerie: ['#coligo-chat'],
      retraits: ['#retraits'],
      notifications: ['#notifications-driver'],
      negociation: ['#mission-detail']
    }
  };
  const labels = {
    accueil:'Accueil', gps:'GPS et carte', acheter:'Acheter', panier:'Mon panier', envoi:'Envoyer un colis',
    commandes:'Commandes', suivi:'Suivi', negociation:'Négociation', messagerie:'Messagerie',
    notifications:'Notifications', paiement:'Paiement', securite:'Sécurité',
    produits:'Produits / Menu', livraisons:'Livraisons', finance:'Finance', retraits:'Retraits',
    vitrine:'Vitrine', disponibilite:'Disponibilité et horaires', profil:'Mon profil',
    missions:'Missions'
  };
  const routes = maps[kind];
  // L’espace Restaurant utilise « horaires » comme route canonique, sans changer Boutique.
  if (merchant === 'restaurant') {
    routes.horaires = routes.disponibilite;
    delete routes.disponibilite;
    labels.horaires = labels.disponibilite;
    delete labels.disponibilite;
  }
  const valid = Object.keys(routes);
  let page = params.get('page') || 'accueil';
  if (!valid.includes(page)) page = 'accueil';
  document.documentElement.dataset.workspacePage = page;

  const main = document.querySelector('.admin-main');
  if (!main) return;
  const blocks = new Set();
  Object.values(routes).flat().forEach(selector => {
    main.querySelectorAll(selector).forEach(el => blocks.add(el));
  });
  main.querySelectorAll('.admin-top').forEach(el => blocks.add(el));
  main.querySelectorAll('footer.admin-footer').forEach(el => blocks.add(el));
  main.querySelectorAll('.client-shortcuts').forEach(el => blocks.add(el));
  blocks.forEach(el => {
    const selectorPage = Object.keys(routes).find(key =>
      routes[key].some(selector => el.matches(selector) || el.matches(selector + ' *'))
    );
    const keep = el.classList.contains('admin-top') || el.matches('footer.admin-footer')
      ? true
      : el.classList.contains('client-shortcuts') ? false
      : selectorPage === page;
    el.dataset.workspaceHidden = keep ? 'false' : 'true';
  });
  // Hide empty grid wrappers left behind when their panels belong to other pages.
  main.querySelectorAll('.panel-grid').forEach(grid => {
    const visible = [...grid.querySelectorAll('.panel, .snap-map-panel')]
      .some(el => el.dataset.workspaceHidden !== 'true');
    grid.dataset.workspaceHidden = visible ? 'false' : 'true';
  });
  main.querySelectorAll('.admin-top-actions').forEach(el => { el.dataset.workspaceHidden = 'true'; });
  main.querySelectorAll('footer.admin-footer').forEach(el => { el.dataset.workspaceHidden = 'true'; });
  const headerDescription = main.querySelector('.admin-top > div > p.muted');
  if (headerDescription) headerDescription.textContent = page === 'accueil' ? 'Vue d’ensemble de votre activité.' : 'Contenu dédié : ' + (labels[page] || 'votre espace') + '.';
  const heading = main.querySelector('.admin-top h1');
  if (heading) {
    if (isClient) heading.textContent = page === 'accueil' ? 'Bonjour [Prénom]' : labels[page];
    else heading.textContent = labels[page] || heading.textContent;
  }
  document.title = (labels[page] || 'Mon espace') + ' - ColiGo';

  const nav = document.querySelector('.sidebar nav, .sidebar .side-group');
  if (nav) {
    nav.querySelectorAll('a.side-link').forEach(link => {
      const href = link.getAttribute('href') || '';
      const anchor = href.startsWith('#') ? href.slice(1) : '';
      let target = null;
      for (const [key, selectors] of Object.entries(routes)) {
        if (selectors.some(selector => selector === '#' + anchor)) target = key;
      }
      const text = (link.textContent || '').trim().toLowerCase();
      if (!target) {
        if (/^accueil$|^tableau de bord$/.test(text)) target = 'accueil';
        else if (/carte gps|ma carte gps|gps/.test(text)) target = 'gps';
        else if (/panier/.test(text)) target = 'panier';
        else if (/acheter|produits|menu/.test(text)) target = isClient ? 'acheter' : 'produits';
        else if (/commandes/.test(text)) target = 'commandes';
        else if (/suivi/.test(text)) target = 'suivi';
        else if (/missions/.test(text)) target = 'missions';
        else if (/retraits|gains/.test(text)) target = 'retraits';
        else if (/livraisons/.test(text)) target = 'livraisons';
        else if (/finance/.test(text)) target = 'finance';
        else if (/vitrine/.test(text)) target = 'vitrine';
        else if (/disponibilité|horaires/.test(text)) target = merchant === 'restaurant' ? 'horaires' : 'disponibilite';
        else if (/profil|établissement/.test(text)) target = 'profil';
        else if (/notifications/.test(text)) target = 'notifications';
        else if (/messagerie|messages/.test(text)) target = 'messagerie';
        else if (/négociation/.test(text)) target = 'negociation';
        else if (/paiement/.test(text)) target = 'paiement';
        else if (/sécurité/.test(text)) target = 'securite';
        else if (/envoyer/.test(text)) target = 'envoi';
      }
      if (target && routes[target]) {
        link.href = '?page=' + target;
        link.classList.toggle('active', target === page);
        if (target === page) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
      }
    });
  }
  const style = document.createElement('style');
  style.textContent = '[data-workspace-hidden="true"]{display:none!important} .admin-main>.panel-grid[data-workspace-hidden="true"]{display:none!important}' + (kind === 'driver' && page === 'gps' ? ' .admin-main:has(.space-live-map-panel[data-workspace-hidden="false"]) {display:grid;grid-template-columns:minmax(0,1.45fr) minmax(320px,.85fr);gap:16px;align-items:start} .admin-main:has(.space-live-map-panel[data-workspace-hidden="false"])>.admin-top,.admin-main:has(.space-live-map-panel[data-workspace-hidden="false"])>footer{grid-column:1/-1} .admin-main:has(.space-live-map-panel[data-workspace-hidden="false"])>.space-live-map-panel{grid-column:1;grid-row:2 / span 2;margin:0!important;min-width:0} .admin-main:has(.space-live-map-panel[data-workspace-hidden="false"])>#mission-progress-panel{grid-column:2;grid-row:2 / span 2;margin:0!important;min-width:0} @media(max-width:900px){.admin-main:has(.space-live-map-panel[data-workspace-hidden="false"]){display:flex;flex-direction:column}.admin-main:has(.space-live-map-panel[data-workspace-hidden="false"])>.space-live-map-panel,.admin-main:has(.space-live-map-panel[data-workspace-hidden="false"])>#mission-progress-panel{width:100%;box-sizing:border-box}}' : '');
  document.head.append(style);
  if (kind === 'driver' && page === 'gps') {
    const progressPanel = main.querySelector('#mission-progress-panel');
    if (progressPanel) {
      progressPanel.classList.add('driver-gps-actions-overlay');
      const progressHeading = progressPanel.querySelector('.panel-h');
      if (progressHeading && !progressPanel.querySelector('#driver-progress-msg')) {
        const message = document.createElement('p');
        message.id = 'driver-progress-msg';
        message.className = 'muted';
        message.setAttribute('role', 'status');
        message.setAttribute('aria-live', 'polite');
        progressHeading.insertAdjacentElement('afterend', message);
      }
    }
    const driverGpsStyle = document.createElement('style');
    driverGpsStyle.textContent = `
      @media (max-width: 900px) {
        html[data-workspace-page="gps"] body.admin-body .admin-main #mission-progress-panel.driver-gps-actions-overlay {
          position: fixed !important;
          z-index: 850 !important;
          right: 10px !important;
          bottom: calc(10px + env(safe-area-inset-bottom)) !important;
          width: min(320px, calc(100vw - 20px)) !important;
          max-height: min(54vh, 470px) !important;
          overflow: auto !important;
          margin: 0 !important;
          padding: 13px !important;
          border: 1px solid #dbe3ed !important;
          border-radius: 16px !important;
          background: rgba(255,255,255,.98) !important;
          box-shadow: 0 14px 38px rgba(11,18,32,.24) !important;
          overscroll-behavior: contain;
        }
        html[data-workspace-page="gps"] #mission-progress-panel .panel-h {
          position: sticky;
          top: -13px;
          z-index: 2;
          padding: 4px 0 9px;
          background: #fff;
        }
        html[data-workspace-page="gps"] #mission-progress-panel #active-missions-box {
          font-size: 12px;
        }
        html[data-workspace-page="gps"] #mission-progress-panel [data-advance],
        html[data-workspace-page="gps"] #mission-progress-panel [data-arrive-pickup],
        html[data-workspace-page="gps"] #mission-progress-panel [data-verify-proof] {
          min-height: 48px !important;
          width: 100%;
          touch-action: manipulation;
        }
      }
    `;
    document.head.append(driverGpsStyle);
  }
})();
