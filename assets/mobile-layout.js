/* Detect a phone/tablet's physical screen even when Android Chrome requests a desktop site. */
(function () {
  try {
    var screenInfo = window.screen || {};
    var width = Number(screenInfo.width) || 0;
    var height = Number(screenInfo.height) || 0;
    var touchPointer = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    var mobileUA = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
    var compactHardware = (width > 0 && width <= 900) || (width > 0 && height > 0 && Math.min(width, height) <= 600);
    if (mobileUA || compactHardware || touchPointer) {
      document.documentElement.classList.add('coligo-mobile-device');
    }
  } catch (_) {}
})();

/* Add a compact, touch-friendly bottom navigation to workspaces that do not
   already provide one. Existing client and courier navigation is preserved. */
(function () {
  function addWorkspaceNavigation() {
    var root = document.documentElement;
    if (!root.classList.contains('coligo-mobile-device')) return;
    if (document.querySelector('.admin-mobile-bottom-nav')) return;
    var side = document.querySelector('.sidebar .side-group');
    if (!side) return;
    var links = Array.prototype.slice.call(side.querySelectorAll('a.side-link[href]'))
      .filter(function (a) { return a.getAttribute('href') && a.getAttribute('href') !== '#'; });
    if (!links.length) return;
    var isClient = location.pathname.indexOf('/client') !== -1;
    var selected = isClient
      ? [
          { href: '?page=accueil', textContent: 'Accueil' },
          { href: '?page=acheter', textContent: 'Acheter' },
          { href: '?page=commandes', textContent: 'Commandes' },
          { href: '?page=suivi', textContent: 'Suivi' }
        ]
      : links.slice(0, 4);
    var nav = document.createElement('nav');
    nav.className = 'admin-mobile-bottom-nav';
    nav.setAttribute('aria-label', 'Navigation mobile');
    selected.forEach(function (source, index) {
      var item = document.createElement('a');
      item.className = 'admin-mobile-tab';
      item.href = source.href;
      var label = (source.textContent || '').replace(/\s+/g, ' ').trim();
      if (label.length > 15) label = label.slice(0, 14) + '…';
      var icons = isClient ? ['⌂', '＋', '▤', '⌖'] : ['⌂', '▤', '◈', '⋯'];
      var icon = document.createElement('span');
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = icons[index] || '•';
      var caption = document.createElement('small');
      caption.textContent = label || 'Espace';
      item.appendChild(icon);
      item.appendChild(caption);
      var currentPage = new URLSearchParams(location.search).get('page') || 'accueil';
      var targetPage = new URL(source.href, location.href).searchParams.get('page') || 'accueil';
      if (isClient ? targetPage === currentPage : (new URL(source.href, location.href).pathname.replace(/\/$/, '') === location.pathname.replace(/\/$/, ''))) {
        item.classList.add('is-active');
      }
      nav.appendChild(item);
    });
    document.body.appendChild(nav);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', addWorkspaceNavigation, { once: true });
  } else {
    addWorkspaceNavigation();
  }
})();

/* Shared mobile drawer for every authenticated workspace (client, boutique,
   restaurant and courier). Desktop keeps its persistent sidebar. */
(function () {
  function installWorkspaceDrawer() {
    var root = document.documentElement;
    var app = document.querySelector('body.admin-body .admin-app');
    var sidebar = app && app.querySelector(':scope > .sidebar');
    var main = app && app.querySelector(':scope > .admin-main');
    if (!root.classList.contains('coligo-mobile-device') || !app || !sidebar || !main) return;
    if (app.querySelector('.workspace-menu-toggle')) return;

    var toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'workspace-menu-toggle';
    toggle.setAttribute('aria-label', 'Ouvrir le menu');
    toggle.setAttribute('aria-controls', 'coligo-workspace-sidebar');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.innerHTML = '<span aria-hidden="true">☰</span><span>Menu</span>';
    sidebar.id = sidebar.id || 'coligo-workspace-sidebar';

    var backdrop = document.createElement('button');
    backdrop.type = 'button';
    backdrop.className = 'workspace-drawer-backdrop';
    backdrop.setAttribute('aria-label', 'Fermer le menu');

    function closeMenu() {
      sidebar.classList.remove('workspace-sidebar-open');
      backdrop.classList.remove('is-visible');
      toggle.setAttribute('aria-expanded', 'false');
      toggle.setAttribute('aria-label', 'Ouvrir le menu');
      root.classList.remove('workspace-menu-open');
    }
    function openMenu() {
      sidebar.classList.add('workspace-sidebar-open');
      backdrop.classList.add('is-visible');
      toggle.setAttribute('aria-expanded', 'true');
      toggle.setAttribute('aria-label', 'Fermer le menu');
      root.classList.add('workspace-menu-open');
    }
    toggle.addEventListener('click', function () {
      if (sidebar.classList.contains('workspace-sidebar-open')) closeMenu();
      else openMenu();
    });
    backdrop.addEventListener('click', closeMenu);
    sidebar.addEventListener('click', function (event) {
      var link = event.target.closest('a');
      if (link) closeMenu();
    });
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') closeMenu();
    });
    main.insertBefore(toggle, main.firstChild);
    app.appendChild(backdrop);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', installWorkspaceDrawer, { once: true });
  } else {
    installWorkspaceDrawer();
  }
})();
