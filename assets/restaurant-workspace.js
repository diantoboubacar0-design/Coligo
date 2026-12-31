/* ColiGo — navigation dédiée à l’espace Restaurant uniquement. */
(function () {
  'use strict';
  if (document.body?.dataset?.merchantSpace !== 'restaurant') return;

  const pages = {
    accueil: { title: 'Tableau de bord', description: 'Vos commandes, votre cuisine et votre activité réelle.', selectors: ['#restaurant-dashboard', '#etablissement'] },
    commandes: { title: 'Commandes', description: 'Consultez et gérez les commandes payées de votre restaurant.', selectors: ['#commandes'] },
    cuisine: { title: 'Cuisine et préparation', description: 'Suivez séparément les commandes à confirmer, en préparation et prêtes.', selectors: ['#restaurant-kitchen'] },
    menus: { title: 'Menus et plats', description: 'Gérez les plats, les prix, les photos et le stock de votre restaurant.', selectors: ['#produits', '#stock'] },
    livreurs: { title: 'Mes livreurs', description: 'Consultez les livreurs ayant une livraison active pour votre restaurant.', selectors: ['#restaurant-couriers'] },
    livraisons: { title: 'Suivi des livraisons', description: 'Suivez les livraisons affectées à votre établissement.', selectors: ['#livraisons', '.space-live-map-panel'] },
    finance: { title: 'Finances et retraits', description: 'Consultez les montants disponibles, les retraits et les crédits réels.', selectors: ['#finance', '#withdrawals', '#earnings-history'] },
    statistiques: { title: 'Statistiques', description: 'Indicateurs calculés à partir des données réelles disponibles.', selectors: ['#restaurant-dashboard', '#finance'] },
    vitrine: { title: 'Vitrine du restaurant', description: 'Consultez les éléments de votre vitrine et de votre catalogue.', selectors: ['#vitrine'] },
    horaires: { title: 'Horaires et disponibilité', description: 'Définissez quand votre restaurant accepte les commandes.', selectors: ['#availability'] },
    messages: { title: 'Messages', description: 'Échangez avec vos clients via la messagerie ColiGo.', selectors: ['#coligo-chat'] },
    notifications: { title: 'Notifications', description: 'Retrouvez les alertes de vos commandes, messages et livraisons.', selectors: ['#coligo-notifications'] },
    profil: { title: 'Établissement et profil', description: 'Consultez les informations et la validation de votre établissement.', selectors: ['#etablissement', '#merchant-profile'] }
  };

  const main = document.querySelector('.admin-main');
  if (!main) return;
  const params = new URLSearchParams(location.search);
  let page = params.get('page') || 'accueil';
  // workspace-pages.js normalise certains libellés partagés avant ce script dédié.
  if (page === 'produits') page = 'menus';
  if (page === 'messagerie') page = 'messages';
  // workspace-pages.js utilise « disponibilite » ; la navigation Restaurant utilise « horaires ».
  if (page === 'disponibilite') page = 'horaires';
  // Le menu partagé peut convertir « Finances et retraits » en page=retraits.
  // Dans l’espace Restaurant, les deux routes ouvrent la même page complète.
  if (page === 'retraits') page = 'finance';
  if (!Object.prototype.hasOwnProperty.call(pages, page)) page = 'accueil';

  const allSelectors = [...new Set(Object.values(pages).flatMap(item => item.selectors))];
  const allBlocks = new Set();
  allSelectors.forEach(selector => main.querySelectorAll(selector).forEach(el => allBlocks.add(el)));
  allBlocks.forEach(el => { el.dataset.workspaceHidden = 'true'; });
  pages[page].selectors.forEach(selector => main.querySelectorAll(selector).forEach(el => {
    el.dataset.workspaceHidden = 'false';
    const grid = el.closest('.panel-grid');
    if (grid) grid.dataset.workspaceHidden = 'false';
  }));

  const heading = main.querySelector('.admin-top h1');
  const description = main.querySelector('.admin-top > div > p.muted');
  if (heading) heading.textContent = pages[page].title;
  if (description) description.textContent = pages[page].description;
  document.title = pages[page].title + ' - ColiGo Restaurant';
  document.documentElement.dataset.workspacePage = page;

  document.querySelectorAll('.sidebar a.side-link').forEach(link => {
    const href = link.getAttribute('href') || '';
    const match = href.match(/[?&]page=([^&]+)/);
    if (!match) return;
    let key = decodeURIComponent(match[1]);
    if (key === 'retraits') {
      key = 'finance';
      link.setAttribute('href', '?page=finance');
    }
    if (key === 'disponibilite') {
      key = 'horaires';
      link.setAttribute('href', '?page=horaires');
    }
    link.classList.toggle('active', key === page);
    if (key === page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current', 'page');
  });

  // Les éléments communs restent visibles uniquement sur l’accueil.
  main.querySelectorAll('.admin-top-actions').forEach(el => { el.dataset.workspaceHidden = 'true'; });
  main.querySelectorAll('footer.admin-footer').forEach(el => { el.dataset.workspaceHidden = 'true'; });
})();