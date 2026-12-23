import { $, L, MODES, S, baseMap, centerFor, clamp, drawArea, esc, okCoord, spread, usd } from './util.js';
import { demoBanner, renderSearch } from './intake.js';
import { go, view } from './shell.js';
import { advertised, dataInfo, dataNoteLine, trueMo } from './offers.js';
import { loadSearch } from './data.js';

/* ---------------- live run (agents on a real street map) ---------------- */
function renderRun() {
  const s = S.search;
  if (!s) return renderSearch();
  const dealers = S.dealers.filter(okCoord);
  const center = centerFor(s, dealers);
  const nA = clamp(s.run.agents || 6, 1, 16);
  const km = (a, b) => {
    const dy = (a[0] - b[0]) * 111,
      dx = (a[1] - b[1]) * 111 * Math.cos((a[0] * Math.PI) / 180);
    return Math.hypot(dx, dy);
  };
  const pts = dealers.map((d) => ({ d, ll: [d.lat, d.lng] }));
  // Schedule: nearest dealers first; each agent takes the next queued dealer when it frees up.
  const order = [...pts].sort((a, b) => km(a.ll, center) - km(b.ll, center));
  const maxKm = Math.max(...order.map((x) => km(x.ll, center)), 1);
  const free = Array(nA).fill(0),
    pos = Array.from({ length: nA }, () => center),
    jobs = [];
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (const x of order) {
    const a = free.indexOf(Math.min(...free));
    const travel = 0.25 + (km(pos[a], x.ll) / maxKm) * 0.9;
    const read =
      x.d.access === 'blocked' ? 0.6 : (x.d.access === 'images' ? 1.6 : 1) * (0.9 + rnd() * 1.2) + (x.d.offers_found || 0) * 0.04;
    jobs.push({ ...x, a, prev: pos[a], t0: free[a], t1: free[a] + travel, t2: free[a] + travel + read });
    free[a] += travel + read;
    pos[a] = x.ll;
  }
  const rawEnd = Math.max(...free),
    DUR = 15000,
    scale = DUR / 1000 / rawEnd;
  jobs.forEach((j) => {
    j.t0 *= scale;
    j.t1 *= scale;
    j.t2 *= scale;
  });
  const sumOffers = S.dealers.reduce((a, d) => a + (d.offers_found || 0), 0) || 1;
  const offersTotal = s.run.offers_found ?? sumOffers;

  view.innerHTML = `
  <div class="res-head">
    <div><div class="eyebrow">02 · Live run · ${dataInfo(s).real ? 'example' : 'simulated example'}</div><h1>${esc(s.title)}</h1>
    <p class="lede" style="margin:0">${nA} agents read dealer websites in parallel. ${dataInfo(s).real ? 'An example run built from real ads' : 'A simulated run'}, shown in 15 seconds (a real one takes about ${s.run.minutes} minutes).</p>${dataNoteLine(s)}${demoBanner(s)}</div>
    <div class="run-actions"><button class="btn" id="replayBtn" hidden>Replay</button><button class="btn primary" id="skipBtn" data-tip="Jump straight to the results (S)">Skip to results &rarr;</button></div>
  </div>
  <div class="counters" role="status" aria-live="off">
    <div class="counter"><div class="k">Elapsed <span class="info" role="button" tabindex="0" aria-expanded="false" aria-label="What is this?" data-tip="Time in the example run. It is shown sped up.">?</span></div><div class="v" id="cTime">0:00</div></div>
    <div class="counter"><div class="k">Agents working</div><div class="v" id="cAgents">0<small>/${nA}</small></div></div>
    <div class="counter"><div class="k">Dealers read <span class="info" role="button" tabindex="0" aria-expanded="false" aria-label="What is this?" data-tip="Dealer websites fully read so far, out of all dealers found in your area">?</span></div><div class="v" id="cDealers">0<small>/${S.dealers.length}</small></div></div>
    <div class="counter"><div class="k">Offers found</div><div class="v" id="cOffers">0</div></div>
    <div class="counter"><div class="k">Blocked <span class="info" role="button" tabindex="0" aria-expanded="false" aria-label="What is this?" data-tip="Sites that refused automated reading. Car-tographer skips them politely and never forces its way in.">?</span></div><div class="v" id="cBlocked">0</div></div>
  </div>
  <div class="run-grid">
    <section class="panel" aria-label="Agent map">
      <div class="panel-h"><h3>Agent map · ${esc(s.area.label || s.area.text || '')}${s.area.radius_miles ? ` · ${s.area.radius_miles} mi` : ''}</h3>
        <div class="legend"><span><i class="sw" style="background:var(--queued)"></i>Queued</span><span><i class="sw" style="background:var(--reading)"></i>Reading</span><span><i class="sw" style="background:var(--done)"></i>&check; Done</span><span><i class="sw" style="background:var(--crit-mark)"></i>&times; Blocked</span></div></div>
      <div class="progress"><div id="prog"></div></div>
      <div class="leaf run-leaf" id="runMap" role="img" aria-label="Street map of ${S.dealers.length} dealers with agents visiting them"></div>
      <div class="lanes" id="lanes"></div>
    </section>
    <section class="panel" aria-label="Agent log">
      <div class="panel-h"><h3>Agent log</h3><span class="hint" id="logCount">0 events</span></div>
      <div class="log" id="log" role="log" aria-live="polite" aria-relevant="additions"></div>
    </section>
  </div>`;

  const log = $('#log');
  const map = baseMap($('#runMap'));
  map.fitBounds(L.latLngBounds([center, ...pts.map((x) => x.ll)]).pad(0.08));
  // Offset overlapping dealers once, at the fitted zoom, and use those spots for the whole replay.
  spread(
    map,
    jobs.map((j) => ({ latlng: L.latLng(j.ll), set: (ll) => (j.p = ll) })),
    [14, 14],
    30,
  );
  const P = (j) => j.p;
  const prevP = (j) => {
    const pj = jobs.find((x) => x.ll === j.prev);
    return pj ? pj.p : L.latLng(center);
  };
  jobs.forEach((j) => (j.from = prevP(j)));
  L.marker(center, {
    interactive: false,
    keyboard: false,
    icon: L.divIcon({ className: 'hub-ic', html: '<span class="hub"><i></i><b>Coordinator</b></span>', iconSize: null }),
  }).addTo(map);
  const trailG = L.layerGroup().addTo(map),
    dotG = L.layerGroup().addTo(map),
    agentG = L.layerGroup().addTo(map);
  jobs.forEach((j) => {
    j.line = L.polyline([j.from, P(j)], { color: 'var(--line-strong)', weight: 1.5, opacity: 0, interactive: false });
    j.line.addTo(trailG);
    j.dot = L.circleMarker(P(j), {
      radius: 6,
      color: 'var(--map-bg)',
      weight: 2,
      fillColor: 'var(--queued)',
      fillOpacity: 1,
      className: 'rdot',
    }).addTo(dotG);
    j.dot.bindTooltip(esc(j.d.name), { permanent: true, direction: 'right', offset: [8, 0], className: 'dtip' });
    j.dot.on('mouseover', () => j.dot.getTooltip()?.getElement()?.classList.add('on'));
    j.dot.on('mouseout', () => {
      if (!['reading', 'blocked'].includes(j.st)) j.dot.getTooltip()?.getElement()?.classList.remove('on');
    });
  });
  const agents = Array.from({ length: nA }, (_, a) =>
    L.marker(center, {
      interactive: false,
      keyboard: false,
      icon: L.divIcon({ className: 'agent-ic', html: `<span class="agent"><i></i>A${a + 1}</span>`, iconSize: null }),
    }).addTo(agentG),
  );

  const events = [];
  const fmtT = (ms) => {
    const sec = Math.round((ms / DUR) * s.run.minutes * 60);
    return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  };
  events.push({
    t: 0,
    html: `<span class="ag">LEAD</span><span>Found ${S.dealers.length} dealers ${s.area.radius_miles ? `within ${s.area.radius_miles} mi` : 'in the search area'}. Dispatching ${nA} agents.</span>`,
  });
  jobs.forEach((j) => {
    const A = `<span class="ag">A${j.a + 1}</span>`;
    events.push({
      t: j.t0 * 1000,
      html: `${A}<span>&rarr; ${esc(j.d.name)} <span class="faint">(${esc(j.d.city)})</span>: opening specials page</span>`,
    });
    if (j.d.access === 'blocked')
      events.push({
        t: j.t2 * 1000,
        html: `${A}<span class="bad">&times; ${esc(j.d.name)}: site blocks automated reading. Skipped politely.</span>`,
      });
    else {
      const best = S.offers.filter((o) => o.dealer_id === j.d.id).sort((a, b) => trueMo(a) - trueMo(b))[0];
      if (best?.catches?.length)
        events.push({
          t: (j.t1 + (j.t2 - j.t1) * 0.6) * 1000,
          html: `${A}<span class="catch">! ${esc(best.vehicle.model)} ${esc(best.vehicle.trim)}${advertised(best) != null ? ` ad ${usd(advertised(best))}/mo &rarr; true ${usd(trueMo(best))}/mo` : ''}: ${esc(best.catches[0])}</span>`,
        });
      events.push({
        t: j.t2 * 1000,
        html: `${A}<span class="ok">&check; ${esc(j.d.name)}: ${j.d.offers_found || 0} offers${j.d.access === 'images' ? ', read from ad images' : ''}</span>`,
      });
    }
  });
  events.push({
    t: DUR,
    html: `<span class="ag">LEAD</span><span>Worked out true costs and ranked ${offersTotal} offers by true monthly cost. Done.</span>`,
  });
  events.sort((a, b) => a.t - b.t);

  const DOT = {
    queued: ['var(--queued)', 6],
    travel: ['var(--queued)', 6],
    reading: ['var(--reading)', 9],
    done: ['var(--done)', 6],
    blocked: ['var(--crit-mark)', 7],
  };
  let start = null,
    raf = 0,
    ei = 0,
    done = false,
    autoNav = 0;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  function frame(now) {
    if (!log.isConnected) return; // view was replaced; stop quietly
    if (start == null) start = now;
    const t = Math.min(now - start, DUR),
      ts = t / 1000;
    let read = 0,
      blocked = 0,
      offers = 0,
      busy = 0;
    const lanes = Array(nA).fill(null);
    const perAgent = jobs.reduce((m, j) => ((m[j.a] = (m[j.a] || 0) + 1), m), []);
    jobs.forEach((j) => {
      let st = 'queued';
      if (ts >= j.t2) st = j.d.access === 'blocked' ? 'blocked' : 'done';
      else if (ts >= j.t1) st = 'reading';
      else if (ts >= j.t0) st = 'travel';
      if (j.st !== st) {
        j.st = st;
        const [fill, r] = DOT[st];
        j.dot.setStyle({ fillColor: fill });
        j.dot.setRadius(r);
        j.dot.getElement()?.classList.toggle('pulse', st === 'reading');
        j.dot
          .getTooltip()
          ?.getElement()
          ?.classList.toggle('on', st === 'reading' || st === 'blocked');
        j.dot
          .getTooltip()
          ?.getElement()
          ?.classList.toggle('blk', st === 'blocked');
        const live = st === 'travel' || st === 'reading';
        j.line.setStyle({
          color: live ? 'var(--reading)' : 'var(--line-strong)',
          opacity: st === 'queued' ? 0 : live ? 0.9 : 0.55,
          dashArray: st === 'travel' ? '4 4' : null,
        });
      }
      if (st === 'done') {
        read++;
        offers += j.d.offers_found || 0;
      }
      if (st === 'blocked') blocked++; // a blocked site was visited, not read (matches the results' 'N of M dealers read')
      if (st === 'travel' || st === 'reading') {
        lanes[j.a] = { j, st };
        busy++;
      }
    });
    for (let a = 0; a < nA; a++) {
      const Ln = lanes[a];
      let ll = L.latLng(center);
      if (Ln) {
        const j = Ln.j;
        if (Ln.st === 'travel') {
          const f = (ts - j.t0) / (j.t1 - j.t0);
          ll = L.latLng(j.from.lat + (P(j).lat - j.from.lat) * f, j.from.lng + (P(j).lng - j.from.lng) * f);
        } else ll = P(j);
      } else {
        const last = jobs.filter((j) => j.a === a && ts >= j.t2).pop();
        if (last && !done) ll = P(last);
      }
      agents[a].setLatLng(ll);
      const el = agents[a].getElement();
      if (el) el.style.opacity = Ln || done ? 1 : 0.45;
    }
    $('#lanes').innerHTML = lanes
      .map(
        (Ln, a) =>
          `<div class="lane"><b>Agent ${a + 1}</b> <span class="faint">· ${perAgent[a] || 0} dealer${perAgent[a] === 1 ? '' : 's'}</span> ${Ln ? `${Ln.st === 'travel' ? '&rarr;' : '&#9673;'} ${esc(Ln.j.d.name)}` : `<span class="faint">${done || ts > 0.5 ? 'idle' : 'starting'}</span>`}</div>`,
      )
      .join('');
    $('#cTime').textContent = fmtT(t);
    $('#cAgents').innerHTML = `${busy}<small>/${nA}</small>`;
    $('#cDealers').innerHTML = `${read}<small>/${S.dealers.length}</small>`;
    $('#cOffers').textContent = Math.round((offers / sumOffers) * offersTotal);
    $('#cBlocked').textContent = blocked;
    $('#prog').style.width = (t / DUR) * 100 + '%';
    let added = false;
    while (ei < events.length && events[ei].t <= t) {
      const e = events[ei++],
        div = document.createElement('div');
      div.className = 'ln';
      div.innerHTML = `<span class="ts">${fmtT(e.t)}</span>${e.html}`;
      log.appendChild(div);
      added = true;
    }
    if (added) {
      log.scrollTop = log.scrollHeight;
      $('#logCount').textContent = ei + ' events';
    }
    if (t < DUR) raf = requestAnimationFrame(frame);
    else finish();
  }
  function finish() {
    if (done) return;
    done = true;
    $('#skipBtn').innerHTML = 'View ranked results &rarr;';
    $('#skipBtn').dataset.tip = 'Open the results (S)';
    $('#replayBtn').hidden = false;
    $('#cAgents').innerHTML = `0<small>/${nA}</small>`;
    agents.forEach((m) => m.setLatLng(center));
    autoNav = setTimeout(() => go('#/results/' + s.id), 2500);
  }
  function skip() {
    if (done) return go('#/results/' + s.id);
    cancelAnimationFrame(raf);
    start = performance.now() - DUR;
    frame(performance.now());
  }
  $('#skipBtn').onclick = () => (done ? go('#/results/' + s.id) : (cancelAnimationFrame(raf), go('#/results/' + s.id)));
  $('#replayBtn').onclick = () => {
    clearTimeout(autoNav);
    S.cleanup?.();
    S.cleanup = null;
    renderRun();
  };
  S.skip = () => (done ? go('#/results/' + s.id) : skip());
  if (reduce) {
    start = performance.now() - DUR;
    frame(performance.now());
  } else raf = requestAnimationFrame(frame);
  S.cleanup = () => {
    cancelAnimationFrame(raf);
    clearTimeout(autoNav);
    S.skip = null;
    map.remove();
  };
}

