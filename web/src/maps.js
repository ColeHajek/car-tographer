// Real street maps (Leaflet + OpenStreetMap tiles, darkened with a CSS filter). No API keys.
// Where tiles can't load (offline, or a host whose CSP blocks remote images) the maps fall back to an outline
// basemap drawn from bundled US Census boundaries (us-atlas) plus place labels; pins, clusters and drawing are unchanged.
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { feature, mesh } from 'topojson-client';

export { L };

const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors';

// Search centres for the demo ZIPs (public city-centre points). Falls back to the dealers' centroid.
const ZIP_CENTERS = { 94103: [37.7725, -122.4091], 78701: [30.2711, -97.7437], 98101: [47.6114, -122.3305] };

export function centerFor(search, dealers) {
  const a = search?.area || {};
  if (isFinite(a.center?.lat) && isFinite(a.center?.lng)) return [a.center.lat, a.center.lng]; // searches.json area.center
  if (isFinite(a.lat) && isFinite(a.lng)) return [a.lat, a.lng];
  if (ZIP_CENTERS[a.zip]) return ZIP_CENTERS[a.zip];
  const pts = dealers.filter(okCoord);
  return [pts.reduce((s, d) => s + d.lat, 0) / pts.length, pts.reduce((s, d) => s + d.lng, 0) / pts.length];
}
export const okCoord = (d) => isFinite(d?.lat) && isFinite(d?.lng);

// null: not known yet; true: a street tile loaded; false: tiles are blocked, so new maps go straight to outlines.
let tilesOk = null;

export function baseMap(el, opts = {}) {
  // maxZoom: the cluster plugin throws without one when no tile layer sets it (tiles blocked -> outline basemap)
  const map = L.map(el, { zoomControl: true, attributionControl: true, scrollWheelZoom: false, zoomSnap: 0.25, maxZoom: 18, ...opts });
  map.attributionControl.setPrefix(false);
  if (tilesOk === false) {
    outlineBase(map);
    return map;
  }
  const tiles = L.tileLayer(TILE_URL, { maxZoom: 18, attribution: ATTRIBUTION, crossOrigin: true });
  let errors = 0,
    gone = false;
  map.on('unload', () => (gone = true));
  tiles.on('tileload', () => (tilesOk = true));
  tiles.on('tileerror', () => {
    // One failed tile on a working connection is noise; two failures before any tile has loaded means blocked.
    if (tilesOk || ++errors < 2) return;
    tilesOk = false;
    if (gone) return;
    map.removeLayer(tiles);
    outlineBase(map);
  });
  tiles.addTo(map);
  return map;
}

// ---------------- outline basemap (fallback) ----------------
const OUTLINE_ATTRIB =
  'Outline map: <a href="https://www.census.gov/geographies/mapping-files/time-series/geo/cartographic-boundary.html" target="_blank" rel="noopener noreferrer">US Census Bureau</a> boundaries (street map unavailable here)';
const COUNTY_ZOOM = 6;
const once = {};
const load = (name) =>
  (once[name] ||= fetch(`./data/basemap/${name}.json`)
    .then((r) => {
      if (!r.ok) throw new Error(`basemap ${name}: HTTP ${r.status}`);
      return r.json();
    })
    .catch((e) => {
      delete once[name];
      throw e;
    }));
const geo = {}; // converted GeoJSON, shared by every map
const live = new Set(); // { map, land, states, counties } for maps showing outlines, restyled on theme change

// Land is a raised surface over the water (the container background), so coasts read without colour fills.
function styles() {
  const css = getComputedStyle(document.documentElement);
  const v = (n, d) => css.getPropertyValue(n).trim() || d;
  const dark = document.documentElement.dataset.theme === 'dark';
  const land = dark ? v('--surface-3', '#1a2631') : v('--surface-1', '#ffffff'),
    line = v('--line-strong', '#33414d'),
    faint = v('--line', '#24303b');
  return {
    land: { stroke: true, color: line, weight: 1.2, fill: true, fillColor: land, fillOpacity: dark ? 0.7 : 1 },
    states: { color: line, weight: 1.4, fill: false },
    counties: { color: faint, weight: 0.8, fill: false },
  };
}

function outlineBase(map) {
  const el = map.getContainer();
  el.classList.add('outline-base');
  if (!map.getPane('basemap')) {
    map.createPane('basemap').style.zIndex = 200;
    map.getPane('basemap').style.pointerEvents = 'none';
    map.createPane('basemapLabels').style.zIndex = 250;
    map.getPane('basemapLabels').style.pointerEvents = 'none';
  }
  map.attributionControl.addAttribution(OUTLINE_ATTRIB);
  const renderer = L.canvas({ pane: 'basemap', padding: 0.5 });
  const entry = { map, renderer, land: null, states: null, counties: null, labels: L.layerGroup().addTo(map) };
  live.add(entry);
  map.on('unload', () => live.delete(entry));
  const st = styles();
  const lay = (gj, style) => L.geoJSON(gj, { renderer, pane: 'basemap', interactive: false, style: () => style });
  load('states')
    .then((t) => {
      geo.nation ||= feature(t, t.objects.nation);
      geo.states ||= mesh(t, t.objects.states, (a, b) => a !== b);
      if (!live.has(entry)) return;
      entry.land = lay(geo.nation, st.land).addTo(map);
      entry.states = lay(geo.states, st.states).addTo(map);
    })
    .catch(() => {});
  const syncCounties = () => {
    if (!live.has(entry)) return;
    const want = map.getZoom() >= COUNTY_ZOOM;
    if (!want) {
      if (entry.counties && map.hasLayer(entry.counties)) map.removeLayer(entry.counties);
      return;
    }
    if (entry.counties) {
      if (!map.hasLayer(entry.counties)) entry.counties.addTo(map);
      return;
    }
    load('counties')
      .then((t) => {
        // County lines inside a state only; state lines are drawn stronger by the layer above.
        geo.counties ||= mesh(t, t.objects.counties, (a, b) => a !== b && String(a.id).slice(0, 2) === String(b.id).slice(0, 2));
        if (!live.has(entry) || entry.counties) return;
        entry.counties = lay(geo.counties, styles().counties);
        if (map.getZoom() >= COUNTY_ZOOM) entry.counties.addTo(map);
        entry.counties.bringToBack();
      })
      .catch(() => {});
  };
  const syncLabels = () => {
    if (!live.has(entry)) return;
    load('places')
      .then((places) => drawLabels(entry, places))
      .catch(() => {});
  };
  map.on('zoomend', syncCounties);
  map.on('moveend', syncLabels);
  map.whenReady(() => {
    syncCounties();
    syncLabels();
  });
}

