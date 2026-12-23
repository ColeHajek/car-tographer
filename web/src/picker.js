// "Pick on map": choose dealers by drawing on a map of the public dealer directory.
// Lazy-loaded (with Leaflet + Leaflet.markercluster, MIT) only when the user opens the picker.
// Pins come from public/data/dir/{cc0,osm}/<ST>.json, loaded per state as the map moves.
// Shapes: polygon (click points, double-click to close), lasso (press and drag), circle (press at the centre, drag).
// Each shape adds dealers, or subtracts them in Subtract mode. Region chips and typed places are the
// keyboard alternative. The result is an area ({include, exclude, text}) plus explicit dealer ids.
import { L, baseMap } from './maps.js';
import { validateArea, partContains, parseAreaText, pointInPolygon, plainArea } from '../../engine/lib/area.mjs';
import { loadGeoCore, loadGeoFull } from './geo.js';

let pluginReady = null;
// the cluster plugin is a UMD build that extends the global L
const loadPlugin = () =>
  (pluginReady ||=
    ((window.L = window.L || L),
    Promise.all([import('leaflet.markercluster'), import('leaflet.markercluster/dist/MarkerCluster.css')]).catch((e) => {
      pluginReady = null;
      throw e;
    })));

const DATA = './data/';
const MAX_IDS = 150; // POST /api/search accepts at most 150 dealer_ids
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const getJSON = (u) =>
  fetch(u).then((r) => {
    if (!r.ok) throw new Error(`${u}: HTTP ${r.status}`);
    return r.json();
  });

let INDEX = null;
const loadIndex = async () => (INDEX ||= await getJSON(DATA + 'dir/index.json'));

const MI_PER_DEG = 69.0;
function circlePolygon(c, rMi, n = 48) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const t = (i / n) * 2 * Math.PI;
    pts.push([
      +(c.lat + (rMi / MI_PER_DEG) * Math.sin(t)).toFixed(5),
      +(c.lng + (rMi / (MI_PER_DEG * Math.cos((c.lat * Math.PI) / 180))) * Math.cos(t)).toFixed(5),
    ]);
  }
  return pts;
}
// Douglas-Peucker on [lat, lng] (good enough at city scale), then cap the point count.
function simplify(pts, tol) {
  if (pts.length < 4) return pts;
  const d = (p, a, b) => {
    const [x, y] = p,
      [x1, y1] = a,
      [x2, y2] = b;
    const dx = x2 - x1,
      dy = y2 - y1;
    const l = dx * dx + dy * dy;
    let t = l ? ((x - x1) * dx + (y - y1) * dy) / l : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
  };
  const rec = (s, e, out) => {
    let m = -1,
      mi = 0;
    for (let i = s + 1; i < e; i++) {
      const v = d(pts[i], pts[s], pts[e]);
      if (v > m) {
        m = v;
        mi = i;
      }
    }
    if (m > tol) {
      rec(s, mi, out);
      out.push(pts[mi]);
      rec(mi, e, out);
    }
  };
  const out = [pts[0]];
  rec(0, pts.length - 1, out);
  out.push(pts[pts.length - 1]);
  return out;
}
const capPoints = (pts) => {
  let tol = 0.0005,
    s = simplify(pts, tol);
  while (s.length > 200) {
    tol *= 2;
    s = simplify(pts, tol);
  }
  return s.map(([a, b]) => [+a.toFixed(5), +b.toFixed(5)]);
};

/**
 * openPicker({ area, makes, pick, regionsHint, onDone, onCancel })
 *  area: the current CarSearch area ({include, exclude, text}); makes: ['Honda', ...] to filter pins;
 *  pick: an earlier result to restore ({shapes, parts, on, off}).
 *  onDone({ area, dealer_ids, exclude_dealer_ids, selected, with_site, state, zip, restore })
 */