/* ---------------- live run (local engine, Server-Sent Events) ---------------- */
const isDemoId = (id) => S.searches.some((x) => x.id === id);
const modeLabel = () => (S.apiMode === 'dry-run' ? 'Engine dry run · fictional data' : 'Local engine · live search');
const laneName = (letter) => {
  const m = /^[A-Za-z]?(\d+)$/.exec(String(letter));
  return m ? `Agent ${m[1]}` : `Agent ${letter}`;
};
function renderLiveRun(id) {
  const evUrl = `/api/runs/${encodeURIComponent(id)}/events`;
  view.innerHTML = `
  <div class="res-head">
    <div><div class="eyebrow">02 · Live run${S.apiMode === 'dry-run' ? ' · engine dry run' : ''}</div><h1 id="lvTitle">Starting search…</h1>
    <p class="lede" style="margin:0" id="lvLede">${esc(modeLabel())}. Agents read dealer websites in parallel, politely and read-only.</p></div>
    <div class="run-actions"><button class="btn" id="stopBtn" data-tip="Stop now. The agent ranks what it has found so far.">Stop</button><button class="btn primary" id="toResults" hidden>View ranked results &rarr;</button></div>
  </div>
  <div class="notice" id="lvMsg" hidden></div>
  <div class="counters lv" role="status" aria-live="off">
    <div class="counter"><div class="k">Elapsed</div><div class="v" id="cTime">0:00</div></div>
    <div class="counter"><div class="k">Agents working</div><div class="v" id="cAgents">0</div></div>
    <div class="counter"><div class="k">Dealers read</div><div class="v" id="cDealers">0<small>/–</small></div></div>
    <div class="counter"><div class="k">Offers found</div><div class="v" id="cOffers">0</div></div>
    <div class="counter"><div class="k">Blocked <span class="info" role="button" tabindex="0" aria-expanded="false" aria-label="What is this?" data-tip="Sites that refused automated reading. Car-tographer skips them politely and never forces its way in.">?</span></div><div class="v" id="cBlocked">0</div></div>
    <div class="counter"><div class="k">Plan usage (5 h) <span class="info" role="button" tabindex="0" aria-expanded="false" aria-label="What is this?" data-tip="How much of your Claude plan's 5-hour allowance is used. The run stops itself at 90%.">?</span></div><div class="v" id="cUsage">–</div><div class="hint" id="cUsageNote"></div></div>
  </div>
  <div class="run-grid">
    <section class="panel" aria-label="Agent map">
      <div class="panel-h"><h3 id="lvMapH">Agent map · finding dealers…</h3>
        <div class="legend"><span><i class="sw" style="background:var(--queued)"></i>Queued</span><span><i class="sw" style="background:var(--reading)"></i>Reading</span><span><i class="sw" style="background:var(--done)"></i>&check; Done</span><span><i class="sw" style="background:var(--crit-mark)"></i>&times; Blocked</span></div></div>
      <div class="progress"><div id="prog"></div></div>
      <div class="leaf run-leaf" id="runMap" role="img" aria-label="Street map of dealers with agents visiting them"><div class="map-wait" id="mapWait">Finding dealers near you…</div></div>
      <div class="lanes" id="lanes"></div>
    </section>
    <section class="panel" aria-label="Agent log">
      <div class="panel-h"><h3>Agent log</h3><span class="hint" id="logCount">0 events</span></div>
      <div class="log" id="log" role="log" aria-live="polite" aria-relevant="additions"></div>
    </section>
  </div>`;

  const log = $('#log');
  let startParams = {},
    nLog = 0,
    t0 = null,
    map = null,
    center = null,
    done = false,
    timer = 0;
  const D = new Map(),
    lanes = new Map(),
    doneIds = new Set(),
    blockedIds = new Set();
  const fmt = (ms) => {
    const s = Math.max(0, Math.round(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  const addLog = (who, html, cls = '') => {
    const div = document.createElement('div');
    div.className = 'ln';
    div.innerHTML = `<span class="ts">${t0 ? fmt(Date.now() - t0) : '0:00'}</span><span class="ag">${esc(who)}</span><span class="${cls}">${html}</span>`;
    log.appendChild(div);
    nLog++;
    $('#logCount').textContent = nLog + ' events';
    log.scrollTop = log.scrollHeight;
  };
  const msg = (html) => {
    const m = $('#lvMsg');
    m.hidden = !html;
    m.innerHTML = html || '';
  };
  const short = (w) => (w || '').replace(/^batch /, '').replace(/^discovery$/, 'FIND');
  const hostOf = (u) => {
    try {
      return new URL(u).host.replace(/^www\./, '');
    } catch {
      return '';
    }
  };

  function buildMap(dealers, batches, params) {
    dealers.filter(okCoord).forEach((d) => D.set(d.id, { d, st: 'queued' }));
    if (!D.size) {
      $('#mapWait').textContent = 'No dealer locations to map.';
      return;
    }
    $('#mapWait')?.remove();
    center = centerFor(
      { area: { zip: params?.zip } },
      [...D.values()].map((x) => x.d),
    );
    map = baseMap($('#runMap'));
    if (params?.area) drawArea(map, params.area);
    map.fitBounds(L.latLngBounds([center, ...[...D.values()].map((x) => [x.d.lat, x.d.lng])]).pad(0.08));
    spread(
      map,
      [...D.values()].map((x) => ({ latlng: L.latLng(x.d.lat, x.d.lng), set: (ll) => (x.p = ll) })),
      [14, 14],
      30,
    );
    L.marker(center, {
      interactive: false,
      keyboard: false,
      icon: L.divIcon({ className: 'hub-ic', html: '<span class="hub"><i></i><b>Coordinator</b></span>', iconSize: null }),
    }).addTo(map);
    D.forEach((x) => {
      x.dot = L.circleMarker(x.p, {
        radius: 6,
        color: 'var(--map-bg)',
        weight: 2,
        fillColor: 'var(--queued)',
        fillOpacity: 1,
        className: 'rdot',
      }).addTo(map);
      x.dot.bindTooltip(esc(x.d.name), { permanent: true, direction: 'right', offset: [8, 0], className: 'dtip' });
      x.dot.on('mouseover', () => x.dot.getTooltip()?.getElement()?.classList.add('on'));
      x.dot.on('mouseout', () => {
        if (!['reading', 'blocked'].includes(x.st)) x.dot.getTooltip()?.getElement()?.classList.remove('on');
      });
    });
    (batches || []).forEach((b) => {
      const m = L.marker(center, {
        interactive: false,
        keyboard: false,
        icon: L.divIcon({ className: 'agent-ic', html: `<span class="agent"><i></i>${esc(b.letter)}</span>`, iconSize: null }),
      }).addTo(map);
      lanes.set(b.letter, {
        letter: b.letter,
        ids: b.dealer_ids || [],
        count: b.dealer_count ?? (b.dealer_ids || []).length,
        cur: null,
        pos: L.latLng(center),
        m,
      });
    });
    $('#lvMapH').textContent = `Agent map · ${D.size} dealers · ${lanes.size} agents`;
    paint();
  }
  function moveAgent(lane, to) {
    if (!map || !to) return;
    const from = lane.pos;
    lane.pos = to;
    L.polyline([from, to], { color: 'var(--reading)', weight: 1.5, opacity: 0.85, dashArray: '4 4', interactive: false }).addTo(map);
    const startT = performance.now(),
      dur = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 600;
    const step = (now) => {
      const f = dur ? Math.min(1, (now - startT) / dur) : 1;
      lane.m.setLatLng(L.latLng(from.lat + (to.lat - from.lat) * f, from.lng + (to.lng - from.lng) * f));
      if (f < 1 && map) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  function setLane(who, dealerId, url) {
    const letter = (who || '').replace(/^batch /, '');
    const lane = lanes.get(letter);
    if (!lane) return;
    let id = dealerId;
    if (!id && url) {
      const h = hostOf(url);
      for (const [k, x] of D)
        if (h && hostOf(x.d.website) === h) {
          id = k;
          break;
        }
    }
    if (!id || id === lane.cur) return;
    lane.cur = id;
    const x = D.get(id);
    if (x) moveAgent(lane, x.p);
    paint();
  }
  const STYLE = {
    queued: ['var(--queued)', 6],
    reading: ['var(--reading)', 9],
    done: ['var(--done)', 6],
    blocked: ['var(--crit-mark)', 7],
  };
  function paint() {
    const reading = new Set([...lanes.values()].map((l) => l.cur).filter((c) => c && !doneIds.has(c) && !blockedIds.has(c)));
    D.forEach((x, id) => {
      const st = blockedIds.has(id) ? 'blocked' : doneIds.has(id) ? 'done' : reading.has(id) ? 'reading' : 'queued';
      if (x.st === st || !x.dot) return;
      x.st = st;
      const [fill, r] = STYLE[st];
      x.dot.setStyle({ fillColor: fill });
      x.dot.setRadius(r);
      x.dot.getElement()?.classList.toggle('pulse', st === 'reading');
      x.dot
        .getTooltip()
        ?.getElement()
        ?.classList.toggle('on', st === 'reading' || st === 'blocked');
      x.dot
        .getTooltip()
        ?.getElement()
        ?.classList.toggle('blk', st === 'blocked');
    });
    $('#cAgents').innerHTML = `${done ? 0 : reading.size}<small>/${lanes.size || '–'}</small>`;
    $('#lanes').innerHTML = [...lanes.values()]
      .map((l) => {
        const x = D.get(l.cur);
        const busy = x && x.st === 'reading';
        return `<div class="lane"><b>${esc(laneName(l.letter))}</b> <span class="faint">· ${l.count} dealer${l.count === 1 ? '' : 's'}</span> ${busy ? `&#9673; ${esc(x.d.name)}` : `<span class="faint">${done ? 'finished' : 'idle'}</span>`}</div>`;
      })
      .join('');
  }

  const es = new EventSource(evUrl);
  const on = (type, fn) =>
    es.addEventListener(type, (e) => {
      let j = {};
      try {
        j = JSON.parse(e.data);
      } catch {
        return;
      }
      fn(j);
    });
  on('start', (j) => {
    t0 = Date.parse(j.at) || Date.now();
    const p = (startParams = j.params || {});
    const where =
      p.area_label ||
      p.area?.text ||
      (p.zip
        ? `${p.zip}${p.radius_miles ? ` · ${p.radius_miles} mi` : ''}`
        : p.dealer_ids?.length
          ? `${p.dealer_ids.length} dealers picked on the map`
          : '');
    $('#lvTitle').textContent =
      `${(p.vehicles || []).join(' & ') || 'Cars'} · ${MODES[p.mode] || p.mode || ''}${where ? ' · ' + where : ''}`;
    addLog(
      'LEAD',
      `Search started: ${esc((p.vehicles || []).join(', '))}${where ? ' in ' + esc(where) : ''} · ${p.agents || 4} agents${j.dry_run ? ' · dry run (fictional data)' : ''}.`,
    );
    clearInterval(timer);
    timer = setInterval(() => {
      if (!done) $('#cTime').textContent = fmt(Date.now() - t0);
    }, 500);
  });
  on('stage', (j) => {
    if (j.stage === 'discover') addLog('LEAD', 'Finding dealers in your area…');
    if (j.stage === 'scan') {
      addLog('LEAD', `Found ${(j.dealers || []).length} dealers. Sending agents out.`);
      if (!map) buildMap(j.dealers || [], j.batches || [], startParams);
    }
    if (j.stage === 'rank') addLog('LEAD', 'Working out true monthly costs and ranking every offer…');
    if (j.dealers_total != null) onProgress(j);
  });
  function onProgress(j) {
    (j.done_ids || []).forEach((i) => doneIds.add(i));
    (j.blocked_ids || []).forEach((i) => blockedIds.add(i));
    const tot = j.dealers_total ?? D.size;
    $('#cDealers').innerHTML = `${j.dealers_done ?? doneIds.size}<small>/${tot || '–'}</small>`;
    $('#cOffers').textContent = j.offers_found ?? 0;
    $('#cBlocked').textContent = j.dealers_blocked ?? blockedIds.size;
    if (tot) $('#prog').style.width = Math.min(100, ((j.dealers_done ?? 0) / tot) * 100) + '%';
    if (j.usage_projected_5h != null)
      $('#cUsageNote').innerHTML =
        j.usage_projected_5h > 0.8
          ? `<span class="catch">On pace for ${Math.round(j.usage_projected_5h * 100)}% of your 5-hour plan; it stops itself at 90%.</span>`
          : `projected ${Math.round(j.usage_projected_5h * 100)}% by the end`;
    paint();
  }
  on('progress', onProgress);
  on('tool', (j) => {
    setLane(j.who, j.dealer_id, j.url);
    const what =
      {
        open_page: 'opening',
        get_text: 'reading text on',
        list_links: 'listing links on',
        screenshot: 'reading an ad image on',
        add_rows: 'saved offers from',
        add_dealers: 'added dealers',
      }[j.tool] || j.tool;
    const target = j.dealer || (j.url ? hostOf(j.url) : '');
    const res = j.result ? ` <span class="faint">${esc(String(j.result).slice(0, 90))}</span>` : '';
    addLog(short(j.who), `${esc(what)} ${esc(target)}${res}`, j.tool === 'add_rows' ? 'ok' : '');
  });
  on('usage', (j) => {
    if (j.five_hour != null) $('#cUsage').textContent = Math.round(j.five_hour * 100) + '%';
    else if (j.tokens_in != null)
      $('#cUsage').innerHTML = `<small>${Math.round((j.tokens_in + (j.tokens_out || 0)) / 1000)}k tokens</small>`;
  });
  on('log', (j) => addLog(short(j.who) || 'LEAD', esc(j.message || '')));
  on('done', async (j) => {
    done = true;
    es.close();
    clearInterval(timer);
    paint();
    $('#prog').style.width = '100%';
    $('#stopBtn').hidden = true;
    addLog(
      'LEAD',
      `Done: ${j.offers ?? '?'} offers from ${j.dealers ?? '?'} dealers.${j.stopped ? ` Stopped early: ${esc(j.stopped)}.` : ''}`,
      'ok',
    );
    lanes.forEach((l) => moveAgent(l, L.latLng(center)));
    const st = await loadSearch(id);
    if (st === 'ok') {
      $('#toResults').hidden = false;
      if (!document.activeElement?.closest?.('#chat, input, textarea')) $('#toResults').focus();
      autoNav = setTimeout(() => go('#/results/' + id), 1800);
    } else msg(`The run finished but the results could not be loaded (${esc(S.loadError || st)}).`);
  });
  on('error', (j) => {
    if (!j.message) return;
    done = true;
    es.close();
    clearInterval(timer);
    paint();
    $('#stopBtn').hidden = true;
    addLog('LEAD', esc(j.message), 'bad');
    msg(`<b>The search stopped with an error.</b> ${esc(j.message)} <a class="btn sm" href="#/search">Back to search</a>`);
  });
  es.onerror = () => {
    if (!done && es.readyState === EventSource.CLOSED)
      msg('Lost the connection to the local engine. Is it still running? Reload this page to reconnect.');
  };
  let autoNav = 0;
  $('#toResults').onclick = () => go('#/results/' + id);
  $('#stopBtn').onclick = async () => {
    $('#stopBtn').disabled = true;
    $('#stopBtn').textContent = 'Stopping…';
    try {
      const r = await fetch(`/api/runs/${encodeURIComponent(id)}/stop`, { method: 'POST' });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'HTTP ' + r.status);
      addLog('LEAD', 'Stop requested. Ranking what was found so far…');
    } catch (e) {
      $('#stopBtn').disabled = false;
      $('#stopBtn').textContent = 'Stop';
      msg('Could not stop the run: ' + esc(e.message));
    }
  };
  S.skip = null;
  S.cleanup = () => {
    es.close();
    clearInterval(timer);
    clearTimeout(autoNav);
    if (map) {
      map.remove();
      map = null;
    }
  };
}

export { renderRun, isDemoId, modeLabel, laneName, renderLiveRun };
