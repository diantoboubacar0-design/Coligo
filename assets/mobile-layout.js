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
    var isClient = /\\/client(?:\\/|$)/.test(location.pathname);
    var selected = isClient
      ? [
          { href: '#dashboard', textContent: 'Accueil' },
          { href: '#nouvelle', textContent: 'Acheter' },
          { href: '#historique', textContent: 'Commandes' },
          { href: '#suivi-livraison', textContent: 'Suivi' }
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
      var current = location.pathname.replace(/\/$/, '');
      var target = new URL(source.href, location.href);
      if ((index === 0 && !location.hash) || (target.hash && target.hash === location.hash) || (target.pathname.replace(/\/$/, '') === current) ||
          (target.hash && target.hash === location.hash && target.pathname === location.pathname)) {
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