import { supabase } from './supabase-client.js';
import L from 'https://esm.sh/leaflet@1.9.4';

const panel = document.querySelector('.space-live-map-panel');
if (panel) {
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
  let didFit = false;

  const labels = {
    assigned: 'Livreur confirmé',
    pickup_started: 'En route vers le point de collecte',
    picked_up: 'Colis récupéré',
    in_transit: 'Colis en route'
  };

  function setStatus(message, isError = false) {
    if (status) status.textContent = message;
    if (status) status.style.color = isError ? '#b91c1c' : '';
  }

  function ensureMap() {
    if (map || !mapEl) return;
    map = L.map(mapEl, { scrollWheelZoom: true, zoomControl: false }).setView([11.177, -4.297], 12);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap'
    }).addTo(map);
    L.control.zoom({ position: 'bottomright' }).addTo(map);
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
        marker.bindPopup('<strong>Livraison en cours</strong><br>' + (labels[item.status] || 'Position du livreur'));
      }
      for (const [id, marker] of markers) {
        if (!seen.has(id)) {
          map.removeLayer(marker);
          markers.delete(id);
        }
      }
      if (count) count.textContent = rows.length + (rows.length > 1 ? ' positions' : ' position');
      if (rows.length) {
        if (summary) summary.textContent = space === 'driver' ? 'Votre position de livraison' : 'Livreurs en mission';
        setStatus('Dernière actualisation : ' + new Date().toLocaleTimeString('fr-FR') + ' · mise à jour toutes les 5 secondes.');
        if (!didFit && bounds.length) {
          map.fitBounds(bounds, { padding: [45, 45], maxZoom: 15 });
          didFit = true;
        }
      } else {
        if (summary) summary.textContent = space === 'driver' ? 'En attente de votre mission active' : 'Aucune livraison active localisée';
        setStatus(space === 'driver'
          ? 'Votre position personnelle peut être affichée localement lorsque le GPS est autorisé.'
          : 'Les livreurs apparaîtront ici dès qu’une livraison active transmettra une position récente.');
      }
    } catch (error) {
      setStatus('Carte indisponible : ' + (error?.message || 'réessayez dans un instant.'), true);
      if (summary) summary.textContent = 'Impossible de charger les positions autorisées';
    } finally {
      if (refreshButton) refreshButton.disabled = false;
    }
  }

  function locateMe() {
    if (!navigator.geolocation) {
      setStatus('La géolocalisation n’est pas prise en charge sur cet appareil.', true);
      return;
    }
    setStatus('Recherche de votre position…');
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      ensureMap();
      const point = [coords.latitude, coords.longitude];
      if (!localMarker) {
        localMarker = L.circleMarker(point, {
          radius: 9, color: '#fff', weight: 3, fillColor: '#2563eb', fillOpacity: 1
        }).bindTooltip('Votre position (visible uniquement sur cet appareil)').addTo(map);
      } else {
        localMarker.setLatLng(point);
      }
      map.setView(point, 15, { animate: true });
      setStatus('Votre position est affichée localement ; elle n’est pas publiée par cette carte.');
    }, error => {
      setStatus(error.code === 1 ? 'Autorisez la localisation dans le navigateur.' : 'Position GPS indisponible.', true);
    }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 15000 });
  }

  refreshButton?.addEventListener('click', refresh);
  locateButton?.addEventListener('click', locateMe);
  ensureMap();
  refresh();
  poll = window.setInterval(refresh, 5000);
  window.addEventListener('pagehide', () => {
    if (poll) window.clearInterval(poll);
    if (map) map.remove();
    map = null;
  }, { once: true });
}
