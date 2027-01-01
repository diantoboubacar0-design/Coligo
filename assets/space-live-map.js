import { supabase } from './supabase-client.js';
import L from 'https://esm.sh/leaflet@1.9.4';

const panel = document.querySelector('.space-live-map-panel');
const workspacePage = new URLSearchParams(location.search).get('page') || 'accueil';
if (panel && (panel.dataset.space === 'admin' || workspacePage === 'gps' || (document.body.dataset.merchantSpace === 'restaurant' && workspacePage === 'livraisons'))) {
  if (!document.querySelector('link[data-coligo-leaflet-css]')) {
    const leafletCss = document.createElement('link');
    leafletCss.rel = 'stylesheet';
    leafletCss.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
    leafletCss.dataset.coligoLeafletCss = 'true';
    document.head.append(leafletCss);
  }
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = new URL('./maps-navigation.css', import.meta.url).href;
  document.head.append(css);

  const mapEl = panel.querySelector('#space-live-map');
  const summary = panel.querySelector('[data-map-summary]');
  const status = panel.querySelector('[data-map-status]');
  const count = panel.querySelector('[data-map-count]');
  const refreshButton = panel.querySelector('[data-map-refresh]');
  const locateButton = panel.querySelector('[data-map-locate]');
  const space = panel.dataset.space || 'workspace';
  const markers = new Map();
  let map = null;
  let poll = null;
  let localMarker = null;
  let routeLine = null;
  let localPosition = null;
  let streetLayer = null;
  let satelliteLayer = null;
  let satelliteMode = false;
  let didFit = false;
  let routeStartMarker = null;
  let routeDestinationMarker = null;
  let searchMarker = null;
  let locationAccuracyCircle = null;
  let liveWatchId = null;
  let routeTarget = null;
  let lastRouteRefreshAt = 0;
  let refreshInFlight = false;

  const labels = {
    assigned: 'Livreur confirmé',
    pickup_started: 'En route vers le point de collecte',
    picked_up: 'Colis récupéré',
    in_transit: 'Colis en route'
  };

  function setStatus(message, isError = false) {
    if (status) status.textContent = message;
    if (status) status.dataset.error = isError ? 'true' : 'false';
  }

  function addButton(parent, label, title, action, primary = false) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'coligo-map-action' + (primary ? ' is-primary' : '');
    button.textContent = label;
    button.title = title;
    button.setAttribute('aria-label', title);
    button.addEventListener('click', action);
    parent.append(button);
    return button;
  }

  function buildMapTools() {
    const shell = panel.querySelector('.snap-map-shell');
    if (!shell || shell.querySelector('.coligo-map-tools')) return;
    const tools = document.createElement('div');
    tools.className = 'coligo-map-tools';
    tools.innerHTML = '<form class="coligo-map-search" role="search"><span aria-hidden="true">⌕</span><input type="search" placeholder="Rechercher un lieu ou une adresse" aria-label="Rechercher un lieu ou une adresse" autocomplete="off"><button type="submit">Rechercher</button></form><div class="coligo-map-tool-row"></div>';
    shell.append(tools);
    const row = tools.querySelector('.coligo-map-tool-row');
    addButton(row, '◎ Ma position', 'Centrer sur ma position', locateMe);
    addButton(row, '⌖ Tout voir', 'Afficher toutes les positions', fitAll);
    addButton(row, '▧ Satellite', 'Basculer entre carte et satellite', toggleLayer);
    addButton(row, '⛶ Plein écran', 'Afficher la carte en plein écran', toggleFullscreen);
    tools.querySelector('form').addEventListener('submit', searchPlace);
  }


  let adminRows = [];
  let adminFilter = 'all';
  let adminSearch = '';

  function buildAdminOverview() {
    if (space !== 'admin' || panel.querySelector('.admin-gps-toolbar')) return;
    const overview = panel.querySelector('[data-admin-gps-overview]');
    if (!overview) return;
    overview.innerHTML = '<div class="admin-gps-summary" data-admin-gps-summary><div class="admin-gps-stat"><span>Livraisons suivies</span><strong data-admin-total>—</strong></div><div class="admin-gps-stat"><span>Colis récupérés / en transit</span><strong data-admin-moving>—</strong></div><div class="admin-gps-stat"><span>Positions à actualiser</span><strong data-admin-stale>—</strong></div></div><div class="admin-gps-toolbar"><label class="admin-gps-search"><span>Rechercher</span><input type="search" data-admin-search placeholder="Identifiant de livraison…" autocomplete="off"></label><label class="admin-gps-filter"><span>Filtrer</span><select data-admin-filter><option value="all">Toutes les livraisons</option><option value="assigned">Livreur confirmé</option><option value="pickup_started">Vers la collecte</option><option value="picked_up">Colis récupéré</option><option value="in_transit">En transit</option><option value="stale">Position à actualiser</option></select></label></div><div class="admin-gps-list-head"><strong>Livraisons sur la carte</strong><span data-admin-list-count>0 résultat</span></div><div class="admin-gps-list" data-admin-list><p class="admin-gps-empty">Chargement des livraisons…</p></div>';
    overview.querySelector('[data-admin-filter]').addEventListener('change', event => {
      adminFilter = event.target.value;
      renderAdminOverview();
    });
    overview.querySelector('[data-admin-search]').addEventListener('input', event => {
      adminSearch = event.target.value.trim().toLowerCase();
      renderAdminOverview();
    });
  }

  function positionAgeSeconds(item) {
    const stamp = item.recorded_at || item.updated_at;
    if (!stamp) return null;
    const value = Date.parse(stamp);
    return Number.isFinite(value) ? Math.max(0, Math.floor((Date.now() - value) / 1000)) : null;
  }

  function renderAdminOverview() {
    if (space !== 'admin') return;
    const root = panel.querySelector('[data-admin-gps-overview]');
    if (!root) return;
    const moving = adminRows.filter(item => ['picked_up', 'in_transit'].includes(item.status)).length;
    const stale = adminRows.filter(item => {
      const age = positionAgeSeconds(item);
      return age !== null && age > 45;
    }).length;
    root.querySelector('[data-admin-total]').textContent = String(adminRows.length);
    root.querySelector('[data-admin-moving]').textContent = String(moving);
    root.querySelector('[data-admin-stale]').textContent = String(stale);
    const filtered = adminRows.filter(item => {
      const id = String(item.mission_id || '').toLowerCase();
      const age = positionAgeSeconds(item);
      const matchesSearch = !adminSearch || id.includes(adminSearch);
      const matchesFilter = adminFilter === 'all'
        || (adminFilter === 'stale' ? age !== null && age > 45 : item.status === adminFilter);
      return matchesSearch && matchesFilter;
    });
    const list = root.querySelector('[data-admin-list]');
    root.querySelector('[data-admin-list-count]').textContent = filtered.length + (filtered.length > 1 ? ' résultats' : ' résultat');
    list.replaceChildren();
    if (!filtered.length) {
      const empty = document.createElement('p');
      empty.className = 'admin-gps-empty';
      empty.textContent = adminRows.length ? 'Aucune livraison ne correspond à ce filtre.' : 'Aucune livraison active avec une position GPS récente.';
      list.append(empty);
      return;
    }
    for (const item of filtered) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'admin-gps-row';
      const info = document.createElement('span');
      info.className = 'admin-gps-row-info';
      const title = document.createElement('strong');
      title.textContent = 'Livraison ' + String(item.mission_id || '').slice(0, 8);
      const detail = document.createElement('small');
      const age = positionAgeSeconds(item);
      detail.textContent = (labels[item.status] || 'Livraison active') + (age === null ? '' : ' · position ' + (age < 60 ? age + ' s' : Math.floor(age / 60) + ' min'));
      info.append(title, detail);
      const state = document.createElement('span');
      state.className = 'admin-gps-state' + (age !== null && age > 45 ? ' is-stale' : '');
      state.textContent = age !== null && age > 45 ? 'À actualiser' : 'GPS récent';
      row.append(info, state);
      row.addEventListener('click', () => {
        const marker = markers.get(String(item.mission_id));
        if (!marker || !map) return;
        map.setView(marker.getLatLng(), Math.max(map.getZoom(), 16), { animate: true });
        marker.openPopup();
      });
      list.append(row);
    }
  }

  function ensureMap() {
    if (map || !mapEl) return;
    map = L.map(mapEl, { scrollWheelZoom: true, zoomControl: false, preferCanvas: true }).setView([11.177, -4.297], 12);
    streetLayer = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap'
    }).addTo(map);
    satelliteLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 19,
      attribution: 'Tiles &copy; Esri'
    });
    L.control.zoom({ position: 'bottomright' }).addTo(map);
    L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);
    buildMapTools();
    setTimeout(() => map?.invalidateSize(), 250);
  }

  function courierIcon() {
    return L.divIcon({
      className: 'snap-courier-marker',
      html: '<span class="snap-courier-avatar" aria-hidden="true">🛵<i></i></span>',
      iconSize: [54, 54],
      iconAnchor: [27, 27]
    });
  }

  function popupContent(item) {
    const card = document.createElement('div');
    card.className = 'coligo-map-popup';
    const title = document.createElement('strong');
    title.textContent = 'Livraison en cours';
    const detail = document.createElement('p');
    detail.textContent = labels[item.status] || 'Position du livreur';
    card.append(title, detail);
    const routeButton = document.createElement('button');
    routeButton.type = 'button';
    routeButton.className = 'coligo-map-route';
    routeButton.textContent = 'Tracer un itinéraire';
    routeButton.addEventListener('click', () => {
      if (!localPosition) {
        setStatus('Activez Ma position pour calculer un itinéraire.', true);
        locateMe();
        return;
      }
      drawRoute(localPosition, [Number(item.latitude), Number(item.longitude)]);
    });
    card.append(routeButton);
    return card;
  }

  async function refresh() {
    if (refreshInFlight) return;
    refreshInFlight = true;
    if (!map) ensureMap();
    if (!map) return;
    if (refreshButton) refreshButton.disabled = true;
    try {
      const { data, error } = await supabase.rpc('delivery_list_space_live_positions');
      if (error) throw error;
      const rows = Array.isArray(data) ? data : [];
      adminRows = rows;
      const seen = new Set();
      const bounds = [];
      for (const item of rows) {
        const lat = Number(item.latitude);
        const lng = Number(item.longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) continue;
        const id = String(item.mission_id);
        seen.add(id);
        const point = [lat, lng];
        bounds.push(point);
        let marker = markers.get(id);
        if (!marker) {
          marker = L.marker(point, { icon: courierIcon(), keyboard: false }).addTo(map);
          markers.set(id, marker);
        } else {
          marker.setLatLng(point);
        }
        marker.bindPopup(popupContent(item));
      }
      for (const [id, marker] of markers) {
        if (!seen.has(id)) {
          map.removeLayer(marker);
          markers.delete(id);
        }
      }
      if (count) count.textContent = rows.length + (rows.length > 1 ? ' livraisons suivies' : ' livraison suivie');
      renderAdminOverview();
      if (rows.length) {
        if (summary) summary.textContent = space === 'driver' ? 'Votre livraison active' : 'Livraisons en cours';
        setStatus('Positions actualisées à ' + new Date().toLocaleTimeString('fr-FR') + ' · actualisation automatique.');
        if (!didFit && bounds.length) {
          map.fitBounds(bounds, { padding: [70, 70], maxZoom: 15 });
          didFit = true;
        }
      } else {
        if (summary) summary.textContent = space === 'driver' ? 'En attente de votre mission active' : 'Aucune livraison active localisée';
        setStatus(space === 'driver'
          ? 'Votre position apparaîtra ici pendant une mission active.'
          : 'Les livraisons actives apparaîtront ici dès qu’une position GPS récente sera disponible.');
      }
    } catch (error) {
      setStatus('Carte indisponible : ' + (error?.message || 'réessayez dans un instant.'), true);
      if (summary) summary.textContent = 'Impossible de charger les positions autorisées';
    } finally {
      refreshInFlight = false;
      if (refreshButton) refreshButton.disabled = false;
    }
  }

  function fitAll() {
    if (!map) return;
    const layers = [...markers.values()];
    if (localMarker) layers.push(localMarker);
    if (!layers.length) {
      map.setView([11.177, -4.297], 12);
      setStatus('Aucune position à afficher pour le moment.');
      return;
    }
    const group = L.featureGroup(layers);
    map.fitBounds(group.getBounds().pad(0.22), { maxZoom: 16, animate: true });
  }

  function updateLocalPosition(coords, recenter = false) {
    ensureMap();
    localPosition = [coords.latitude, coords.longitude];
    if (!localMarker) {
      localMarker = L.circleMarker(localPosition, {
        radius: 9, color: '#fff', weight: 3, fillColor: '#2563eb', fillOpacity: 1
      }).bindTooltip('Votre position').addTo(map);
    } else localMarker.setLatLng(localPosition);
    const accuracy = Number(coords.accuracy);
    if (Number.isFinite(accuracy) && accuracy > 0 && accuracy < 2000) {
      if (!locationAccuracyCircle) locationAccuracyCircle = L.circle(localPosition, {
        radius: accuracy, color: '#2563eb', weight: 1, opacity: .45, fillColor: '#3b82f6', fillOpacity: .08
      }).addTo(map);
      else locationAccuracyCircle.setLatLng(localPosition).setRadius(accuracy);
    }
    if (recenter) map.setView(localPosition, 17, { animate: true });
  }

  function locateMe() {
    if (!navigator.geolocation) {
      setStatus('La géolocalisation n’est pas prise en charge sur cet appareil.', true);
      return;
    }
    setStatus('Recherche de votre position GPS précise…');
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      updateLocalPosition(coords, true);
      const accuracy = Math.round(coords.accuracy || 0);
      setStatus('Position trouvée' + (accuracy ? ' · précision estimée ±' + accuracy + ' m' : '') + '. Votre position reste privée.');
    }, error => {
      setStatus(error.code === 1 ? 'Autorisez la localisation dans les paramètres du navigateur.' : 'Position GPS indisponible. Vérifiez le GPS de votre téléphone et réessayez.', true);
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 });
  }

  function startNavigationWatch() {
    if (!navigator.geolocation || liveWatchId !== null) return;
    liveWatchId = navigator.geolocation.watchPosition(({ coords }) => {
      updateLocalPosition(coords, false);
      if (routeTarget && Date.now() - lastRouteRefreshAt > 60000) {
        lastRouteRefreshAt = Date.now();
        drawRoute(localPosition, routeTarget);
      }
    }, error => {
      if (error.code === 1) setStatus('Autorisez la localisation pour actualiser votre position pendant le trajet.', true);
    }, { enableHighAccuracy: true, maximumAge: 3000, timeout: 20000 });
  }

  async function searchPlace(event) {
    event.preventDefault();
    const input = event.currentTarget.querySelector('input');
    const query = input?.value.trim();
    if (!query) return;
    const submit = event.currentTarget.querySelector('button');
    submit.disabled = true;
    setStatus('Recherche du lieu…');
    try {
      const url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=bf&q=' + encodeURIComponent(query);
      const response = await fetch(url, { headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error('Recherche temporairement indisponible.');
      const results = await response.json();
      if (!results.length) throw new Error('Aucun lieu trouvé. Essayez une autre adresse.');
      const place = results[0];
      const point = [Number(place.lat), Number(place.lon)];
      map.setView(point, 17, { animate: true });
      if (searchMarker) map.removeLayer(searchMarker);
      searchMarker = L.marker(point).addTo(map).bindPopup(place.display_name || 'Lieu recherché').openPopup();
      setStatus('Lieu trouvé : ' + place.display_name);
    } catch (error) {
      setStatus(error.message || 'Recherche impossible.', true);
    } finally {
      submit.disabled = false;
    }
  }

  async function routeToAddress(address, label = 'destination', coordinates = null) {
    const destination = String(address || '').trim();
    const hasCoordinates = Array.isArray(coordinates) && coordinates.length === 2
      && coordinates.every(value => Number.isFinite(Number(value)))
      && Math.abs(Number(coordinates[0])) <= 90 && Math.abs(Number(coordinates[1])) <= 180;
    if (!destination && !hasCoordinates) {
      setStatus('Adresse ou coordonnées de destination manquantes.', true);
      return;
    }
    ensureMap();
    if (!navigator.geolocation) {
      setStatus('Activez la géolocalisation pour calculer le trajet.', true);
      return;
    }
    setStatus('Recherche de votre position GPS…');
    try {
      const position = await new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(resolve, reject, {
        enableHighAccuracy: true, timeout: 15000, maximumAge: 5000
      }));
      updateLocalPosition(position.coords, false);
      let target = null;
      if (Array.isArray(coordinates) && coordinates.length === 2 && coordinates.every(value => Number.isFinite(Number(value)))) {
        target = [Number(coordinates[0]), Number(coordinates[1])];
      } else {
        setStatus('Recherche de l’adresse de ' + label + '…');
        const geocodeUrl = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=bf&q=' + encodeURIComponent(destination);
        const response = await fetch(geocodeUrl, { headers: { Accept: 'application/json' } });
        if (!response.ok) throw new Error('Recherche d’adresse temporairement indisponible.');
        const places = await response.json();
        if (!places.length) throw new Error('Adresse introuvable. Vérifiez l’adresse de la mission.');
        const place = places[0];
        target = [Number(place.lat), Number(place.lon)];
      }
      routeTarget = target;
      startNavigationWatch();
      if (routeStartMarker) map.removeLayer(routeStartMarker);
      if (routeDestinationMarker) map.removeLayer(routeDestinationMarker);
      routeStartMarker = L.circleMarker(localPosition, {radius:8,color:'#fff',weight:3,fillColor:'#2563eb',fillOpacity:1}).addTo(map).bindTooltip('Départ · votre position');
      routeDestinationMarker = L.marker(target).addTo(map).bindPopup('Arrivée · ' + label);
      routeDestinationMarker.openPopup();
      await drawRoute(localPosition, target);
      if (summary) summary.textContent = 'Itinéraire vers ' + label;
      setStatus((status?.textContent || 'Itinéraire calculé') + ' · ' + label + ' · ColiGo');
    } catch (error) {
      setStatus(error.code === 1
        ? 'Autorisez la localisation pour afficher votre itinéraire dans ColiGo.'
        : (error.message || 'Impossible de calculer cet itinéraire dans ColiGo.'), true);
    }
  }

  async function drawRoute(from, to) {
    if (!map || !from || !to) return;
    setStatus('Calcul de votre itinéraire…');
    try {
      const coords = from[1] + ',' + from[0] + ';' + to[1] + ',' + to[0];
      const response = await fetch('https://router.project-osrm.org/route/v1/driving/' + coords + '?overview=full&geometries=geojson');
      if (!response.ok) throw new Error('Service d’itinéraire indisponible.');
      const data = await response.json();
      if (data.code !== 'Ok' || !data.routes?.length) throw new Error('Aucun itinéraire routier trouvé.');
      if (routeLine) map.removeLayer(routeLine);
      routeLine = L.geoJSON(data.routes[0].geometry, {
        style: { color: '#ff6b00', weight: 7, opacity: 0.94, lineCap: 'round', lineJoin: 'round', dashArray: null }
      }).addTo(map);
      routeLine.bringToFront();
      map.fitBounds(routeLine.getBounds().pad(0.2), { animate: true, maxZoom: 17 });
      const km = (data.routes[0].distance / 1000).toFixed(1).replace('.', ',');
      const minutes = Math.max(1, Math.round(data.routes[0].duration / 60));
      setStatus('Itinéraire calculé : ' + km + ' km · environ ' + minutes + ' min en voiture.');
    } catch (error) {
      setStatus(error.message || 'Impossible de calculer cet itinéraire.', true);
    }
  }

  function toggleLayer() {
    if (!map) return;
    if (satelliteMode) {
      map.removeLayer(satelliteLayer);
      streetLayer.addTo(map);
      satelliteMode = false;
      setStatus('Vue plan activée.');
    } else {
      map.removeLayer(streetLayer);
      satelliteLayer.addTo(map);
      satelliteMode = true;
      setStatus('Vue satellite activée.');
    }
    const button = panel.querySelector('.coligo-map-tool-row button[title^="Basculer"]');
    if (button) button.textContent = satelliteMode ? '▤ Plan' : '▧ Satellite';
  }

  async function toggleFullscreen() {
    const shell = panel.querySelector('.snap-map-shell');
    if (!shell) return;
    try {
      if (!document.fullscreenElement) await shell.requestFullscreen();
      else await document.exitFullscreen();
      setTimeout(() => map?.invalidateSize(), 200);
    } catch {
      setStatus('Le plein écran n’est pas disponible sur ce navigateur.', true);
    }
  }

  window.addEventListener('coligo:driver-route', event => {
    const detail = event.detail || {};
    routeToAddress(detail.address, detail.label || 'destination', detail.coordinates || null);
  });
  const routeParams = new URLSearchParams(location.search);
  const requestedRoute = routeParams.get('route');
  if (space === 'driver' && requestedRoute) {
    const routeLabel = routeParams.get('routeLabel') || 'destination';
    const routeLat = routeParams.get('routeLat');
    const routeLng = routeParams.get('routeLng');
    const routeCoordinates = routeLat !== null && routeLng !== null ? [Number(routeLat), Number(routeLng)] : null;
    setTimeout(() => routeToAddress(requestedRoute, routeLabel, routeCoordinates), 450);
  }

  refreshButton?.addEventListener('click', refresh);
  locateButton?.addEventListener('click', locateMe);
  buildAdminOverview();
  ensureMap();
  refresh();
  poll = window.setInterval(refresh, 5000);
  document.addEventListener('fullscreenchange', () => setTimeout(() => map?.invalidateSize(), 200));
  window.addEventListener('pagehide', () => {
    if (poll) window.clearInterval(poll);
    if (liveWatchId !== null) navigator.geolocation?.clearWatch(liveWatchId);
    if (map) map.remove();
    map = null;
  }, { once: true });
}