// Place names, biggest first, skipping any that would overlap a name already placed.
function drawLabels(entry, places) {
  const { map, labels } = entry;
  if (!map._loaded) return;
  labels.clearLayers();
  const z = map.getZoom();
  const minPop = z < 5 ? 1e6 : z < 6 ? 5e5 : z < 7 ? 2e5 : z < 8 ? 1e5 : z < 9 ? 5e4 : z < 10 ? 25e3 : 15e3;
  const b = map.getBounds().pad(0.05),
    size = map.getSize(),
    boxes = [];
  for (const [name, lat, lng, pop] of places) {
    if (pop < minPop) break;
    if (!b.contains([lat, lng])) continue;
    const p = map.latLngToContainerPoint([lat, lng]);
    const w = 6.2 * name.length + 8,
      box = [p.x - w / 2, p.y - 9, p.x + w / 2, p.y + 9];
    if (box[0] < 0 || box[2] > size.x || box[1] < 0 || box[3] > size.y) continue;
    if (boxes.some((q) => box[0] < q[2] && box[2] > q[0] && box[1] < q[3] && box[3] > q[1])) continue;
    boxes.push(box);
    L.marker([lat, lng], {
      pane: 'basemapLabels',
      interactive: false,
      keyboard: false,
      icon: L.divIcon({
        className: 'bm-label',
        html: `<span>${name.replace(/[&<>"]/g, (c) => '&#' + c.charCodeAt(0) + ';')}</span>`,
        iconSize: null,
      }),
    }).addTo(labels);
    if (boxes.length >= 40) break;
  }
}

// Follow the theme toggle.
new MutationObserver(() => {
  if (!live.size) return;
  const st = styles();
  for (const e of live) {
    e.land?.setStyle(st.land);
    e.states?.setStyle(st.states);
    e.counties?.setStyle(st.counties);
  }
}).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

/**
 * Nudge overlapping markers apart in screen space so dense areas stay readable.
 * items: [{ latlng, set(latlng) }]; box: [w, h] in px that must not overlap.
 */
export function spread(map, items, box = [16, 16], maxR = Infinity) {
  // Returns [{ok, p}] per item. With a finite maxR, an item that can't be placed within maxR px of its real spot
  // stays at its real spot and comes back ok:false, so the caller can fold it into a neighbour ("+N") instead of
  // drawing it far from where the dealer really is.
  const placed = [],
    out = [];
  const golden = 2.39996;
  const hit = (p) => placed.some((q) => Math.abs(q.x - p.x) < box[0] && Math.abs(q.y - p.y) < box[1]);
  for (const it of items) {
    const p0 = map.latLngToLayerPoint(it.latlng);
    let p = p0,
      k = 0,
      r = 0;
    while (hit(p) && k < 60) {
      k++;
      r = 6 + (5 * Math.sqrt(k) * Math.max(box[0], box[1])) / 12;
      if (r > maxR) break;
      p = L.point(p0.x + r * Math.cos(k * golden), p0.y + r * Math.sin(k * golden));
    }
    const ok = !hit(p) && r <= maxR;
    if (ok) placed.push(p);
    it.set(ok && k ? map.layerPointToLatLng(p) : it.latlng);
    out.push({ ok, p: ok ? p : p0 });
  }
  return out;
}

/** Draw a search area's drawn shapes (polygon parts) on a map: included cyan, excluded red and dashed.
 *  Named places (cities, counties, regions) are described in the header instead; their dealers show as pins. */
export function drawArea(map, area) {
  const g = L.layerGroup();
  const css = getComputedStyle(document.documentElement);
  const acc = css.getPropertyValue('--accent').trim() || '#7FD3DC',
    crit = css.getPropertyValue('--crit').trim() || '#D7707A';
  for (const p of area?.include || [])
    if (Array.isArray(p.polygon)) L.polygon(p.polygon, { color: acc, weight: 1.5, fillOpacity: 0.05, interactive: false }).addTo(g);
  for (const p of area?.exclude || [])
    if (Array.isArray(p.polygon))
      L.polygon(p.polygon, { color: crit, weight: 1.5, dashArray: '6 5', fillOpacity: 0.08, interactive: false }).addTo(g);
  return g.addTo(map);
}