export async function openPicker({ area = null, makes = [], pick = null, hosted = false, onDone, onCancel }) {
  await loadPlugin();
  const index = await loadIndex();
  const geoCore = await loadGeoCore();
  const opener = document.activeElement;
  const neverVisit = new Set(index.never_visit || []);
  const makeList = index.makes;
  const wantMakes = (makes || []).map((m) => m.toLowerCase());

  // ---- state ----
  const pins = new Map(); // id -> pin {id, lat, lng, name, city, makes[], host, fips, zip, osm, marker}
  const loaded = new Set(); // "cc0/CA"
  const st = {
    tool: 'pan',
    subtract: false,
    onlyMakes: wantMakes.length > 0,
    shapes: [], // {op, kind:'polygon'|'circle', pts|center,r, layer}
    parts: [], // {op, part (resolved), label}
    on: new Set(pick?.on || []),
    off: new Set(pick?.off || []),
  };

  // ---- DOM ----
  const root = document.createElement('div');
  root.className = 'pk-bg';
  root.innerHTML = `
  <div class="pk" role="dialog" aria-modal="true" aria-labelledby="pkT">
    <div class="pk-h">
      <div><div class="eyebrow">Search area</div><h2 id="pkT">Pick dealers on the map</h2></div>
      <button type="button" class="btn sm" id="pkX" aria-label="Close without changing the area">&times;</button>
    </div>
    <div class="pk-tools" role="toolbar" aria-label="Map tools">
      <div class="seg" role="group" aria-label="Drawing tool">
        <button type="button" data-tool="pan" aria-pressed="true" data-tip="Move and zoom the map">Move</button>
        <button type="button" data-tool="polygon" aria-pressed="false" data-tip="Click points around the dealers you want; double-click (or click the first point) to close">Polygon</button>
        <button type="button" data-tool="lasso" aria-pressed="false" data-tip="Press and drag around the dealers you want">Lasso</button>
        <button type="button" data-tool="circle" aria-pressed="false" data-tip="Press at the centre and drag out the radius">Circle</button>
      </div>
      <span class="hint pk-hint" id="pkHint" aria-live="polite"></span>
      <button type="button" class="btn sm pk-sub" id="pkSub" aria-pressed="false" data-tip="New shapes, regions and places remove dealers instead of adding them (e.g. draw SoCal, then subtract San Diego)">&minus; Subtract</button>
      <button type="button" class="btn sm" id="pkUndo" data-tip="Remove the last shape or place">Undo</button>
      <button type="button" class="btn sm" id="pkClear">Clear all</button>
      <label class="check pk-mk" ${wantMakes.length ? '' : 'hidden'}><input type="checkbox" id="pkMk" ${st.onlyMakes ? 'checked' : ''}/> Only ${esc(makes.join(', '))} dealers</label>
    </div>
    <div class="pk-side">
      <form class="pk-type" id="pkForm">
        <label class="hint" for="pkIn">Or type a place: a city, ZIP, county or region ("SoCal excluding San Diego" works)</label>
        <div class="row"><input class="input" id="pkIn" autocomplete="off" placeholder="e.g. Fresno, CA or Bay Area"/><button class="btn sm" type="submit">Add</button></div>
        <span class="hint catch" id="pkErr" role="alert"></span>
      </form>
      <div class="pk-chips" role="group" aria-label="Regions">${Object.entries(index.regions || {})
        .map(([k, r]) => `<button type="button" class="chip-q" data-region="${esc(k)}" aria-pressed="false">${esc(r.label)}</button>`)
        .join('')}</div>
      <ul class="pk-list" id="pkList" aria-label="Your area"></ul>
    </div>
    <div class="pk-map leaf" id="pkMap" aria-label="Map of dealer locations. Use the region buttons or type a place to choose dealers without a pointer."></div>
    <div class="pk-f">
      <div class="pk-count" role="status" aria-live="polite" id="pkCount">Loading dealer locations…</div>
      <div class="hint pk-src">Dealer locations from public open data (CC0)<span id="pkOsm"> and <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors (ODbL)</span>. Not every dealer is listed.${hosted ? ' Hosted demo: these are real dealer locations, but Search shows example results with fictional dealer names; none of the example offers come from the dealers you pick.' : ''}</div>
      <div class="row"><button type="button" class="btn" id="pkCancel">Cancel</button><button type="button" class="btn primary" id="pkUse" disabled>Use these dealers</button></div>
    </div>
  </div>`;
  document.body.appendChild(root);
  document.documentElement.classList.add('pk-open');
  const $ = (s) => root.querySelector(s),
    $$ = (s) => [...root.querySelectorAll(s)];

  // ---- map ----
  const map = baseMap($('#pkMap'), { scrollWheelZoom: true, doubleClickZoom: true, zoomSnap: 0.5, preferCanvas: false });
  map.setView([39.5, -98.5], 4);
  const cluster = L.markerClusterGroup({
    chunkedLoading: true,
    showCoverageOnHover: false,
    spiderfyOnMaxZoom: true,
    disableClusteringAtZoom: 12,
    zoomToBoundsOnClick: false, // zoom on cluster click only with the Move tool (handled below)
    maxClusterRadius: 48,
    iconCreateFunction: (c) => {
      const kids = c.getAllChildMarkers(),
        n = kids.length,
        sel = kids.filter((m) => m._pk && isSelected(m._pk)).length;
      return L.divIcon({
        className: '',
        html: `<div class="pk-cl ${sel ? 'has' : ''}"><b>${n}</b>${sel ? `<i>${sel}&#10003;</i>` : ''}</div>`,
        iconSize: [40, 40],
      });
    },
  });
  map.addLayer(cluster);
  cluster.on('clusterclick', (e) => {
    if (st.tool === 'pan') e.layer.zoomToBounds({ padding: [20, 20] });
  });
  const shapeLayer = L.layerGroup().addTo(map);

  // ---- selection ----
  let cache = new Map(); // id -> bool (area membership), cleared when shapes/parts change
  const makeOk = (p) => !st.onlyMakes || p.makes.some((m) => wantMakes.includes(m.toLowerCase()));
  const inShape = (s, p) => (s.kind === 'circle' ? L.latLng(p.lat, p.lng).distanceTo(s.center) <= s.r : pointInPolygon(p, s.pts));
  const ptOf = (p) => ({ lat: p.lat, lng: p.lng, fips: p.fips, state: p.state, zip: p.zip });
  function inArea(p) {
    if (cache.has(p.id)) return cache.get(p.id);
    const pt = ptOf(p);
    const add =
      st.shapes.some((s) => s.op === 'add' && inShape(s, p)) || st.parts.some((x) => x.op === 'add' && partContains(x.part, pt, x.geo));
    const v =
      add &&
      !st.shapes.some((s) => s.op === 'sub' && inShape(s, p)) &&
      !st.parts.some((x) => x.op === 'sub' && partContains(x.part, pt, x.geo));
    cache.set(p.id, v);
    return v;
  }
  const isSelected = (p) => st.on.has(p.id) || (!st.off.has(p.id) && makeOk(p) && inArea(p));
  const canRead = (p) => !!p.host && !neverVisit.has(p.host);

  function pinIcon(p) {
    const sel = isSelected(p),
      off = st.off.has(p.id);
    return L.divIcon({
      className: '',
      iconSize: [14, 14],
      html: `<span class="pk-pin ${sel ? 'sel' : ''} ${off ? 'off' : ''} ${p.host ? 'web' : 'noweb'}"></span>`,
    });
  }
  function tipHTML(p) {
    const sel = isSelected(p);
    return `<b>${esc(p.name)}</b><br>${esc([p.city, p.state].filter(Boolean).join(', '))}${p.makes.length ? ' · ' + esc(p.makes.join(', ')) : ''}<br>${p.host ? (canRead(p) ? esc(p.host) : esc(p.host) + ' (never visited)') : '<span class="faint">no website listed</span>'}<br><span class="faint">${sel ? 'Selected: click to remove' : 'Click to add'}${p.osm ? ' · © OpenStreetMap' : ''}</span>`;
  }
  function addPins(rows, lic, state) {
    const ms = [];
    for (const [id, lat, lng, name, city, mk, host, fips, zip] of rows) {
      if (pins.has(id)) continue;
      const p = { id, lat, lng, name, city, state, makes: mk.map((i) => makeList[i]), host, fips, zip, osm: lic === 'osm' };
      pins.set(id, p);
      if (!makeOkForDisplay(p)) continue;
      ms.push(makeMarker(p));
    }
    cluster.addLayers(ms);
  }
  const makeOkForDisplay = (p) => !st.onlyMakes || makeOk(p) || st.on.has(p.id);
  function makeMarker(p) {
    const m = L.marker([p.lat, p.lng], { icon: pinIcon(p), keyboard: false, riseOnHover: true });
    m._pk = p;
    p.marker = m;
    m.bindTooltip(() => tipHTML(p), { direction: 'top', offset: [0, -6], className: 'pk-tip' });
    m.on('click', () => {
      if (st.tool !== 'pan') return;
      toggle(p);
    });
    return m;
  }
  function toggle(p) {
    const was = isSelected(p);
    if (was) {
      st.on.delete(p.id);
      if (isSelected(p)) st.off.add(p.id);
    } else {
      st.off.delete(p.id);
      if (!isSelected(p)) st.on.add(p.id);
    }
    p.marker.setIcon(pinIcon(p));
    p.marker.setTooltipContent(tipHTML(p));
    cluster.refreshClusters(p.marker);
    refreshCount();
  }
  function restyleAll() {
    cache = new Map();
    // rebuild the visible set if the make filter changed; otherwise just restyle
    const want = [...pins.values()].filter(makeOkForDisplay);
    const have = new Set(cluster.getLayers().map((m) => m._pk.id));
    const add = [],
      rm = [];
    for (const p of want) {
      if (!have.has(p.id)) add.push(p.marker || makeMarker(p));
    }
    const wantIds = new Set(want.map((p) => p.id));
    for (const m of cluster.getLayers()) if (!wantIds.has(m._pk.id)) rm.push(m);
    if (rm.length) cluster.removeLayers(rm);
    if (add.length) cluster.addLayers(add);
    for (const p of want) p.marker.setIcon(pinIcon(p));
    cluster.refreshClusters();
    refreshCount();
    drawList();
  }
  let last = { sel: [], site: [] };
  function refreshCount() {
    const sel = [...pins.values()].filter(isSelected),
      site = sel.filter(canRead);
    last = { sel, site };
    const states = [...loaded].length ? '' : '';
    $('#pkCount').innerHTML = sel.length
      ? `<b>${sel.length.toLocaleString()}</b> dealer${sel.length === 1 ? '' : 's'} selected <span class="faint">(${site.length.toLocaleString()} with websites we can read)</span>${site.length > MAX_IDS ? ` <span class="catch">Only the ${MAX_IDS} nearest the middle of your area will be searched (the most one search reads).</span>` : ''}`
      : '<span class="faint">No dealers selected yet: draw a shape, pick a region or type a place.</span>' + states;
    const use = $('#pkUse');
    use.disabled = !site.length;
    use.textContent = site.length ? `Use these ${Math.min(site.length, MAX_IDS).toLocaleString()} dealers` : 'Use these dealers';
    $('#pkOsm').hidden = ![...pins.values()].some((p) => p.osm);
  }

  // ---- loading pins by state, as the map moves ----
  const pad = (b, k) => [b[0] - k, b[1] - k, b[2] + k, b[3] + k];
  async function loadVisible() {
    const b = map.getBounds(),
      view = [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()];
    const need = Object.entries(index.states)
      .filter(([s, v]) => {
        const x = pad(v.bbox, 0.3);
        return x[0] <= view[2] && x[2] >= view[0] && x[1] <= view[3] && x[3] >= view[1];
      })
      .map(([s]) => s);
    const todo = [];
    for (const s of need)
      for (const lic of ['cc0', 'osm'])
        if (index.states[s][lic] && !loaded.has(`${lic}/${s}`)) {
          loaded.add(`${lic}/${s}`);
          todo.push([lic, s]);
        }
    if (!todo.length) return;
    $('#pkCount').insertAdjacentHTML('beforeend', ' <span class="faint pk-ld">Loading…</span>');
    await Promise.all(
      todo.map(([lic, s]) =>
        getJSON(`${DATA}dir/${lic}/${s}.json`)
          .then((j) => addPins(j.rows, lic, s))
          .catch(() => loaded.delete(`${lic}/${s}`)),
      ),
    );
    cache = new Map();
    refreshCount();
  }
  map.on('moveend', loadVisible);

  // ---- shapes and places ----
  const shapeStyle = (op) =>
    op === 'add'
      ? { color: '#7FD3DC', weight: 2, fillColor: '#7FD3DC', fillOpacity: 0.08 }
      : { color: '#D7707A', weight: 2, dashArray: '6 5', fillColor: '#D7707A', fillOpacity: 0.12 };
  function addShape(s) {
    s.layer =
      s.kind === 'circle'
        ? L.circle(s.center, { radius: s.r, ...shapeStyle(s.op), interactive: false })
        : L.polygon(s.pts, { ...shapeStyle(s.op), interactive: false });
    s.layer.addTo(shapeLayer);
    st.shapes.push(s);
    restyleAll();
  }
  async function addPart(part, op, label) {
    const geo = part.city || part.zip ? await loadGeoFull() : geoCore;
    const v = validateArea({ include: [part], exclude: [] }, geo);
    if (!v.area.include.length) throw new Error(v.errors[0] || 'unknown place');
    const r = v.area.include[0];
    const x = { op, part: r, geo, label: label || describePart(r) };
    if (r._lat != null)
      x.layer = L.circle([r._lat, r._lng], { radius: r.radius_miles * 1609.34, ...shapeStyle(op), interactive: false }).addTo(shapeLayer);
    st.parts.push(x);
    restyleAll();
    return x;
  }
  const describePart = (p) =>
    p.polygon
      ? 'Drawn area'
      : p.zip
        ? `${p.zip} · ${p.radius_miles} mi`
        : p.city
          ? `${p.city}, ${p.state} · ${p.radius_miles} mi`
          : p.county
            ? `${p.county} County, ${p.state}`
            : p.region
              ? index.regions?.[p.region]?.label || p.region
              : p.state || '?';
  function drawList() {
    const items = [
      ...st.parts.map((x, i) => ({ t: 'part', i, op: x.op, label: x.label })),
      ...st.shapes.map((s, i) => ({
        t: 'shape',
        i,
        op: s.op,
        label: s.kind === 'circle' ? `Circle · ${(s.r / 1609.34).toFixed(0)} mi` : 'Drawn shape',
      })),
    ];
    const forced = st.on.size + st.off.size;
    $('#pkList').innerHTML =
      items
        .map(
          (x) =>
            `<li class="${x.op}"><span>${x.op === 'add' ? '+' : '&minus;'} ${esc(x.label)}</span><button type="button" class="btn ghost sm" data-rm="${x.t}:${x.i}" aria-label="Remove ${esc(x.label)}">&times;</button></li>`,
        )
        .join('') +
      (forced
        ? `<li class="hint">${st.on.size ? `+${st.on.size} clicked on` : ''}${st.on.size && st.off.size ? ', ' : ''}${st.off.size ? `${st.off.size} clicked off` : ''} <button type="button" class="btn ghost sm" data-rm="forced">reset clicks</button></li>`
        : '');
    $$('[data-region]').forEach((b) => b.setAttribute('aria-pressed', String(st.parts.some((x) => x.part.region === b.dataset.region))));
  }
  function removeItem(key) {
    if (key === 'forced') {
      st.on.clear();
      st.off.clear();
      return restyleAll();
    }
    const [t, i] = key.split(':');
    const arr = t === 'part' ? st.parts : st.shapes;
    const [x] = arr.splice(+i, 1);
    if (x?.layer) shapeLayer.removeLayer(x.layer);
    restyleAll();
  }
  function fitTo(boundsPts) {
    if (boundsPts.length) map.fitBounds(L.latLngBounds(boundsPts).pad(0.15), { maxZoom: 11 });
  }
  function fitSelection() {
    const pts = [...pins.values()].filter(isSelected).map((p) => [p.lat, p.lng]);
    if (pts.length) fitTo(pts);
  }

  // ---- drawing (pointer events on the map container; works for mouse, pen and touch) ----
  const el = $('#pkMap');
  let draft = null; // {kind, pts|center, layer, guide}
  const ll = (e) => map.mouseEventToLatLng(e);
  const HINTS = {
    pan: '',
    polygon: 'Click points around the dealers you want; double-click (or click the first point) to finish. Esc cancels.',
    lasso: 'Press and drag around the dealers you want, then let go.',
    circle: 'Press at the centre and drag out the radius.',
  };
  function setTool(t) {
    st.tool = t;
    const h = $('#pkHint');
    if (h) h.textContent = HINTS[t] || '';
    cancelDraft();
    $$('[data-tool]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === t)));
    el.classList.toggle('drawing', t !== 'pan');
    if (t === 'pan') {
      map.dragging.enable();
      map.doubleClickZoom.enable();
    } else {
      map.dragging.disable();
      map.doubleClickZoom.disable();
    }
  }
  function cancelDraft() {
    if (draft) {
      shapeLayer.removeLayer(draft.layer);
      draft.guide && shapeLayer.removeLayer(draft.guide);
      draft = null;
    }
  }
  const op = () => (st.subtract ? 'sub' : 'add');
  el.addEventListener('pointerdown', (e) => {
    if (st.tool === 'pan' || e.button > 0 || e.target.closest('.leaflet-control')) return;
    const p = ll(e);
    if (st.tool === 'lasso') {
      el.setPointerCapture(e.pointerId);
      draft = { kind: 'lasso', pts: [[p.lat, p.lng]], last: map.mouseEventToContainerPoint(e) };
      draft.layer = L.polyline(draft.pts, shapeStyle(op())).addTo(shapeLayer);
    } else if (st.tool === 'circle') {
      el.setPointerCapture(e.pointerId);
      draft = { kind: 'circle', center: p };
      draft.layer = L.circle(p, { radius: 1, ...shapeStyle(op()) }).addTo(shapeLayer);
    } else if (st.tool === 'polygon') {
      if (!draft) {
        draft = { kind: 'polygon', pts: [] };
        draft.layer = L.polyline([], shapeStyle(op())).addTo(shapeLayer);
        draft.guide = L.polyline([], { ...shapeStyle(op()), dashArray: '4 4', weight: 1 }).addTo(shapeLayer);
      }
      const first = draft.pts[0];
      if (first && draft.pts.length >= 3 && map.latLngToContainerPoint(first).distanceTo(map.mouseEventToContainerPoint(e)) < 12)
        return finishPolygon();
      draft.pts.push([p.lat, p.lng]);
      draft.layer.setLatLngs(draft.pts);
    }
    e.preventDefault();
  });
  el.addEventListener('pointermove', (e) => {
    if (!draft) return;
    const p = ll(e);
    if (draft.kind === 'lasso') {
      const cp = map.mouseEventToContainerPoint(e);
      if (cp.distanceTo(draft.last) < 4) return;
      draft.last = cp;
      draft.pts.push([p.lat, p.lng]);
      draft.layer.setLatLngs(draft.pts);
    } else if (draft.kind === 'circle') {
      draft.layer.setRadius(draft.center.distanceTo(p));
      draft.layer
        .bindTooltip(`${(draft.center.distanceTo(p) / 1609.34).toFixed(0)} mi`, {
          permanent: true,
          direction: 'center',
          className: 'pk-tip',
        })
        .openTooltip();
    } else if (draft.kind === 'polygon' && draft.pts.length) draft.guide.setLatLngs([draft.pts[draft.pts.length - 1], [p.lat, p.lng]]);
  });
  el.addEventListener('pointerup', () => {
    if (!draft) return;
    if (draft.kind === 'lasso') {
      const pts = draft.pts;
      cancelDraft();
      if (pts.length >= 3) addShape({ op: op(), kind: 'polygon', pts: capPoints(pts) });
    } else if (draft.kind === 'circle') {
      const c = draft.center,
        r = draft.layer.getRadius();
      cancelDraft();
      if (r > 300) addShape({ op: op(), kind: 'circle', center: c, r });
    }
  });
  el.addEventListener('dblclick', (e) => {
    if (draft?.kind === 'polygon') {
      e.preventDefault();
      finishPolygon();
    }
  });
  function finishPolygon() {
    // a double-click also fired two pointerdowns at the same spot: drop the duplicate points
    const pts = draft.pts.filter((p, i, a) => i === 0 || Math.abs(p[0] - a[i - 1][0]) + Math.abs(p[1] - a[i - 1][1]) > 1e-6);
    cancelDraft();
    if (pts.length >= 3) addShape({ op: op(), kind: 'polygon', pts: capPoints(pts) });
  }

  // ---- controls ----
  $$('[data-tool]').forEach((b) => (b.onclick = () => setTool(b.dataset.tool)));
  $('#pkSub').onclick = () => {
    st.subtract = !st.subtract;
    $('#pkSub').setAttribute('aria-pressed', String(st.subtract));
    root.querySelector('.pk').classList.toggle('subtracting', st.subtract);
  };
  $('#pkUndo').onclick = () => {
    const lastShape = st.shapes.length ? st.shapes[st.shapes.length - 1] : null,
      lastPart = st.parts.length ? st.parts[st.parts.length - 1] : null;
    if (draft) return cancelDraft();
    if (lastShape) removeItem(`shape:${st.shapes.length - 1}`);
    else if (lastPart) removeItem(`part:${st.parts.length - 1}`);
  };
  $('#pkClear').onclick = () => {
    cancelDraft();
    shapeLayer.clearLayers();
    st.shapes = [];
    st.parts = [];
    st.on.clear();
    st.off.clear();
    restyleAll();
  };
  if ($('#pkMk'))
    $('#pkMk').onchange = (e) => {
      st.onlyMakes = e.target.checked;
      restyleAll();
    };
  $('#pkList').onclick = (e) => {
    const b = e.target.closest('[data-rm]');
    if (b) removeItem(b.dataset.rm);
  };
  $$('[data-region]').forEach(
    (b) =>
      (b.onclick = async () => {
        const k = b.dataset.region,
          i = st.parts.findIndex((x) => x.part.region === k);
        if (i >= 0) return removeItem(`part:${i}`);
        try {
          await addPart({ region: k }, op());
          await zoomToState(index.regions[k]?.state);
          fitSelection();
        } catch (err) {
          $('#pkErr').textContent = err.message;
        }
      }),
  );
  async function zoomToState(s) {
    const v = index.states[s];
    if (v) {
      map.fitBounds([
        [v.bbox[0], v.bbox[1]],
        [v.bbox[2], v.bbox[3]],
      ]);
      await loadVisible();
    }
  }
  $('#pkForm').onsubmit = async (e) => {
    e.preventDefault();
    const t = $('#pkIn').value.trim();
    $('#pkErr').textContent = '';
    if (!t) return;
    $('#pkErr').textContent = 'Looking it up…';
    try {
      const geo = await loadGeoFull();
      const a = parseAreaText(t, geo);
      if (!a) throw new Error(`Couldn't place "${t}". Try a city and state ("Fresno, CA"), a ZIP, a county or a region.`);
      const o = op();
      for (const p of a.include) await addPart(plainArea({ include: [p], exclude: [] }).include[0], o);
      for (const p of a.exclude) await addPart(plainArea({ include: [p], exclude: [] }).include[0], o === 'add' ? 'sub' : 'add');
      $('#pkIn').value = '';
      $('#pkErr').textContent = '';
      const first = a.include[0];
      if (first?._lat != null) {
        map.setView([first._lat, first._lng], 9);
        await loadVisible();
      } else await zoomToState(first?.state || (first?.region && index.regions[first.region]?.state));
      fitSelection();
    } catch (err) {
      $('#pkErr').textContent = err.message;
    }
  };

  // ---- restore the current area ----
  async function restore() {
    if (pick?.shapes)
      for (const s of pick.shapes)
        addShape(
          s.kind === 'circle'
            ? { op: s.op, kind: 'circle', center: L.latLng(s.center), r: s.r }
            : { op: s.op, kind: 'polygon', pts: s.pts },
        );
    const inc = area?.include || [],
      exc = area?.exclude || [];
    for (const [list, o] of [
      [inc, 'add'],
      [exc, 'sub'],
    ])
      for (const p of list) {
        if (p.polygon) {
          if (!pick?.shapes) addShape({ op: o, kind: 'polygon', pts: p.polygon });
          continue;
        }
        if (p.lat != null && p.radius_miles && !p.zip && !p.city) {
          if (!pick?.shapes) addShape({ op: o, kind: 'circle', center: L.latLng(p.lat, p.lng), r: p.radius_miles * 1609.34 });
          continue;
        }
        try {
          await addPart(p, o);
        } catch {
          /* unknown part: leave it out */
        }
      }
  }
  await restore();
  // first view: the area, else the US
  const sel0 = [...st.parts.map((x) => x.part), ...st.shapes];
  const c0 = st.parts.find((x) => x.part._lat != null)?.part;
  if (st.shapes.length)
    map.fitBounds(
      L.featureGroup(st.shapes.map((s) => s.layer))
        .getBounds()
        .pad(0.2),
    );
  else if (c0) map.setView([c0._lat, c0._lng], 9);
  else if (st.parts[0]) {
    const s = st.parts[0].part.state || index.regions?.[st.parts[0].part.region]?.state;
    if (s && index.states[s])
      map.fitBounds([
        [index.states[s].bbox[0], index.states[s].bbox[1]],
        [index.states[s].bbox[2], index.states[s].bbox[3]],
      ]);
  }
  await loadVisible();
  if (sel0.length && !st.shapes.length) fitSelection();
  restyleAll();
  setTimeout(() => map.invalidateSize(), 50);

  // ---- finish ----
  function result() {
    const o = (x) => (x === 'add' ? 'include' : 'exclude');
    const area2 = { include: [], exclude: [], text: null };
    for (const x of st.parts) area2[o(x.op)].push(plainArea({ include: [x.part], exclude: [] }).include[0]);
    for (const s of st.shapes)
      area2[o(s.op)].push(s.kind === 'circle' ? { polygon: circlePolygon(s.center, s.r / 1609.34) } : { polygon: s.pts });
    const inc = [
      ...st.parts.filter((x) => x.op === 'add').map((x) => x.label),
      ...st.shapes
        .filter((s) => s.op === 'add')
        .map((s) => (s.kind === 'circle' ? `a ${(s.r / 1609.34).toFixed(0)}-mile circle` : 'a drawn area')),
    ];
    const exc = [
      ...st.parts.filter((x) => x.op === 'sub').map((x) => x.label),
      ...st.shapes
        .filter((s) => s.op === 'sub')
        .map((s) => (s.kind === 'circle' ? `a ${(s.r / 1609.34).toFixed(0)}-mile circle` : 'a drawn area')),
    ];
    area2.text = (inc.join(' + ') || 'Dealers picked on the map') + (exc.length ? ', excluding ' + exc.join(', ') : '');
    if (area2.text.length > 120) area2.text = area2.text.slice(0, 117) + '…';
    // ids: dealers with a website we can read, nearest the middle first (capped)
    const site = last.site;
    const mid = site.length
      ? { lat: site.reduce((a, p) => a + p.lat, 0) / site.length, lng: site.reduce((a, p) => a + p.lng, 0) / site.length }
      : null;
    const near = mid
      ? site.slice().sort((a, b) => Math.hypot(a.lat - mid.lat, a.lng - mid.lng) - Math.hypot(b.lat - mid.lat, b.lng - mid.lng))
      : site;
    const ids = near.slice(0, MAX_IDS).map((p) => p.id);
    // a representative state and ZIP (sales tax estimate): the selected dealer nearest the middle
    const rep = near[0];
    if (!area2.include.length && ids.length) area2.include.push({ polygon: circlePolygon(mid, 5) });
    return {
      area: area2,
      dealer_ids: ids,
      exclude_dealer_ids: [...st.off],
      selected: last.sel.length,
      with_site: site.length,
      state: rep?.state ?? null,
      zip: rep?.zip ?? null,
      center: mid,
      restore: {
        shapes: st.shapes.map((s) =>
          s.kind === 'circle'
            ? { op: s.op, kind: 'circle', center: { lat: s.center.lat, lng: s.center.lng }, r: s.r }
            : { op: s.op, kind: 'polygon', pts: s.pts },
        ),
        on: [...st.on],
        off: [...st.off],
      },
    };
  }
  function close(r) {
    map.remove();
    root.remove();
    document.documentElement.classList.remove('pk-open');
    removeEventListener('keydown', onKey, true);
    opener?.focus?.();
    if (r) onDone?.(r);
    else onCancel?.();
  }
  $('#pkUse').onclick = () => close(result());
  $('#pkX').onclick = $('#pkCancel').onclick = () => close(null);
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      if (draft) cancelDraft();
      else if (st.tool !== 'pan') setTool('pan');
      else close(null);
    }
    if (e.key === 'Enter' && draft?.kind === 'polygon' && document.activeElement === el) finishPolygon();
    if (e.key === 'Tab') {
      // keep focus inside the dialog
      const f = $$('button:not([disabled]), input, a[href], [tabindex="0"]').filter((x) => x.offsetParent);
      if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) {
        e.preventDefault();
        f[f.length - 1].focus();
      } else if (!e.shiftKey && document.activeElement === f[f.length - 1]) {
        e.preventDefault();
        f[0].focus();
      }
    }
  };
  addEventListener('keydown', onKey, true);
  $('#pkIn').focus();
}
