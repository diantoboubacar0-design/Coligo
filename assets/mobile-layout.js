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


/* ColiGo asks for location access on first entry, with an explicit user action.
   It never blocks the app and does not publish the position by itself. */
(function () {
  function installLocationConsent() {
    try {
      if (!('geolocation' in navigator)) return;
      if (localStorage.getItem('coligo-location-granted') === '1') {
        navigator.geolocation.getCurrentPosition(function () {}, function () {
          try { localStorage.removeItem('coligo-location-granted'); } catch (_) {}
          installLocationConsent();
        }, { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 });
        return;
      }
      if (document.getElementById('coligo-location-consent')) return;
      var panel = document.createElement('section');
      panel.id = 'coligo-location-consent';
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-modal', 'false');
      panel.setAttribute('aria-labelledby', 'coligo-location-title');
      panel.style.cssText = 'position:fixed;z-index:99999;left:50%;bottom:18px;transform:translateX(-50%);width:min( calc(100% - 28px), 440px );padding:18px;background:#fff;color:#0B1220;border:1px solid #e5eaf0;border-radius:18px;box-shadow:0 12px 40px rgba(11,18,32,.2);font:500 14px/1.5 Plus Jakarta Sans,system-ui,sans-serif';
      panel.innerHTML = '<div style="display:flex;gap:12px;align-items:flex-start"><span aria-hidden="true" style="font-size:25px">📍</span><div style="flex:1"><strong id="coligo-location-title" style="font-size:16px">Autoriser la localisation ?</strong><p style="margin:6px 0 12px;color:#64748b">Activez le GPS de votre téléphone et autorisez ColiGo à accéder à votre position. Cela permet d’afficher la carte et de faciliter les livraisons. Votre position n’est pas publiée automatiquement.</p><p id="coligo-location-message" role="status" style="margin:0 0 10px;color:#b45309;font-size:12px"></p><div style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" id="coligo-location-allow" style="border:0;border-radius:10px;background:#FF6B00;color:#fff;padding:10px 14px;font:700 13px inherit;cursor:pointer">Autoriser ma localisation</button><button type="button" id="coligo-location-later" style="border:1px solid #dbe3ed;border-radius:10px;background:#fff;color:#0B1220;padding:10px 14px;font:700 13px inherit;cursor:pointer">Plus tard</button></div></div></div>';
      document.body.appendChild(panel);
      panel.querySelector('#coligo-location-later').addEventListener('click', function () { panel.remove(); });
      panel.querySelector('#coligo-location-allow').addEventListener('click', function () {
        var button = panel.querySelector('#coligo-location-allow');
        var message = panel.querySelector('#coligo-location-message');
        button.disabled = true;
        button.textContent = 'Demande en cours…';
        navigator.geolocation.getCurrentPosition(function () {
          try { localStorage.setItem('coligo-location-granted', '1'); } catch (_) {}
          panel.remove();
          window.dispatchEvent(new CustomEvent('coligo:location-permission', { detail: { granted: true } }));
        }, function (error) {
          button.disabled = false;
          button.textContent = 'Réessayer';
          message.textContent = error && error.code === 1
            ? 'Accès refusé. Autorisez la localisation de ColiGo dans les paramètres du navigateur ou du téléphone.'
            : error && error.code === 2
              ? 'Le GPS ou le service de localisation du téléphone semble désactivé. Activez-le, puis réessayez.'
              : 'La position met trop de temps à répondre. Activez le GPS et réessayez.';
        }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 });
      });
    } catch (error) { console.warn('ColiGo location consent:', error); }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', installLocationConsent, { once: true });
  else installLocationConsent();
})();
