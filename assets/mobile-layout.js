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
    app.insertBefore(toggle, main);
    app.appendChild(backdrop);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', installWorkspaceDrawer, { once: true });
  } else {
    installWorkspaceDrawer();
  }
})();
