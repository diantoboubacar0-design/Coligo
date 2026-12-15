import { supabase } from './supabase-client.js';
import L from 'https://esm.sh/leaflet@1.9.4';

const panel = document.querySelector('.space-live-map-panel');
if (panel) {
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
    if (!map) ensureMap();
    if (!map) return;
    if (refreshButton) refreshButton.disabled = true;
    try {
      const { data, error } = await supabase.rpc('delivery_list_space_live_positions');
      if (error) throw error;
      const rows = Array.isArray(data) ? data : [];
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

  function locateMe() {
    if (!navigator.geolocation) {
      setStatus('La géolocalisation n’est pas prise en charge sur cet appareil.', true);
      return;
    }
    setStatus('Recherche de votre position…');
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      ensureMap();
      localPosition = [coords.latitude, coords.longitude];
      if (!localMarker) {
        localMarker = L.circleMarker(localPosition, {
          radius: 9, color: '#fff', weight: 3, fillColor: '#2563eb', fillOpacity: 1
        }).bindTooltip('Votre position').addTo(map);
      } else {
        localMarker.setLatLng(localPosition);
      }
      map.setView(localPosition, 16, { animate: true });
      setStatus('Vous êtes ici. Votre position personnelle reste privée.');
    }, error => {
      setStatus(error.code === 1 ? 'Autorisez la localisation dans les paramètres du navigateur.' : 'Position GPS indisponible. Réessayez.', true);
    }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 15000 });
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
      const url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=' + encodeURIComponent(query);
      const response = await fetch(url, { headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error('Recherche temporairement indisponible.');
      const results = await response.json();
      if (!results.length) throw new Error('Aucun lieu trouvé. Essayez une autre adresse.');
      const place = results[0];
      map.setView([Number(place.lat), Number(place.lon)], 16, { animate: true });
      setStatus('Lieu trouvé : ' + place.display_name);
    } catch (error) {
      setStatus(error.message || 'Recherche impossible.', true);
    } finally {
      submit.disabled = false;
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
        style: { color: '#ff6b00', weight: 6, opacity: 0.9, lineCap: 'round', lineJoin: 'round' }
      }).addTo(map);
      map.fitBounds(routeLine.getBounds().pad(0.18), { animate: true });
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

  refreshButton?.addEventListener('click', refresh);
  locateButton?.addEventListener('click', locateMe);
  ensureMap();
  refresh();
  poll = window.setInterval(refresh, 5000);
  document.addEventListener('fullscreenchange', () => setTimeout(() => map?.invalidateSize(), 200));
  window.addEventListener('pagehide', () => {
    if (poll) window.clearInterval(poll);
    if (map) map.remove();
    map = null;
  }, { once: true });
}
