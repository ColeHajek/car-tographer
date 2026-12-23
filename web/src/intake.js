import { scoreDemos } from './logic.js';
import * as Intake from '../../engine/lib/intake-rules.mjs';
import { AUTHOR_LINKS } from './config.js';
import { DEFAULT_ASSUMPTIONS } from '../../engine/rank/rank.mjs';
import { loadGeoFull } from './geo.js';
import { parseQuery } from '../../engine/lib/parse-rules.mjs';
import { dataTag, otd } from './offers.js';
import { $, $$, MODES, S, esc, getJSON, gl, loadMaps, usd } from './util.js';

import { go, view } from './shell.js';

import { budgetText } from './results.js';
import { applyPendingFilters } from './data.js';

/* ---------------- Guided car intake ("What are you looking for?") ----------------
   One question at a time. The local engine runs it via POST /api/intake (LLM + rules); the hosted demo runs the
   same loop in the browser with engine/lib/intake-rules.mjs. Both write the same CarSearch object. */
const ASK_EXAMPLES = [
  'Cheapest Civic or Accord lease near 94103, under $350 all-in, 10k miles',
  'Lease an SUV near 78701',
  'Used Tesla Model 3 near Seattle under $25,000',
];
const CAR_VERTICALS = ['car_lease', 'car_buy', 'car_used'];
const SLOT_LABEL = {
  deal: 'Deal type',
  vehicles: 'Cars',
  brands: 'Brands',
  area: 'Where',
  tax_rate: 'Sales tax',
  budget: 'Budget',
  miles: 'Miles per year',
  term: 'Term',
  money_down: 'Money down',
  credit: 'Credit',
  eligibility: 'Programs',
  must_haves: 'Must-haves',
  timing: 'Timing',
  trade_in: 'Trade-in',
  used_prefs: 'Used-car limits',
  financing: 'Paying with',
  dealer_urls: 'Dealer sites',
  scan_mode: 'Search mode',
  loyalty: 'Brand owned',
  max_dealers: 'Max dealers',
  agents: 'Agents',
};
const SCAN_MODES = {
  thorough: ['Thorough', 'Reads each dealer like a person would; most complete; uses more of your AI plan.'],
  fast: [
    'Fast (beta)',
    'Reads only the offer text; about 15× less AI usage in our tests, but may miss some offers such as national-offer carousels.',
  ],
};
const scanMode = () => (S.form?.scanMode === 'fast' ? 'fast' : 'thorough');
/* ---- local runs: how many dealers, how many agents, projected usage ---- */
const LOCAL_INLINE = ['max_dealers', 'agents'];
const maxDealers = () => +(S.form?.maxDealers || 10);
const nAgents = () => Math.min(8, Math.max(1, +(S.form?.agents || 4)));
// dealers this search will read: the engine's estimate when known (it knows what the area holds), else the cap
const dealerCount = () => {
  const e = S.est?.data?.dealers;
  const base = S.form?.pick?.n ? Math.min(S.form.pick.n, maxDealers()) : maxDealers();
  return e != null ? Math.min(e, base) : base;
};
const manyOk = () => nAgents() <= 4 || !!S.form?.agentsOk;
function localControl(slot) {
  if (slot === 'max_dealers')
    return `<div class="seg sm" role="group" aria-label="Maximum dealers to read">${[5, 10, 20, 40].map((n) => `<button type="button" data-maxd="${n}" aria-pressed="${maxDealers() === n}">${n}</button>`).join('')}</div>
    <span class="hint">${S.form?.pick?.n ? `${S.form.pick.n} picked on the map; the nearest ${dealerCount()} are read. ` : ''}The most dealers this search will read${S.est?.data?.dealers != null ? ` (the estimate finds ${S.est.data.dealers} in your area)` : ''}. Each dealer is one site visit by your AI.</span>`;
  const n = nAgents(),
    d = dealerCount(),
    each = Math.ceil(d / n);
  return `<div class="stepper" role="group" aria-label="Agents"><button type="button" class="btn sm" data-agents-step="-1" aria-label="Fewer agents" ${n <= 1 ? 'disabled' : ''}>&minus;</button><output class="mono" aria-live="polite">${n}</output><button type="button" class="btn sm" data-agents-step="1" aria-label="More agents" ${n >= 8 ? 'disabled' : ''}>+</button></div>
    <span class="hint">${n} agent${n === 1 ? '' : 's'} · about ${each} dealer${each === 1 ? '' : 's'} each. The agents split the dealers between them and read in parallel.</span>
    ${S.est?.data?.agents_capped ? `<span class="hint" id="agentsCap">${esc(typeof S.est.data.agents_capped === 'string' ? S.est.data.agents_capped : `Only ${S.est.data.agents} agent${S.est.data.agents === 1 ? '' : 's'} will run: there are only ${S.est.data.dealers} dealers to read.`)}</span>` : ''}
    ${n > 4 ? `<label class="check catch"><input type="checkbox" id="agentsOk" ${S.form?.agentsOk ? 'checked' : ''}/> More than 4 agents uses your plan faster. I understand.</label>` : ''}`;
}
// Projected usage (POST /api/estimate): tokens and time, plus the share of the 5-hour plan limit when known
function estimateHTML() {
  const e = S.est;
  const head = '<div class="est" id="est" aria-live="polite"><div class="est-h"><span class="lbl">Projected usage</span>';
  if (!e || (e.loading && !e.data)) return head + '<span class="faint">estimating…</span></div></div>';
  if (e.error) return head + `<span class="faint">no estimate (${esc(e.error)})</span></div></div>`;
  const d = e.data,
    k = (x) => (x >= 1e6 ? (x / 1e6).toFixed(1) + 'M' : x >= 1e3 ? Math.round(x / 1e3) + 'k' : String(Math.round(x)));
  const t = d.tokens || {},
    m = d.minutes || {},
    pl = d.plan;
  const rng = (a, b, f) =>
    a != null && b != null && Math.round(a) !== Math.round(b) ? `${f(a)}–${f(b)}` : a != null ? f(a) : b != null ? f(b) : '–';
  let bar = '';
  if (pl && (pl.used_pct != null || pl.projected_high_pct != null)) {
    const used = Math.min(100, pl.used_pct ?? 0),
      lo = Math.min(100 - used, pl.projected_low_pct ?? pl.projected_pct ?? 0),
      hi = Math.min(100 - used, pl.projected_high_pct ?? lo);
    const end = used + hi,
      cls = end > 80 ? 'crit' : end > 50 ? 'warn' : '';
    bar = `<div class="est-bar ${cls}" role="img" aria-label="Plan limit: ${Math.round(used)}% used, this search adds about ${Math.round(lo)} to ${Math.round(hi)}%">
      <i class="used" style="width:${used}%"></i><i class="proj" style="left:${used}%;width:${hi}%"></i></div>
      <div class="est-l"><span>≈ ${rng(lo, hi, (x) => Math.round(x))}% of your ${pl.window_hours || 5}-hour plan limit</span><span class="faint">${pl.used_pct != null ? Math.round(used) + '% used now' : 'current usage unknown'}</span></div>
      ${end > 50 ? `<p class="hint ${cls === 'crit' ? 'bad' : 'catch'}" style="margin:4px 0 0">${end > 80 ? 'This may hit your plan limit.' : 'This uses a large share of your plan.'} Switch to Fast or read fewer dealers.</p>` : ''}`;
  } else bar = '<p class="hint" style="margin:4px 0 0">% of your plan limit is shown after your first search.</p>';
  const plain =
    pl && pl.projected_high_pct != null
      ? `Uses about <b>${rng(pl.projected_low_pct ?? pl.projected_high_pct, pl.projected_high_pct, (x) => Math.round(x))}%</b> of your AI plan's ${pl.window_hours || 5}-hour allowance`
      : 'Your first search shows how much of your AI plan it uses';
  const mins = d.minutes_est?.mid != null ? `, about ${(+d.minutes_est.mid).toFixed(0) || 1} min` : '';
  if (noSites())
    return `<div class="est" id="est" aria-live="polite"><p class="est-plain catch"><b>${esc(d.coverage?.message || 'No dealer websites here yet')}.</b> Add the dealer sites you want searched (Dealer sites → Edit).</p></div>`;
  const cov = d.coverage?.thin && d.coverage.message ? `<p class="hint catch" style="margin:4px 0">${esc(d.coverage.message)}</p>` : '';
  return `<div class="est" id="est" aria-live="polite"><p class="est-plain">${plain}${mins}.</p>${cov}<details><summary>Details</summary>${head.replace('<div class="est" id="est" aria-live="polite">', '<div>')}<span><b class="mono">${rng(t.low, t.high, k)}</b> tokens · ${d.minutes_est?.mid != null ? `<b class="mono">≈ ${(+d.minutes_est.mid).toFixed(1).replace(/\.0$/, '')}</b> min <span class="faint">(${rng(d.minutes_est.low, d.minutes_est.high, (x) => (+x).toFixed(1).replace(/\.0$/, ''))})</span>` : `<b class="mono">${rng(m.low, m.high, (x) => Math.round(x))}</b> min`} · ${d.dealers != null ? `${d.dealers} dealers` : 'about 10 dealers (found at search time)'}</span></div>${bar}${d.basis ? `<p class="hint" style="margin:4px 0 0">${esc(/(\d+) past search/.test(d.basis) ? `Calibrated from ${d.basis.match(/(\d+) past search/)[1]} past search${d.basis.match(/(\d+) past search/)[1] === '1' ? '' : 'es'} like this one (same search mode), not from all your past searches.` : `Based on ${d.basis}.`)}</p>` : ''}</div></details></div>`;
}
// The engine found no dealer websites for this search (and the user gave none): nothing to read
const noSites = () =>
  S.api && S.est?.data?.coverage?.with_website === 0 && !S.it?.search?.dealer_urls?.length && !S.form?.pick?.dealer_ids?.length;
let estTimer = null;
function scheduleEstimate() {
  const T = S.it,
    s = T.search;
  if (!S.api || !s || !Intake.isComplete(s)) return;
  clearTimeout(estTimer);
  estTimer = setTimeout(async () => {
    let body;
    try {
      body = searchBody(s);
    } catch {
      return;
    }
    const key = JSON.stringify(body);
    if (S.est?.key === key && !S.est.error) return;
    const dc0 = dealerCount();
    S.est = { ...(S.est || {}), key, loading: true };
    try {
      const r = await fetch('/api/estimate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const j = await r.json().catch(() => ({}));
      if (S.est.key !== key) return;
      S.est = r.ok ? { key, data: j } : { key, error: r.status === 404 ? 'the engine has no estimate yet' : j.error || 'HTTP ' + r.status };
    } catch (e) {
      S.est = { key, error: e.message };
    }
    // the agents row says "about N dealers each": refresh it if the estimate changed the dealer count
    if (dealerCount() !== dc0) {
      const ar = $('.it-row[data-slot="agents"] .v, .it-frow[data-slot="agents"] .ed');
      if (ar) {
        ar.querySelector('.stepper + .hint')?.replaceWith(
          Object.assign(document.createElement('span'), {
            className: 'hint',
            textContent: `${nAgents()} agent${nAgents() === 1 ? '' : 's'} · about ${Math.ceil(dealerCount() / nAgents())} dealer${Math.ceil(dealerCount() / nAgents()) === 1 ? '' : 's'} each. The agents split the dealers between them and read in parallel.`,
          }),
        );
      }
    }
    const go = $('#itGo');
    if (go && noSites()) go.disabled = true; // nothing to read: Search stays off
    const box = $('#est');
    if (box) box.outerHTML = estimateHTML();
  }, 400);
}
const L_DEAL = { lease: 'Lease', new: 'Buy new', used: 'Buy used', any: 'Lease or buy (compare all)' };
const L_PROG = {
  loyalty: 'Loyalty (household owns the brand)',
  conquest: 'Conquest (own a competing brand)',
  college_grad: 'Recent college grad',
  military: 'Military',
  first_responder: 'First responder',
};
const L_MH = {
  awd: 'AWD',
  hybrid: 'Hybrid',
  ev: 'EV',
  leather: 'Leather',
  carplay: 'CarPlay',
  sunroof: 'Sunroof',
  third_row: 'Third row',
  heated_seats: 'Heated seats',
  adaptive_cruise: 'Adaptive cruise',
  four_wd: '4x4',
  tow_package: 'Tow package',
  crew_cab: 'Crew cab',
  long_bed: 'Long bed',
  sliding_doors: 'Sliding doors',
  long_range: 'Long range',
};
const L_MD = { minimum: 'As little as possible', some: 'Some money down', any: "Doesn't matter" };
const L_TIME = { this_week: 'This week', this_month: 'This month', flexible: 'Flexible' };
const L_CREDIT = {
  '800+': '800+',
  '740-799': '740-799',
  '680-739': '680-739',
  below_680: 'Below 680',
  building: 'Still building credit',
  no_history: 'No credit history yet',
  skip: 'Prefer not to say',
};
const L_FIN = { cash: 'Cash', dealer: 'Dealer financing', own_bank: 'My bank or credit union' };
const L_BODY = {
  sedan: 'Sedan',
  suv: 'SUV',
  truck: 'Truck',
  hatchback: 'Hatchback',
  ev: 'EV',
  minivan: 'Minivan',
  coupe: 'Coupe',
  wagon: 'Wagon',
};

S.inputMode = 'ask';
const newIntake = () => ({
  search: null,
  q: null,
  thread: [],
  source: 'rules',
  busy: false,
  sel: [],
  editing: null,
  nonCar: false,
  err: '',
});
S.it = newIntake();
// A reload keeps the search in progress (conversation, summary, form and local options) for this tab.
const IT_KEY = 'ct-intake';
function saveIntake() {
  try {
    sessionStorage.setItem(
      IT_KEY,
      JSON.stringify({ it: { ...S.it, busy: false }, mode: S.inputMode, form: S.form, notice: S.demoNotice || null }),
    );
  } catch {}
}
try {
  const saved = JSON.parse(sessionStorage.getItem(IT_KEY) || 'null');
  if (saved?.it) {
    S.it = { ...newIntake(), ...saved.it, busy: false };
    S.inputMode = saved.mode === 'form' ? 'form' : 'ask';
    if (saved.form) S.form = saved.form;
    if (saved.notice) S.demoNotice = saved.notice;
  }
} catch {}

const vehLabel = (v) => [v.make, v.model, v.trim].filter(Boolean).join(' ');
const clone = (o) => JSON.parse(JSON.stringify(o));
// Place names for typed areas ("Oakland", "SoCal excluding San Diego"): loaded once, on demand, into the rules intake.
let geoReady = null;
const ensureAreaGeo = () =>
  (geoReady ||= loadGeoFull()
    .then((g) => {
      Intake.setAreaGeo(g);
      return g;
    })
    .catch((e) => {
      geoReady = null;
      throw e;
    }));
// The rules intake places typed towns only with the place list; wait for it briefly, never block on it.
const geoOrTimeout = () => Promise.race([ensureAreaGeo().catch(() => {}), new Promise((r) => setTimeout(r, 2500))]);
const pickNote = () =>
  S.form?.pick?.n ? ` · ${S.form.pick.n.toLocaleString()} dealer${S.form.pick.n === 1 ? '' : 's'} picked on the map` : '';
// Plain words for the area, built from its parts so the radius shows inline ("Phoenix, AZ · 25 mi"); typed
// sentences ("phoenix az, like 30 mi i guess") never show raw. Drawn areas use the picker's description.
function areaText(s) {
  const a = s?.area;
  if (!a) return '';
  const inc = a.include || [],
    exc = a.exclude || [];
  if (!inc.length || inc.some((p) => p.polygon) || exc.some((p) => p.polygon)) return Intake.areaLabel(s) || '';
  const regions = Intake.areaGeo()?.regions || {};
  const d = (p) =>
    p.city
      ? `${p.city}${p.state ? ', ' + p.state : ''} · ${p.radius_miles ?? 25} mi`
      : p.zip
        ? `${p.zip} · ${p.radius_miles ?? 50} mi`
        : p.county
          ? `${p.county} County${p.state ? ', ' + p.state : ''}`
          : p.region
            ? regions[p.region]?.label || p.region.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
            : p.state || '';
  const t = inc.map(d).filter(Boolean).join(' + ');
  return exc.length ? `${t}, excluding ${exc.map((p) => d(p).replace(/ · \d+ mi$/, '')).join(', ')}` : t;
}
const areaRadius = (s) => s?.area?.include?.find((p) => p.radius_miles)?.radius_miles ?? s?.area?.radius_miles ?? 50;
const taxZip = (s) => s?.area?.zip ?? s?.area?.include?.find((p) => p.zip)?.zip ?? S.form?.pick?.zip ?? null;
function fmtSlot(slot, value, s, row = null) {
  const none = '<span class="faint">–</span>';
  switch (slot) {
    case 'deal':
      return L_DEAL[value] || none;
    case 'vehicles':
    case 'brands': {
      const parts = [...(s.vehicles || []).map(vehLabel), ...(s.body || []).filter((b) => b !== 'any').map((b) => L_BODY[b] || b)];
      if (s.open_to_any) parts.push('open to anything');
      if (s.avoid_makes?.length) parts.push('avoid ' + s.avoid_makes.join(', '));
      if (s.avoid_models?.length) parts.push('not ' + s.avoid_models.map(vehLabel).join(', '));
      return parts.length ? esc(parts.join(', ')) : none;
    }
    case 'area': {
      const t = areaText(s);
      return t ? esc(t + pickNote()) : none;
    }
    case 'tax_rate': {
      if (value == null) return none;
      if (row?.tax_kind) {
        const v = (value * 100).toFixed(3).replace(/\.?0+$/, '') + '%';
        const tag =
          { local: 'local rate', state_vehicle: 'state vehicle tax', state_estimate: 'estimate (state rate)' }[row.tax_kind] || 'estimate';
        const sg = row.suggestion && row.suggestion.rate != null && Math.abs(row.suggestion.rate - value) > 1e-9 ? row.suggestion : null;
        return `${v} <span class="st ${row.tax_kind === 'state_estimate' ? 'default' : ''}">${tag}</span>${row.source ? ` <a class="faint" href="${esc(row.source)}" target="_blank" rel="noopener noreferrer">source</a>` : ''}${sg ? `<div class="tax-sug">${esc(sg.text || `${sg.label}: about ${(sg.rate * 100).toFixed(2)}%`)}${sg.source ? ` <a class="faint" href="${esc(sg.source)}" target="_blank" rel="noopener noreferrer">rate page</a>` : ''} <button type="button" class="btn sm" data-tax-use="${sg.rate}">Use ${+(sg.rate * 100).toFixed(3)}%</button></div>` : ''}`;
      }
      const est =
        Intake.estimateTaxRate(taxZip(s)) ||
        (() => {
          const r = Intake.areaTaxRate(s),
            st = userPlace(s).state;
          return r != null ? { rate: r, state: st || 'state', note: 'State base sales tax rate; local add-ons are not included.' } : null;
        })();
      const base = est && Math.abs(est.rate - value) < 1e-9;
      return (
        (value * 100).toFixed(3).replace(/\.?0+$/, '') +
        '%' +
        (base ? ` <span class="st default" data-tip="${esc(est.note)}">estimate (${esc(est.state)} state rate)</span>` : '')
      );
    }
    case 'budget': {
      const b = s.budget || {};
      const p = [];
      if (b.max_monthly != null) p.push(`≤ ${usd(b.max_monthly)}/mo`);
      if (b.max_due != null) p.push(`≤ ${usd(b.max_due)} due`);
      if (b.max_out_the_door) p.push(`≤ ${usd(b.max_out_the_door)} out the door`);
      return p.join(' · ') || none;
    }
    case 'miles':
      return value ? (+value).toLocaleString() + ' mi/yr' : none;
    case 'term':
      return value === 'any' ? 'Any length' : value ? value + ' months' : none;
    case 'money_down':
      return L_MD[value] || none;
    case 'credit':
      return L_CREDIT[value] || none;
    case 'eligibility':
      return (s.eligible_for || []).length ? esc(s.eligible_for.map((x) => (L_PROG[x] || x).split(' (')[0]).join(', ')) : 'None';
    case 'must_haves':
      return (s.must_haves || []).length ? esc(s.must_haves.map((x) => L_MH[x] || x).join(', ')) : 'Nothing specific';
    case 'timing':
      return L_TIME[value] || none;
    case 'trade_in': {
      const t = s.trade_in ?? value;
      if (t && typeof t === 'object') {
        const car = [t.year, t.make, t.model].filter(Boolean).join(' ') || t.text || 'Yes';
        return esc(car + (t.maybe || t.unsure || t.tentative ? ' (maybe)' : ''));
      }
      return t === true || value === true ? 'Yes' : t === false || value === false ? 'No' : none;
    }
    case 'used_prefs': {
      const u = s.used || {};
      const p = [];
      if (u.max_mileage) p.push(`< ${(+u.max_mileage).toLocaleString()} mi`);
      if (u.min_year) p.push(`${u.min_year}+`);
      if (u.cpo_only) p.push('CPO only');
      if (u.accident_free) p.push('no accidents');
      return p.join(' · ') || 'No limits';
    }
    case 'financing':
      return s.financing?.type ? esc(L_FIN[s.financing.type] + (s.financing.apr ? ` · ${s.financing.apr}% APR` : '')) : none;
    case 'scan_mode':
      return esc(SCAN_MODES[scanMode()][0]);
    case 'loyalty':
      return value ? esc(value) : 'None';
    case 'max_dealers':
    case 'agents':
      return localControl(slot);
    case 'dealer_urls': {
      const u = s.dealer_urls || [];
      if (!u.length) return S.api ? esc(Intake.NO_DIRECTORY_MSG) : 'None (the demo shows an example search)';
      const hosts = u.map((x) => {
        try {
          return new URL(x).host.replace(/^www\./, '');
        } catch {
          return x;
        }
      });
      return esc(hosts.slice(0, 3).join(', ') + (hosts.length > 3 ? ` +${hosts.length - 3} more` : ''));
    }
    default:
      return Array.isArray(value)
        ? esc(value.join(', '))
        : value == null
          ? none
          : esc(typeof value === 'object' ? JSON.stringify(value) : value);
  }
}

/* ---- slot editors (used by Edit on the summary card and by "Use the form") ---- */
const opt = (v, label, cur) => `<option value="${esc(v)}" ${String(cur) === String(v) ? 'selected' : ''}>${esc(label)}</option>`;
const chk = (name, v, label, on) =>
  `<label class="check"><input type="checkbox" data-f="${name}" value="${esc(v)}" ${on ? 'checked' : ''}/>${esc(label)}</label>`;
const num = (f, label, v, ph = '') =>
  `<div><label class="hint" for="ed-${f}">${label}</label><input class="input mono" id="ed-${f}" data-f="${f}" inputmode="decimal" value="${v ?? ''}" placeholder="${ph}"/></div>`;
function editorHTML(slot, s) {
  const lease = s.deal === 'lease';
  switch (slot) {
    case 'deal':
      return `<div class="seg" role="group" aria-label="Deal type">${Intake.DEALS.map((d) => `<button type="button" data-setdeal="${d}" aria-pressed="${s.deal === d}">${L_DEAL[d]}</button>`).join('')}</div>`;
    case 'vehicles':
    case 'brands':
      return `<div class="row"><div style="flex:2"><label class="hint" for="ed-models">Models, comma-separated</label><input class="input" id="ed-models" data-f="models" value="${esc((s.vehicles || []).map(vehLabel).join(', '))}" placeholder="e.g. Honda Civic, Toyota Corolla"/></div>
        <div><label class="hint" for="ed-avoid">Brands to avoid</label><input class="input" id="ed-avoid" data-f="avoid" value="${esc((s.avoid_makes || []).join(', '))}" placeholder="optional"/></div></div>
        <div class="checks">${Object.entries(L_BODY)
          .map(([k, v]) => chk('body', k, v, (s.body || []).includes(k)))
          .join('')}${chk('open', '1', 'Open to anything', s.open_to_any)}</div>`;
    case 'area':
    case 'tax_rate':
      return `<div class="row"><div style="flex:3 1 260px"><label class="hint" for="ed-where">City, ZIP, county or region</label><input class="input" id="ed-where" data-f="where" autocomplete="off" value="${esc(areaText(s))}" placeholder="e.g. Fresno, CA · 94103 · Bay Area · SoCal excluding San Diego"/></div>
        <div><label class="hint" for="ed-radius">Radius (cities, ZIPs)</label><select class="input" id="ed-radius" data-f="radius">${[10, 25, 50, 75, 100, 150].map((r) => opt(r, r + ' miles', areaRadius(s))).join('')}</select></div>
        <div><label class="hint" for="ed-tax">Sales tax %</label><input class="input mono" id="ed-tax" data-f="tax" inputmode="decimal" value="${s.tax_rate != null ? +(s.tax_rate * 100).toFixed(4) : ''}"/></div></div>
        <div class="row pick-row"><span class="hint">${S.api ? esc(Intake.NO_DIRECTORY_MSG) + ' (Dealer sites → Edit).' : 'All dealers and offers in this demo are fictional.'}</span></div>
        <span class="hint" id="taxNote">${esc(Intake.estimateTaxRate(taxZip(s))?.note || 'Sales tax is estimated from your area; edit it to your exact rate.')}</span>`;
    case 'budget':
      return `<div class="row">${
        lease
          ? num('max_monthly', 'Max monthly ($)', s.budget?.max_monthly, '350') +
            num('max_due', 'Max due at signing ($)', s.budget?.max_due, '3000')
          : num('max_out_the_door', 'Max out-the-door ($)', s.budget?.max_out_the_door, '30000') +
            num('max_monthly', 'Or max monthly ($)', s.budget?.max_monthly, '') +
            num('max_due', 'Max down payment ($)', s.budget?.max_due, '')
      }</div>`;
    case 'miles':
      return `<select class="input" data-f="miles" aria-label="Miles per year">${opt('', 'Pick one', s.miles_per_year ?? '')}${[7500, 10000, 12000, 15000, 20000].map((m) => opt(m, m.toLocaleString() + ' miles a year', s.miles_per_year)).join('')}</select>`;
    case 'term':
      return `<select class="input" data-f="term" aria-label="Term">${(lease ? [24, 36, 39, 48, 'any'] : [36, 48, 60, 72, 'any']).map((t) => opt(t, t === 'any' ? 'Any length' : t + ' months', s.term ?? 'any')).join('')}</select>`;
    case 'money_down':
      return `<select class="input" data-f="money_down" aria-label="Money down">${Intake.MONEY_DOWN.map((m) => opt(m, L_MD[m], s.money_down ?? 'minimum')).join('')}</select>`;
    case 'credit':
      return `<select class="input" data-f="credit" aria-label="Credit score range">${opt('', 'Pick a range', s.credit_tier ?? '')}${Intake.CREDIT_TIERS.map((c) => opt(c, L_CREDIT[c], s.credit_tier)).join('')}</select><span class="hint">A range is enough. Car-tographer never asks for an SSN, income or date of birth.</span>`;
    case 'eligibility':
      return `<div class="checks">${Intake.PROGRAMS.map((p) => chk('prog', p, L_PROG[p], (s.eligible_for || []).includes(p))).join('')}</div>`;
    case 'must_haves':
      return `<div class="checks">${Intake.MUST_HAVES.map((m) => chk('mh', m, L_MH[m], (s.must_haves || []).includes(m))).join('')}</div>`;
    case 'timing':
      return `<select class="input" data-f="timing" aria-label="Timing">${Intake.TIMING.map((t) => opt(t, L_TIME[t], s.timing ?? 'flexible')).join('')}</select>`;
    case 'trade_in':
      return `<select class="input" data-f="trade_in" aria-label="Trade-in">${opt('', 'Not sure', s.trade_in ?? '')}${opt('true', 'Yes', s.trade_in)}${opt('false', 'No', s.trade_in)}</select>`;
    case 'used_prefs':
      return `<div class="row">${num('max_mileage', 'Max mileage', s.used?.max_mileage, '60000')}${num('min_year', 'Oldest year', s.used?.min_year, '2020')}</div><div class="checks">${chk('cpo', '1', 'Certified pre-owned only', s.used?.cpo_only)}${chk('accfree', '1', 'No accidents', s.used?.accident_free)}</div>`;
    case 'financing':
      return `<div class="row"><div><label class="hint" for="ed-fin">Paying with</label><select class="input" id="ed-fin" data-f="fin">${opt('', 'Pick one', s.financing?.type ?? '')}${Intake.FINANCING.map((f) => opt(f, L_FIN[f], s.financing?.type)).join('')}</select></div>${num('apr', 'Your APR % (if financing)', s.financing?.apr, '')}</div>`;
    case 'dealer_urls':
      return `<label class="hint" for="ed-urls">Dealer sites to search: one link per line, up to 40. This version has no built-in dealer directory, so these are the dealers Car-tographer reads.</label><textarea class="input mono" id="ed-urls" data-f="urls" rows="4" placeholder="https://a-dealer-near-you.example/specials">${esc((s.dealer_urls || []).join('\n'))}</textarea><span class="hint">${S.api ? 'Each site is read politely (robots.txt, slow pace, at most 40 pages); sites that block reading are skipped.' : 'Used only when Car-tographer runs on your computer; the hosted demo replays recorded searches.'}</span>`;
    case 'scan_mode':
      return `<div class="checks scan-modes" role="radiogroup" aria-label="Search mode">${Object.entries(SCAN_MODES)
        .map(
          ([k, [t, d]]) =>
            `<label class="scan-opt"><input type="radio" name="scanmode-${S.inputMode}" data-f="scan" value="${k}" ${scanMode() === k ? 'checked' : ''}> <span><b>${t}</b>${k === 'thorough' ? ' <span class="faint">(default)</span>' : ''}<br><span class="hint">${d}</span></span></label>`,
        )
        .join('')}</div>`;
    case 'max_dealers':
    case 'agents':
      return localControl(slot);
    case 'loyalty':
      return `<div class="row"><div style="flex:2"><label class="hint" for="ed-loy">Brands your household owns or leases (for ${gl('loyalty')} offers)</label><input class="input" id="ed-loy" data-f="loy" value="${esc((s.loyalty_makes || []).join(', '))}" placeholder="e.g. Honda (leave empty for none)"/></div>
        <div><label class="hint" for="ed-loyb">Whose car</label><select class="input" id="ed-loyb" data-f="loyb">${opt('self', 'Mine', s.loyalty_basis || 'self')}${opt('household', 'Someone in my household', s.loyalty_basis)}</select></div></div>
        <span class="hint">Loyalty prices only apply if the dealer can confirm it (usually from the registration).</span>`;
    default:
      return '<span class="hint">Nothing to edit here.</span>';
  }
}
let lastAreaEdit = null; // set by readEditor when Where changed (local mode re-sends it to the engine)
function readEditor(slot, box, s) {
  const v = (f) => box.querySelector(`[data-f="${f}"]`)?.value?.trim() ?? '';
  const n = (f) => {
    const x = v(f).replace(/[$,]/g, '');
    return x === '' ? null : Number(x);
  };
  const checked = (f) => [...box.querySelectorAll(`[data-f="${f}"]:checked`)].map((e) => e.value);
  switch (slot) {
    case 'vehicles':
    case 'brands': {
      s.vehicles = v('models')
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean)
        .slice(0, 6)
        .map((x) => {
          const it = parseQuery(x).items?.[0];
          if (it) return { make: it.make, model: it.model ?? null };
          const [make, ...rest] = x.split(/\s+/);
          return { make, model: rest.join(' ') || null };
        });
      s.avoid_makes = v('avoid')
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean);
      s.body = checked('body');
      s.open_to_any = checked('open').length > 0;
      break;
    }
    case 'area':
    case 'tax_rate': {
      // The area goes through the shared intake rules (the same path as a typed answer), so the sales tax follows the
      // new place unless the user set their own rate. Locally, the Save handler also sends it to the engine.
      const where = v('where')
          .replace(/\s*·\s*\d+\s*mi$/i, '')
          .trim(),
        r = n('radius'),
        t = n('tax');
      const prevText = areaText(s)
          .replace(/\s*·\s*\d+\s*mi$/i, '')
          .trim(),
        prevR = areaRadius(s),
        prevTax = s.tax_rate;
      const userTax = t != null && Math.abs(t / 100 - (prevTax ?? -1)) > 1e-9;
      const taxWasMine = Intake.summary(s).find((x) => x.slot === 'tax_rate')?.status === 'set'; // the user had set their own rate
      if (!where) {
        if (prevText) {
          Object.assign(s, { area: Intake.emptySearch().area, tax_rate: null });
          (S.form ||= { agents: 4 }).pick = null;
        }
      } else if (where !== prevText) {
        const s2 = Intake.applyAnswer({ ...s, meta: { ...s.meta, pending: 'area' } }, { text: where });
        if (!s2.area?.include?.length || JSON.stringify(s2.area.include) === JSON.stringify(s.area?.include || []))
          return [
            Intake.areaGeo()
              ? `Couldn't place "${where}". Try a city and state ("Fresno, CA"), a ZIP, a county or a region like "Bay Area".`
              : 'Still loading place names; try again in a moment.',
          ];
        Object.assign(s, s2, { meta: { ...s2.meta, pending: null } });
        (S.form ||= { agents: 4 }).pick = null;
        lastAreaEdit = where;
      }
      if (r && r !== prevR && s.area?.include?.some((p) => p.zip || p.city)) {
        for (const p of s.area.include) if (p.zip || p.city) p.radius_miles = r;
        s.area = Intake.normalizeArea(s.area).area;
      }
      if (userTax) s.tax_rate = t / 100;
      else if (taxWasMine) s.tax_rate = prevTax; // a rate the user set stays when the area changes
      break;
    }
    case 'budget':
      s.budget = {
        max_monthly: n('max_monthly'),
        max_due: n('max_due'),
        max_out_the_door: box.querySelector('[data-f="max_out_the_door"]') ? n('max_out_the_door') : (s.budget?.max_out_the_door ?? null),
      };
      break;
    case 'miles':
      s.miles_per_year = n('miles');
      break;
    case 'term': {
      const t = v('term');
      s.term = t === 'any' ? 'any' : Number(t);
      break;
    }
    case 'money_down':
      s.money_down = v('money_down') || null;
      break;
    case 'credit':
      s.credit_tier = v('credit') || null;
      break;
    case 'eligibility':
      s.eligible_for = checked('prog');
      break;
    case 'must_haves':
      s.must_haves = checked('mh');
      break;
    case 'timing':
      s.timing = v('timing') || null;
      break;
    case 'trade_in': {
      const t = v('trade_in');
      s.trade_in = t === '' ? null : t === 'true';
      break;
    }
    case 'used_prefs':
      s.used = {
        max_mileage: n('max_mileage'),
        min_year: n('min_year'),
        cpo_only: checked('cpo').length > 0,
        accident_free: checked('accfree').length > 0,
      };
      break;
    case 'financing':
      s.financing = { type: v('fin') || null, apr: n('apr') };
      break;
    case 'scan_mode': {
      S.form ||= { agents: 4 };
      S.form.scanMode = box.querySelector('[data-f="scan"]:checked')?.value === 'fast' ? 'fast' : 'thorough';
      return [];
    }
    case 'loyalty': {
      const makes = v('loy')
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean)
        .map((x) => x.charAt(0).toUpperCase() + x.slice(1));
      s.loyalty_makes = makes;
      s.loyalty_basis = makes.length ? v('loyb') || 'self' : null;
      s.eligible_for = (s.eligible_for || []).filter((x) => x !== 'loyalty');
      if (makes.length) s.eligible_for.push('loyalty');
      break;
    }
    case 'dealer_urls': {
      const lines = v('urls')
        .split(/[\n,]+/)
        .map((x) => x.trim())
        .filter(Boolean);
      const bad = lines.filter((x) => !/^https?:\/\/[^\s/]+\.[^\s]+/i.test(x));
      if (bad.length) return [`Not a web link: ${bad.slice(0, 2).join(', ')}`];
      if (lines.length > 40) return ['Up to 40 dealer sites, please.'];
      s.dealer_urls = [...new Set(lines)];
      break;
    }
  }
  return Intake.validateCarSearch(s);
}
const FORM_SLOTS = (s) => [
  'deal',
  'vehicles',
  'area',
  ...(s.deal === 'lease' ? ['miles'] : []),
  'budget',
  'eligibility',
  ...(s.deal && s.deal !== 'lease' ? ['financing'] : []),
  'credit',
  ...(s.deal === 'used' ? ['used_prefs'] : []),
  'money_down',
  'term',
  'must_haves',
  'timing',
  'trade_in',
  'dealer_urls',
  ...(S.api ? ['scan_mode', 'max_dealers', 'agents'] : []),
];

/* ---- the conversation ---- */
async function intakeCall(body) {
  const r = await fetch('/api/intake', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (r.status === 404 || r.status === 405) throw Object.assign(new Error('no intake endpoint'), { fallback: true });
  const j = await r.json().catch(() => ({}));
  if (r.status === 400 || r.status === 422)
    throw Object.assign(new Error(j.error || 'the engine could not use that answer'), { bad: true });
  if (!r.ok || !j.search) throw Object.assign(new Error(j.error || 'HTTP ' + r.status), { fallback: true });
  return j;
}
const isNoneChip = (c) =>
  /^none( of (these|the above))?$/i.test(String(c?.label || '').trim()) ||
  (Array.isArray(c?.value) ? !c.value.length : /^none$/i.test(String(c?.value ?? '')));
// "owns or leases that brand" -> "owns or leases a Toyota or Honda" (the brands in the search)
function chipLabel(label) {
  const makes = [...new Set((S.it.search?.vehicles || []).map((v) => v.make).filter(Boolean))];
  return makes.length
    ? String(label)
        .replace(/\bthat brand\b/gi, (makes.length === 1 ? 'a ' : 'a ') + makes.join(' or '))
        .replace(/\ba ([AEIOU])/g, 'an $1')
    : label;
}
// Browser rules: the next question already starts with this turn's notices ("Updated: …"); when there is no next
// question, the notices are the reply. They are shown once.
function rulesNext() {
  const T = S.it,
    q = Intake.nextQuestion(T.search);
  const notes = q ? [] : (Intake.turnNotices ? Intake.turnNotices(T.search) : T.search?.meta?.notices) || [];
  if (T.search?.meta?.notices) T.search = { ...T.search, meta: { ...T.search.meta, notices: [] } };
  setQuestion(q, notes.length ? notes.join(' ') : null);
}
function noteSource(src) {
  const T = S.it;
  if (!src) return;
  if (src === 'llm') T.everLlm = true;
  if (T.everLlm && src !== 'llm' && !T.fellBack) {
    T.fellBack = true;
    T.thread.push({ role: 'ai', text: "Your AI didn't answer this turn, so I'm using the built-in questions for now." });
  }
}
function setQuestion(q, msg = null) {
  const T = S.it;
  T.q = q;
  T.sel = [];
  if (q) T.thread.push({ role: 'ai', text: q.text });
  else if (msg) T.thread.push({ role: 'ai', text: msg });
  else
    T.thread.push({
      role: 'ai',
      text: Intake.isComplete(T.search)
        ? "That's everything I need. Check the summary, change anything you like, then search."
        : 'Fill in the missing parts of the summary below, then search.',
    });
}
async function intakeStart(text) {
  const T = S.it;
  text = text.trim();
  if (!text || T.busy) return;
  T.thread.push({ role: 'user', text });
  const pq = parseQuery(text);
  if (pq.vertical && !CAR_VERTICALS.includes(pq.vertical)) {
    const what = { apartment: 'Apartments', car_rental: 'Car rentals', product: 'Product deals' }[pq.vertical] || 'That';
    T.thread.push({
      role: 'ai',
      text: S.api
        ? `Coming later: Car-tographer searches car deals today. ${what} are on the list.`
        : `${what} are coming soon; the demo has cars. Try a lease, new or used car search.`,
    });
    T.nonCar = true;
    return redrawIntake('#itIn');
  }
  T.nonCar = false;
  T.busy = true;
  redrawIntake();
  if (S.api) {
    try {
      const j = await intakeCall({ search: null, message: text });
      T.busy = false;
      T.search = j.search;
      noteSource(j.source);
      T.source = j.source || 'rules';
      setQuestion(j.question, j.message);
      return redrawIntake(focusTarget());
    } catch (e) {
      if (!e.fallback) {
        T.busy = false;
        T.thread.push({
          role: 'ai',
          text: e.bad
            ? `I couldn't use that: ${e.message}. Fix the row marked below with Edit, or type it differently.`
            : 'Could not reach the local engine: ' + e.message,
        });
        return redrawIntake(e.bad ? '[data-edit].warn, #itIn' : '#itIn');
      }
    }
  }
  await geoOrTimeout();
  T.busy = false;
  T.source = 'rules';
  T.search = Intake.seedSearch(text);
  rulesNext();
  redrawIntake(focusTarget());
}
async function intakeAnswer(ans, label) {
  const T = S.it;
  if (!T.search || T.busy) return;
  T.thread.push({ role: 'user', text: label });
  T.busy = true;
  redrawIntake();
  if (S.api) {
    try {
      const body = {
        search: T.search,
        history: T.thread.slice(-8).map((m) => ({ role: m.role === 'ai' ? 'assistant' : 'user', content: m.text })),
      };
      if (ans && typeof ans === 'object' && !Array.isArray(ans) && 'text' in ans) body.message = ans.text;
      else body.answer = ans;
      const j = await intakeCall(body);
      T.busy = false;
      T.search = j.search;
      noteSource(j.source);
      T.source = j.source || T.source;
      setQuestion(j.question, j.message);
      return redrawIntake(focusTarget());
    } catch (e) {
      if (!e.fallback) {
        T.busy = false;
        T.thread.push({
          role: 'ai',
          text: e.bad
            ? `I couldn't use that: ${e.message}. Fix the row marked below with Edit, or type it differently.`
            : 'Could not reach the local engine: ' + e.message,
        });
        return redrawIntake(e.bad ? '[data-edit].warn, #itIn' : '#itIn');
      }
    }
  }
  await geoOrTimeout();
  T.busy = false;
  const prevS = JSON.stringify({ ...T.search, meta: null }),
    prevQ = T.q;
  T.search = Intake.applyAnswer({ ...T.search, meta: { ...T.search.meta, pending: T.q?.slot ?? null } }, ans);
  // typed text the rules could not use: say so and point to the choices (never guess silently)
  const typed = ans && typeof ans === 'object' && !Array.isArray(ans) && 'text' in ans;
  if (typed && prevQ && JSON.stringify({ ...T.search, meta: null }) === prevS && !(T.search.meta?.notices || []).length) {
    T.q = prevQ;
    T.sel = [];
    T.thread.push({
      role: 'ai',
      text: `I couldn't match "${String(ans.text).slice(0, 60)}" to an answer. ${prevQ.chips?.length ? 'Tap one of the choices below, or use simple words like the ones on them.' : 'Try simpler words.'} (The demo understands keywords; your own AI understands full sentences.)`,
    });
    return redrawIntake(prevQ.chips?.length ? '.it-chips button' : '#itIn');
  }
  // (a typed correction that leaves the on-screen question unanswered: Intake.applyAnswer keeps it pending)
  rulesNext();
  redrawIntake(focusTarget());
}
// Questions that usually need typing (a ZIP, model names) focus the text box; the rest focus the first quick answer.
const focusTarget = () =>
  S.it.q
    ? ['area', 'vehicles', 'brands'].includes(S.it.q.slot)
      ? '#itIn'
      : '.it-chips button'
    : Intake.isComplete(S.it.search)
      ? '@done'
      : '#itIn';

function intakePanel() {
  const T = S.it,
    s = T.search,
    askMode = S.inputMode === 'ask';
  if (!askMode && !s) T.search = Object.assign(Intake.emptySearch(), { deal: 'lease' });
  const ss = T.search,
    q = T.q,
    done = ss && Intake.isComplete(ss) && !Object.keys(rowProblems(ss)).length && (!S.api || (manyOk() && !noSites()));
  const prog = q?.progress
    ? (() => {
        const asked = Math.max(q.progress.asked, T.progAsked ?? -1);
        const frac = Math.max(T.progFrac || 0, Math.min(0.95, (asked + 1) / Math.max(q.progress.of || 1, asked + 2)));
        T.progAsked = asked;
        T.progFrac = frac;
        return { asked, of: Math.round((asked + 1) / frac) };
      })()
    : null;
  return `<section class="panel intake" aria-labelledby="itH">
    <div class="panel-h"><h2 id="itH">What are you looking for?</h2>
      <div class="seg" role="group" aria-label="How to enter your search">
        <button type="button" data-inmode="ask" aria-pressed="${askMode}">Ask the AI</button>
        <button type="button" data-inmode="form" aria-pressed="${!askMode}">Use the form</button>
      </div></div>
    <div class="panel-b">
    ${
      askMode
        ? `
      ${prog ? `<div class="it-prog" aria-label="Question ${prog.asked + 1}"><span>Question ${prog.asked + 1}</span><div class="bar"><i style="width:${Math.min(100, ((prog.asked + 1) / prog.of) * 100)}%"></i></div></div>` : ''}
      ${T.thread.length ? `<div class="ask-thread" aria-live="polite">${T.thread.map((m) => `<div class="msg ${m.role === 'user' ? 'q' : 'a'}">${esc(m.text)}</div>`).join('')}${T.busy ? '<div class="msg a"><span class="faint">Thinking…</span></div>' : ''}</div>` : ''}
      ${
        q && !T.busy
          ? `<div class="it-chips" role="group" aria-label="Quick answers${q.multi ? ' (pick all that apply)' : ''}">
          ${q.chips.map((c, i) => `<button type="button" class="chip-q" data-qi="${i}" ${q.multi && !isNoneChip(c) ? `aria-pressed="${T.sel.includes(i)}"` : ''}>${esc(chipLabel(c.label))}</button>`).join('')}
          ${q.multi ? `<button type="button" class="btn primary sm" id="itDone" ${T.sel.length ? '' : 'disabled'}>Done</button>` : ''}
          ${q.skippable ? `<button type="button" class="btn sm" data-skip="Skip">Skip, use default</button><button type="button" class="btn sm" data-skip="Not sure">Not sure</button>` : ''}
        </div>`
          : ''
      }
      <form class="chat-bar ask-bar" id="itForm" role="search">
        <label class="sr" for="itIn">${ss ? 'Type an answer' : "Describe what you're looking for"}</label>
        <input id="itIn" autocomplete="off" placeholder="${ss ? (q ? 'Or type your answer…' : 'Add anything else…') : 'e.g. lease a sedan near 94103 under $350'}" ${T.busy ? 'readonly aria-busy="true"' : ''}/>
        <button type="submit" class="send" aria-label="Send">&#x203A;</button>
      </form>
      ${!S.api && T.search && !T.nonCar ? '<p class="hint demo-kw">Demo mode understands simple keywords. Tap a choice above, or run Car-tographer with your own AI for full conversation.</p>' : ''}
      ${!T.thread.length ? `<div class="ask-sugg" aria-label="Example requests">${ASK_EXAMPLES.map((x) => `<button type="button" class="sugg" data-askex="${esc(x)}">${esc(x)}</button>`).join('')}</div>` : ''}
      ${ss && !T.nonCar ? summaryCard(ss) : ''}`
        : `<div class="it-form">${FORM_SLOTS(ss)
            .map(
              (slot) =>
                `<div class="it-frow" data-slot="${slot}"><div class="k">${SLOT_LABEL[slot]}${['deal', 'vehicles', 'area'].includes(slot) || slot === 'miles' ? ' <span class="req" aria-label="required">*</span>' : ''}</div><div class="ed" data-ed="${slot}">${editorHTML(slot, ss)}</div></div>`,
            )
            .join('')}</div>`
    }
      ${S.api && ss && !T.nonCar ? estimateHTML() : ''}
      ${S.api && S.health && !S.health.ok ? `<div class="notice" role="alert"><b>Set up the local engine first:</b><ul>${(S.health.problems || []).map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
      <div class="notice" id="formErr" role="alert" ${T.err ? '' : 'hidden'}>${T.err}</div>
      ${demoOfferHTML(T)}
      ${
        ss && !T.nonCar
          ? `<div class="row ask-go">
        <button type="button" class="btn primary lg" id="itGo" ${done && !(S.api && S.health && !S.health.ok) ? '' : 'disabled'} ${
          done
            ? ''
            : `data-tip="Still needed: ${esc(
                Intake.requiredMissing(ss)
                  .map((k) => SLOT_LABEL[k] || k)
                  .join(', '),
              )}"`
        }>Search dealers &rarr;</button>
        <button type="button" class="btn" id="itReset">Start over</button>
        <span class="hint" style="flex:1 1 200px">${!S.api ? 'Hosted demo: shows the closest example search. All dealers and offers in this demo are fictional.' : S.apiMode === 'dry-run' ? 'Engine dry run: the full flow with fictional data.' : 'Local engine: a real search with your AI. Time and usage are in the estimate above.'}</span></div>`
          : T.thread.length
            ? '<div class="row ask-go"><button type="button" class="btn" id="itReset">Start over</button></div>'
            : ''
      }
      <p class="hint it-add">Found a deal on another site yourself? Open the results and use <b>Add a quote you found</b>. Car-tographer ranks it with the same math and never visits that site.</p>
    </div></section>`;
}
// The engine's question for a slot, or null (no question for it, e.g. sales tax, or not in the chat view).
function reaskQuestion(slot) {
  if (S.inputMode !== 'ask' || !Intake.questionFor || !S.it.search) return null;
  try {
    return Intake.questionFor(slot, S.it.search) || null;
  } catch {
    return null;
  }
}
// Problems the user must fix before searching (shown on the summary row; Search stays disabled)
function rowProblems(s) {
  const out = {};
  const bad = (s.vehicles || []).filter((v) => !v.make || /\bnull\b/i.test(`${v.make} ${v.model ?? ''}`));
  if (bad.length)
    out.vehicles = `I couldn't tell which car "${bad.map((v) => v.model || v.make || '?').join('", "')}" means. Edit to name a make and model, or pick a body type.`;
  return out;
}
// Purchases: show how they pay (and the APR) and, for used, the mileage/year limits, right after the budget row
function withBuyRows(rows, s) {
  if (!s.deal || s.deal === 'lease') return rows;
  const extra = [{ slot: 'financing', value: s.financing?.type ?? null, status: s.financing?.type ? 'set' : 'default' }];
  if (s.deal === 'used')
    extra.push({
      slot: 'used_prefs',
      value: s.used ?? null,
      status: s.used?.max_mileage || s.used?.min_year || s.used?.cpo_only || s.used?.accident_free ? 'set' : 'default',
    });
  const have = new Set(rows.map((r) => r.slot)),
    add = extra.filter((r) => !have.has(r.slot));
  const i = rows.findIndex((r) => r.slot === 'budget');
  return i < 0 ? [...rows, ...add] : [...rows.slice(0, i + 1), ...add, ...rows.slice(i + 1)];
}
// Local mode: the engine re-parses an edited area as an answer to the area question (its own tax and area rules)
async function engineAreaEdit(text, before) {
  const T = S.it;
  try {
    const j = await intakeCall({ search: { ...before, meta: { ...before.meta, pending: 'area' } }, message: text });
    T.search = { ...j.search, meta: { ...j.search.meta, pending: T.q?.slot ?? null } };
    redrawIntake();
  } catch {
    /* the browser rules' result stays */
  }
}
function summaryCard(s) {
  const probs = rowProblems(s);
  const rows = [
      ...withBuyRows(Intake.summary(s), s),
      ...(S.api
        ? [
            { slot: 'scan_mode', value: scanMode(), status: S.form?.scanMode ? 'set' : 'default' },
            { slot: 'max_dealers', status: 'set' },
            { slot: 'agents', status: 'set' },
          ]
        : []),
    ],
    T = S.it;
  return `<div class="it-sum" aria-label="Search summary" tabindex="-1">
    <div class="it-sum-h"><span>Your search</span><span class="ask-src" data-tip="${T.everLlm || T.source === 'llm' ? 'Your AI phrased the questions and read your answers' : 'A fixed list of questions; no AI is used for this part'}">${T.everLlm || T.source === 'llm' ? 'questions by your AI' : 'built-in questions'}</span></div>
    ${rows
      .map(
        (r) => `<div class="it-row ${T.editing === r.slot ? 'open' : ''}" data-slot="${r.slot}">
        <div class="k">${esc(SLOT_LABEL[r.slot] || r.slot)}</div>
        <div class="v">${fmtSlot(r.slot, r.value, s, r)} ${r.status !== 'set' && !(r.slot === 'tax_rate' && r.note) ? `<span class="st ${r.status}">${r.status === 'default' ? 'default' : 'skipped'}</span>` : ''}${r.note ? `<div class="hint it-note">${esc(r.note)}</div>` : ''}${probs[r.slot] ? `<div class="it-note bad" role="alert">${esc(probs[r.slot])}</div>` : ''}</div>
        <span class="it-acts" ${LOCAL_INLINE.includes(r.slot) ? 'hidden' : ''}>${reaskQuestion(r.slot) ? `<button type="button" class="btn ghost sm" data-reask="${r.slot}" aria-label="Ask me again about ${esc(SLOT_LABEL[r.slot] || r.slot)}" data-tip="Ask me this question again in the chat">Ask again</button>` : ''}<button type="button" class="btn ghost sm${probs[r.slot] ? ' warn' : ''}" data-edit="${r.slot}" aria-expanded="${T.editing === r.slot}" aria-label="Edit ${esc(SLOT_LABEL[r.slot] || r.slot)}">${T.editing === r.slot ? 'Close' : 'Edit'}</button></span>
        ${T.editing === r.slot ? `<div class="ed" data-ed="${r.slot}">${editorHTML(r.slot, s)}<div class="row" style="justify-content:flex-start;margin-top:8px"><button type="button" class="btn primary sm" data-save="${r.slot}">Save</button><span class="hint catch" data-err></span></div></div>` : ''}
      </div>`,
      )
      .join('')}
  </div>`;
}
function redrawIntake(focusSel) {
  const box = $('.intake');
  if (!box) return;
  box.outerHTML = intakePanel();
  bindIntake();
  const th = $('.intake .ask-thread');
  if (th) th.scrollTop = th.scrollHeight;
  saveIntake();
  // On touch screens, do not move focus to the next chip or field on its own: a focused chip looks pre-picked,
  // and focusing a field pops the keyboard over the question.
  if (focusSel === '@done') {
    if (!matchMedia('(pointer: coarse)').matches) $('#itIn')?.focus({ preventScroll: true });
  } // intake finished: keep typing in the box; Search needs a deliberate click or Enter
  else if (focusSel && !(matchMedia('(pointer: coarse)').matches && /it-chips|#itIn/.test(focusSel))) $(focusSel)?.focus();
}
function bindIntake() {
  const T = S.it;
  $$('[data-inmode]').forEach(
    (b) =>
      (b.onclick = () => {
        S.inputMode = b.dataset.inmode;
        T.editing = null;
        redrawIntake(`[data-inmode="${S.inputMode}"]`);
      }),
  );
  const f = $('#itForm');
  if (f)
    f.onsubmit = (e) => {
      e.preventDefault();
      const v = $('#itIn').value.trim();
      if (!v) return;
      if (T.search && !T.nonCar) intakeAnswer({ text: v }, v);
      else intakeStart(v);
    };
  $$('[data-askex]').forEach(
    (b) =>
      (b.onclick = () => {
        S.it = newIntake();
        intakeStart(b.dataset.askex);
      }),
  );
  $$('[data-qi]').forEach(
    (b) =>
      (b.onclick = () => {
        const i = +b.dataset.qi,
          c = T.q.chips[i];
        if (T.q.multi && !isNoneChip(c)) {
          T.sel = T.sel.includes(i) ? T.sel.filter((x) => x !== i) : [...T.sel, i];
          return redrawIntake(`[data-qi="${i}"]`);
        }
        if (T.q.multi) return intakeAnswer([c.value], c.label);
        intakeAnswer(c.value, c.label);
      }),
  );
  if ($('#itDone'))
    $('#itDone').onclick = () => {
      const cs = T.sel.map((i) => T.q.chips[i]);
      intakeAnswer(
        cs.map((c) => c.value),
        cs.map((c) => c.label).join(', '),
      );
    };
  $$('[data-skip]').forEach((b) => (b.onclick = () => intakeAnswer('skip', b.dataset.skip)));
  // "Ask again": re-ask that slot in the conversation (engine questionFor + meta.pending)
  $$('[data-reask]').forEach(
    (b) =>
      (b.onclick = () => {
        const rq = reaskQuestion(b.dataset.reask);
        if (!rq) return;
        T.editing = null;
        T.search = { ...T.search, meta: { ...T.search.meta, pending: rq.slot } };
        T.q = rq;
        T.sel = [];
        T.thread.push({ role: 'ai', text: "Sure, let's change that. " + rq.text });
        redrawIntake(['area', 'vehicles', 'brands'].includes(rq.slot) ? '#itIn' : '.it-chips button');
      }),
  );
  // "Edit": inline editor on the summary row
  $$('[data-edit]').forEach(
    (b) =>
      (b.onclick = () => {
        T.editing = T.editing === b.dataset.edit ? null : b.dataset.edit;
        redrawIntake(
          T.editing
            ? `[data-ed="${T.editing}"] input, [data-ed="${T.editing}"] select, [data-ed="${T.editing}"] button`
            : `[data-edit="${b.dataset.edit}"]`,
        );
      }),
  );
  $$('.it-row .ed[data-ed]').forEach((ed) =>
    ed.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.target.matches('textarea, button, select')) {
        e.preventDefault();
        ed.querySelector('[data-save]')?.click();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        const slot = ed.dataset.ed;
        T.editing = null;
        redrawIntake(`[data-edit="${slot}"]`);
      }
    }),
  );
  $$('[data-save]').forEach(
    (b) =>
      (b.onclick = () => {
        lastAreaEdit = null;
        const slot = b.dataset.save,
          s = clone(T.search),
          errs = readEditor(slot, $(`[data-ed="${slot}"]`), s);
        if (errs.length) {
          lastAreaEdit = null;
          b.parentElement.querySelector('[data-err]').textContent = errs.join('; ');
          return;
        }
        const areaEdit = lastAreaEdit;
        lastAreaEdit = null;
        T.search = s;
        T.editing = null;
        if (areaEdit && S.api) engineAreaEdit(areaEdit, s);
        if (T.q && Intake.isComplete(s) && T.q.slot === slot) setQuestion(Intake.nextQuestion(s));
        redrawIntake(`[data-edit="${slot}"]`);
      }),
  );
  $$('[data-setdeal]').forEach(
    (b) =>
      (b.onclick = () => {
        T.search = { ...clone(T.search), deal: b.dataset.setdeal };
        if (S.inputMode === 'ask') T.editing = null;
        redrawIntake(`[data-setdeal="${b.dataset.setdeal}"]`);
      }),
  );
  // "Use the form": every editor writes straight into the search as you change it
  if (S.inputMode === 'form')
    $$('.it-form [data-ed]').forEach((ed) => {
      ed.addEventListener('change', () => {
        const s = clone(T.search);
        lastAreaEdit = null;
        const errs = readEditor(ed.dataset.ed, ed, s);
        const areaEdit = lastAreaEdit;
        lastAreaEdit = null;
        if (areaEdit && S.api && !errs.length) setTimeout(() => engineAreaEdit(areaEdit, s), 0);
        T.err = errs.length ? esc(errs.join('; ')) : '';
        if (!errs.length) T.search = s;
        const go = $('#itGo');
        if (go) go.disabled = !Intake.isComplete(T.search);
        $('#formErr').hidden = !T.err;
        $('#formErr').innerHTML = T.err;
      });
    });
  $$('[data-tax-use]').forEach(
    (b) =>
      (b.onclick = () => {
        T.search = { ...clone(T.search), tax_rate: +b.dataset.taxUse };
        redrawIntake('[data-edit="tax_rate"]');
      }),
  );
  $$('[data-maxd]').forEach(
    (b) =>
      (b.onclick = () => {
        S.form.maxDealers = +b.dataset.maxd;
        redrawIntake(`[data-maxd="${b.dataset.maxd}"]`);
      }),
  );
  $$('[data-agents-step]').forEach(
    (b) =>
      (b.onclick = () => {
        S.form.agents = Math.min(8, Math.max(1, nAgents() + +b.dataset.agentsStep));
        if (S.form.agents <= 4) S.form.agentsOk = false;
        redrawIntake(`[data-agents-step="${b.dataset.agentsStep}"]:not([disabled]), .stepper output`);
      }),
  );
  if ($('#agentsOk'))
    $('#agentsOk').onchange = (e) => {
      S.form.agentsOk = e.target.checked;
      redrawIntake('#agentsOk');
    };
  scheduleEstimate();
  if ($('#itReset'))
    $('#itReset').onclick = () => {
      S.it = newIntake();
      if (S.form) S.form.pick = null;
      redrawIntake('#itIn');
    };
  $$('[data-pickmap]').forEach((b) => (b.onclick = () => openMapPicker(b)));
  $$('[data-unpick]').forEach(
    (b) =>
      (b.onclick = () => {
        S.form.pick = null;
        redrawIntake('[data-pickmap]');
      }),
  );
  if ($('#itIn')) $('#itIn').addEventListener('focus', () => ensureAreaGeo().catch(() => {}), { once: true });
  if ((T.q?.slot === 'area' || T.editing === 'area' || T.editing === 'tax_rate' || S.inputMode === 'form') && !Intake.areaGeo())
    ensureAreaGeo().catch(() => {});
  if ($('#itGo')) $('#itGo').onclick = () => startSearchFromIntake();
  $$('.it-form input:not([type=checkbox]):not([type=radio])').forEach((inp) =>
    inp.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      inp.closest('[data-ed]')?.dispatchEvent(new Event('change', { bubbles: true }));
      setTimeout(() => {
        const g = $('#itGo');
        if (g && !g.disabled) g.click();
      }, 0);
    }),
  );
  $$('[data-demo-play]').forEach(
    (b) => (b.onclick = () => playDemo(b.dataset.demoPlay, { kind: 'example', request: T.demoOffer?.request || '' })),
  );
}
/* ---- "Pick on map" (lazy: Leaflet + the cluster plugin + the dealer directory load only when opened) ---- */
async function openMapPicker(btn) {
  const T = S.it;
  if (!T.search) T.search = Object.assign(Intake.emptySearch(), { deal: 'lease' });
  S.form ||= { agents: 4 };
  const label = btn?.textContent;
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Opening the map…';
  }
  try {
    const loadPicker = () => loadMaps().then(() => import('./picker.js'));
    let mod;
    try {
      mod = await loadPicker();
    } catch {
      await new Promise((r) => setTimeout(r, 900));
      mod = await loadPicker();
    } // one quiet retry
    const { openPicker } = mod;
    const makes = [...new Set((T.search.vehicles || []).map((v) => v.make).filter(Boolean))];
    await openPicker({ area: T.search.area, makes, pick: S.form.pick?.restore, hosted: !S.api, onDone: applyPick });
  } catch (e) {
    // show the problem next to the button that failed, with a Retry
    if (btn?.isConnected) {
      btn.disabled = false;
      btn.textContent = label;
      btn.parentElement.querySelector('.pick-err')?.remove();
      btn.insertAdjacentHTML(
        'afterend',
        `<span class="hint bad pick-err" role="alert">Couldn't open the map (${esc(/fetch|import|module/i.test(e.message) ? 'the map code did not load. If the site was just updated, reload the page; otherwise check your connection' : e.message)}). <button type="button" class="btn sm" data-pick-retry>Retry</button></span>`,
      );
      const r = btn.parentElement.querySelector('[data-pick-retry]');
      r.onclick = () => {
        r.parentElement.remove();
        openMapPicker(btn);
      };
      r.focus();
      return;
    }
    T.err = 'Could not open the map: ' + esc(e.message);
    redrawIntake('#formErr');
  } finally {
    if (btn?.isConnected && btn.disabled) {
      btn.disabled = false;
      btn.textContent = label;
    }
  }
}
async function applyPick(r) {
  const T = S.it,
    before = clone(T.search),
    s = clone(T.search);
  const prevEst = Intake.estimateTaxRate(taxZip(s))?.rate ?? -1;
  s.area = Intake.normalizeArea(r.area).area;
  S.form.pick = {
    dealer_ids: r.dealer_ids,
    exclude_dealer_ids: r.exclude_dealer_ids,
    n: r.with_site,
    selected: r.selected,
    zip: r.zip,
    restore: r.restore,
  };
  // Tax follows the new area unless the user set their own rate (same rule as editing Where): the shared rules
  // recompute it for a whole-area answer; fall back to the state rate of the picked dealers' ZIP.
  const taxWasMine =
    Intake.summary(before).find((x) => x.slot === 'tax_rate')?.status === 'set' &&
    Math.abs((before.tax_rate ?? -1) - prevEst) > 1e-9 &&
    !Intake.summary(before).find((x) => x.slot === 'tax_rate')?.tax_kind;
  if (taxWasMine) s.tax_rate = before.tax_rate;
  else {
    let t = null;
    try {
      t = Intake.applyAnswer({ ...before, meta: { ...before.meta, pending: 'area' } }, { area: r.area }).tax_rate;
    } catch {}
    s.tax_rate = t != null && Math.abs(t - (before.tax_rate ?? -1)) > 1e-9 ? t : (Intake.estimateTaxRate(r.zip)?.rate ?? t ?? s.tax_rate);
  }
  s.meta = { ...s.meta, defaulted: (s.meta?.defaulted || []).filter((k) => k !== 'area'), pending: null };
  T.search = s;
  T.editing = null;
  if (S.inputMode === 'ask' && T.q?.slot === 'area') {
    T.thread.push({ role: 'user', text: `Picked ${r.with_site.toLocaleString()} dealers on the map` });
    if (S.api) {
      // the engine takes a whole area as the answer to the area question
      try {
        const j = await intakeCall({ search: { ...before, meta: { ...before.meta, pending: 'area' } }, answer: { area: r.area } });
        T.search = j.search;
        noteSource(j.source);
        T.source = j.source || T.source;
        setQuestion(j.question, j.message);
        return redrawIntake(focusTarget());
      } catch (e) {
        if (!e.fallback) {
          T.thread.push({
            role: 'ai',
            text: e.bad ? `I couldn't use that area: ${e.message}.` : 'Could not reach the local engine: ' + e.message,
          });
          return redrawIntake('#itIn');
        }
      }
    }
    setQuestion(Intake.nextQuestion(s));
    return redrawIntake(focusTarget());
  }
  redrawIntake('[data-edit="area"], [data-pickmap]');
}
/* ---- hosted demo: which recorded search (if any) matches the request ---- */
const STATE_NAMES = {
  AL: 'Alabama',
  AK: 'Alaska',
  AZ: 'Arizona',
  AR: 'Arkansas',
  CA: 'California',
  CO: 'Colorado',
  CT: 'Connecticut',
  DE: 'Delaware',
  DC: 'District of Columbia',
  FL: 'Florida',
  GA: 'Georgia',
  HI: 'Hawaii',
  ID: 'Idaho',
  IL: 'Illinois',
  IN: 'Indiana',
  IA: 'Iowa',
  KS: 'Kansas',
  KY: 'Kentucky',
  LA: 'Louisiana',
  ME: 'Maine',
  MD: 'Maryland',
  MA: 'Massachusetts',
  MI: 'Michigan',
  MN: 'Minnesota',
  MS: 'Mississippi',
  MO: 'Missouri',
  MT: 'Montana',
  NE: 'Nebraska',
  NV: 'Nevada',
  NH: 'New Hampshire',
  NJ: 'New Jersey',
  NM: 'New Mexico',
  NY: 'New York',
  NC: 'North Carolina',
  ND: 'North Dakota',
  OH: 'Ohio',
  OK: 'Oklahoma',
  OR: 'Oregon',
  PA: 'Pennsylvania',
  RI: 'Rhode Island',
  SC: 'South Carolina',
  SD: 'South Dakota',
  TN: 'Tennessee',
  TX: 'Texas',
  UT: 'Utah',
  VT: 'Vermont',
  VA: 'Virginia',
  WA: 'Washington',
  WV: 'West Virginia',
  WI: 'Wisconsin',
  WY: 'Wyoming',
  PR: 'Puerto Rico',
};
const zipState = (z) => (z ? (Intake.estimateTaxRate(String(z))?.state ?? null) : null);
function userPlace(s) {
  const parts = s.area?.include || [];
  const zip = s.area?.zip || parts.find((p) => p.zip)?.zip || S.form?.pick?.zip || null;
  let state = zipState(zip);
  for (const p of parts) state ||= p.state || (p.region && (Intake.areaGeo()?.regions?.[p.region]?.state || 'CA')) || null;
  if (!state) state = /,\s*([A-Z]{2})\b/.exec(s.area?.text || '')?.[1] || null;
  const text = `${s.area?.text || ''} ${parts.map((p) => p.city || p.county || p.region || '').join(' ')}`.toLowerCase();
  const zip3 = zip ? +String(zip).slice(0, 3) : null;
  const bay =
    (zip3 != null && zip3 >= 940 && zip3 <= 951) ||
    parts.some((p) => p.region === 'bay_area') ||
    /san francisco|bay area|oakland|san jose|berkeley|palo alto|fremont/.test(text);
  return { zip, state, bay };
}
// Body types of the example searches' models (the demo has no body field), for "an SUV" style requests
const DEMO_BODY = { civic: 'sedan', accord: 'sedan', camry: 'sedan', rav4: 'suv', 'model 3': 'sedan', 'model y': 'suv' };
const bodyFits = (x, s) =>
  (s.body || []).some((b) => x.vehicles.some((v) => DEMO_BODY[v.toLowerCase().split(' ').slice(1).join(' ')] === b));
function demoMatch(s) {
  return scoreDemos(s, S.searches, userPlace(s), zipState); // scoring rules: logic.js
}
const requestText = (s) =>
  [
    (s.vehicles || []).map(vehLabel).join(', ') ||
      (s.body || [])
        .filter((b) => b !== 'any')
        .map((b) => L_BODY[b] || b)
        .join(', ') ||
      'a car',
    L_DEAL[s.deal]?.toLowerCase(),
    areaText(s) ? 'in ' + areaText(s) : '',
  ]
    .filter(Boolean)
    .join(' · ');
function userAssumptions(s) {
  const a = {};
  if (s.miles_per_year) a.miles_per_year = s.miles_per_year;
  const t = s.tax_rate ?? Intake.areaTaxRate(s);
  if (t != null) a.tax_rate = t;
  if (s.money_down) a.money_down = s.money_down;
  if (s.credit_tier) a.credit_tier = s.credit_tier;
  if (s.eligible_for?.length) a.eligible_for = s.eligible_for;
  if (s.budget?.max_due) a.max_due = s.budget.max_due;
  if (s.financing?.type === 'own_bank' && s.financing.apr) a.own_apr = s.financing.apr;
  try {
    Object.assign(a, Intake.registrationFor?.(s) || {});
  } catch {} // the shopper's state's registration, not the recording's
  return a;
}
// The shopper's own limits for a recording: kept across dataset switches; lease limits (monthly, due at signing)
// are never applied silently to purchase rows, or purchase limits to leases.
function limitsFor(rec) {
  const L0 = S.userLimits,
    n = S.demoNotice;
  if (!L0 || !rec) return;
  const sameKind = !n?.userDeal || n.userDeal === 'any' || (n.userDeal === 'lease') === (rec.mode === 'lease');
  const keep = sameKind
    ? L0
    : {
        maxPrice: rec.mode !== 'lease' ? L0.maxPrice : null,
        maxMiles: rec.mode === 'used' ? L0.maxMiles : null,
        minYear: rec.mode === 'used' ? L0.minYear : null,
      };
  S.pendingFilters = { maxMonthly: null, maxDue: null, maxPrice: null, maxMiles: null, minYear: null, ...keep };
  n &&
    (n.skippedLimits = sameKind
      ? null
      : budgetText({ maxMonthly: L0.maxMonthly, maxDue: L0.maxDue, maxPrice: rec.mode === 'lease' ? L0.maxPrice : null }) || null);
}
function playDemo(id, notice) {
  const us = S.it.search,
    rec = S.searches.find((x) => x.id === id);
  S.demoNotice = {
    id,
    assumptions: us ? userAssumptions(us) : null,
    taxState: us ? userPlace(us).state : null,
    userDeal: us?.deal || null,
    userModels: (us?.vehicles || []).map((v) => `${v.make} ${v.model || ''}`.trim().toLowerCase()),
    userModelNames: (us?.vehicles || []).map((v) => v.model).filter(Boolean),
    ...notice,
  };
  S.userLimits = S.pendingFilters ? { ...S.pendingFilters } : S.userLimits || null;
  limitsFor(rec);
  saveIntake();
  S.it.demoOffer = null;
  if (S.search?.id === id) applyPendingFilters();
  go('#/run/' + id);
}
// Does any offer in a recording fit the shopper's budget (all-in monthly, or out the door for purchases)?
async function fitsBudget(x, s) {
  const b = s.budget || {};
  if (!b.max_monthly && !b.max_out_the_door) return true;
  let offers = [];
  try {
    offers = await getJSON(x.offers_file);
  } catch {
    return true;
  }
  return offers.some(
    (o) =>
      (!b.max_monthly || o.true_cost.monthly_all_in <= b.max_monthly) &&
      (!b.max_out_the_door || o.mode === 'lease' || (otd(o) ?? o.price.sale_price ?? 0) <= b.max_out_the_door),
  );
}
const demoCardLabel = (x) => `${L_DEAL[x.mode] || x.mode} · ${x.vehicles.join(', ')} · ${x.area?.label || ''}`;
function demoOfferHTML(T) {
  const o = T.demoOffer;
  if (!o) return '';
  if (o.none)
    return `<div class="notice demo-offer none" id="demoOffer" role="alert" tabindex="-1">
    <p><b>The hosted demo only has ${S.searches.length} example searches, and none match yours</b> (${esc(o.request)}). Your full search works when you <a href="#/how/install">run Car-tographer yourself</a>.</p>
    <p class="hint" style="margin:6px 0">You can still explore a recorded example to see how it works:</p>
    <div class="demo-cards">${o.others
      .map((id) => {
        const x = S.searches.find((y) => y.id === id);
        return x
          ? `<button type="button" class="demo-card" data-demo-play="${esc(id)}"><div class="t">${esc(x.title)}</div><div class="m">${esc(demoCardLabel(x))}</div></button>`
          : '';
      })
      .join('')}</div></div>`;
  const t = (id) => S.searches.find((x) => x.id === id)?.title || id;
  return `<div class="notice demo-offer" id="demoOffer" role="alert">
    <p><b>The hosted demo can't search live.</b> No example search matches <q>${esc(o.request)}</q>. Here's an example instead. It is not your search.</p>
    <div class="row"><button type="button" class="btn primary sm" data-demo-play="${esc(o.best)}">Watch: ${esc(t(o.best))}</button>${o.others.map((id) => `<button type="button" class="btn sm" data-demo-play="${esc(id)}">${esc(t(id))}</button>`).join('')}</div>
    <p class="hint" style="margin:6px 0 0">To search <q>${esc(o.request)}</q> for real, <a href="#/how/install">run Car-tographer on your computer</a> with your own AI plan.</p></div>`;
}
const repriceNote = (s) => {
  const n = s._repriced;
  if (!n) return '';
  const bits = [
    n.miles_per_year && s.mode === 'lease' ? `${(+n.miles_per_year).toLocaleString()} mi/yr` : '',
    n.tax_rate != null ? `${+(n.tax_rate * 100).toFixed(3)}% tax` : '',
  ].filter(Boolean);
  const taxSt = S.demoNotice?.taxState,
    demoSt = zipState(s.area?.zip);
  const why =
    taxSt && demoSt && taxSt !== demoSt && n.tax_rate != null
      ? `<br><span class="hint">Taxed at your ${esc(STATE_NAMES[taxSt] || taxSt)} rate (${+(n.tax_rate * 100).toFixed(3)}%) because you register the car where you live.</span>`
      : '';
  return `<p class="reprice" data-tip="True costs use your answers instead of the example's (${(+s.assumptions?.miles_per_year || 10000).toLocaleString()} mi/yr, ${+((s.assumptions?.tax_rate ?? 0) * 100).toFixed(3)}% tax). Mileage over each lease's allowance is priced in.">&#8635; Re-priced for your ${esc(bits.join(' and ') || 'answers')}${why}${n.registration_state && n.registration_state !== zipState(s.area?.zip) ? `<br><span class="hint">Registration: ${n.registration_label ? esc(n.registration_label) : `a rough estimate for ${esc(STATE_NAMES[n.registration_state] || n.registration_state)} (about ${usd(n.registration_first_year ?? DEFAULT_ASSUMPTIONS.registration_first_year)} the first year, ${usd(n.registration_renewal ?? DEFAULT_ASSUMPTIONS.registration_renewal)} after); check your state's fee`}.</span>` : ''}</p>`;
};
// Banner on the run and results pages of a recorded demo reached from the intake
function demoBanner(s) {
  const n = S.demoNotice;
  if (S.api || !n || n.id !== s.id) return '';
  const DEALW = { lease: 'leases', new: 'new-car purchases', used: 'used-car purchases' };
  const dealMismatch = n.userDeal && n.userDeal !== 'any' && n.userDeal !== s.mode;
  const modelsDiffer =
    n.userModels?.length && !n.userModels.some((m) => s.vehicles.some((v) => v.toLowerCase().includes(m.split(' ').pop())));
  const extra =
    (dealMismatch
      ? `<span class="mismatch">You asked about ${esc(DEALW[n.userDeal] || n.userDeal)}. This example is ${esc(s.vehicles.join(' / '))} <b>${esc((DEALW[s.mode] || s.mode).toUpperCase())}</b>${s.mode !== 'lease' ? ' (loans)' : ''}, so the monthly numbers are ${s.mode !== 'lease' ? 'loan payments, not lease payments' : 'lease payments, not loan payments'}.</span>`
      : '') +
    (modelsDiffer && !dealMismatch
      ? '<span>Different models from the ones you asked about.</span>'
      : modelsDiffer
        ? ' <span>(Different models too.)</span>'
        : '') +
    (() => {
      const miss = (n.userModelNames || []).filter((m) => !s.vehicles.some((v) => v.toLowerCase().includes(m.toLowerCase())));
      if (miss.length && !modelsDiffer) return `<span>This example has no ${esc(miss.join(' or '))} offers.</span>`;
      // models in the example that the shopper didn't ask for (e.g. Accords when they asked for a Civic)
      const asked = (n.userModelNames || []).map((m) => m.toLowerCase());
      const extra = asked.length && !modelsDiffer ? s.vehicles.filter((v) => !asked.some((m) => v.toLowerCase().includes(m))) : [];
      return extra.length ? `<span>It also has ${esc(extra.join(' and '))} offers; untick them under Filters → Model.</span>` : '';
    })() +
    (S.form?.pick?.n
      ? `<span><b>These example offers are not from the dealers you picked.</b> All dealers and offers in this demo are fictional.</span>`
      : '') +
    (S.areaInside?.id === s.id
      ? (() => {
          // say what the area filter actually did: often every example dealer is already inside it
          const n0 = S.dealers.length,
            k = S.dealers.filter((d) => S.areaInside.set.has(d.id)).length;
          return k >= n0
            ? `<span>All ${n0} example dealers are inside your area, so none are hidden.</span>`
            : `<span>Only the ${k} of ${n0} example dealers inside your area are shown.</span>`;
        })()
      : areaText(S.it?.search)
        ? `<span>${esc(n.areaNote || `This example is from ${s.area?.label || 'another area'}; your ${areaText(S.it.search)} area isn't applied.`)}</span>`
        : '') +
    (n.skippedLimits
      ? `<span>Your limits (${esc(n.skippedLimits)}) are for ${esc(DEALW[n.userDeal] || 'your deal type')}, so they are not applied to these rows.</span>`
      : '');
  return n.kind === 'match'
    ? `<div class="notice demo-ban" role="note">${extra ? `<div class="demo-ban big" style="margin:0 0 8px">${extra}</div>` : ''}Example search closest to your request (<q>${esc(n.request)}</q>). The hosted demo only shows example searches; <a href="#/how/install">run Car-tographer on your computer</a> to search live.</div>`
    : `<div class="demo-ban big" role="note"><b>This is an example, not your search.</b><span>You asked for <q>${esc(n.request)}</q>. The hosted demo can't search live, so it's showing ${esc(s.title)} to show how Car-tographer works. <a href="#/how/install">Run it on your computer</a> for real results.</span>${extra}</div>`;
}
function searchBody(s) {
  const body = { ...Intake.toSearchRequest(s), agents: nAgents(), scan_mode: scanMode(), max_dealers: maxDealers() };
  if (S.form?.pick?.dealer_ids?.length) {
    body.dealer_ids = S.form.pick.dealer_ids;
    if (S.form.pick.exclude_dealer_ids?.length) body.exclude_dealer_ids = S.form.pick.exclude_dealer_ids;
  }
  if (body.agents > 4 && S.form?.agentsOk) body.confirm_many_agents = true;
  return body;
}
async function startSearchFromIntake() {
  const T = S.it,
    s = T.search;
  if (!s || !Intake.isComplete(s) || Object.keys(rowProblems(s)).length) return;
  Intake.toSearchRequest(s); // throws if the search is incomplete (the request itself is built in searchBody)
  S.pendingFilters = {
    maxMonthly: s.budget?.max_monthly ?? null,
    maxDue: s.budget?.max_due ?? null,
    maxPrice: s.budget?.max_out_the_door ?? null,
    maxMiles: s.deal === 'used' ? (s.used?.max_mileage ?? null) : null,
    minYear: s.deal === 'used' ? (s.used?.min_year ?? null) : null,
  };
  const ranked = demoMatch(s),
    top = ranked[0];
  if (!S.api) {
    if (!top) return;
    const request = requestText(s);
    if (top.match) return playDemo(top.x.id, { kind: 'match', request });
    // nothing recorded shares a car AND a place: say so, never pass a recorded search off as theirs.
    // Prefer a recording of the same deal type (a lease shopper sees leases), even if the models differ.
    // Partial matches: deal type first (loan payments mislead a lease shopper more than a different model does),
    // then models, then area. A same-deal recording with other models is offered only if some of its offers fit
    // the shopper's budget; otherwise the honest "none match" screen.
    const cands = ranked.filter((r) => s.deal === 'any' || r.x.mode === s.deal);
    let sameDeal = cands.find((r) => r.veh > 0) || null;
    if (!sameDeal)
      for (const r of cands)
        if (await fitsBudget(r.x, s)) {
          sameDeal = r;
          break;
        }
    // An example that fits the body type (or models) AND the place beats one that only shares the deal type:
    // "lease an SUV near 78701" is closer to the Austin RAV4 example than to the SF Civic leases.
    const near = ranked.find((r) => r.place && (r.veh > 0 || bodyFits(r.x, s)));
    if (near && near !== sameDeal && !(sameDeal && (sameDeal.veh > 0 || sameDeal.place))) sameDeal = near;
    if (!sameDeal) {
      T.demoOffer = { none: true, request, others: ranked.map((r) => r.x.id) };
      return redrawIntake('#demoOffer');
    }
    T.demoOffer = { request, best: sameDeal.x.id, others: ranked.filter((r) => r !== sameDeal).map((r) => r.x.id) };
    return redrawIntake('#demoOffer .btn.primary');
  }
  if (!manyOk()) return;
  const body = searchBody(s);
  if (S.apiMode === 'dry-run' && top) body.demo_id = top.x.id;
  const btn = $('#itGo');
  btn.disabled = true;
  btn.textContent = 'Starting…';
  try {
    const r = await fetch('/api/search', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (r.status === 202 && j.id) {
      go('#/run/' + j.id);
      return;
    }
    T.err =
      r.status === 409 && j.id
        ? `${esc(j.error || 'Another search is already running.')} <a class="btn sm" href="#/run/${esc(j.id)}">Watch it</a>`
        : esc(j.error || 'The engine answered HTTP ' + r.status + '.');
  } catch (err) {
    T.err = 'Could not reach the local engine: ' + esc(err.message);
  }
  redrawIntake('#formErr');
}

// Titles for past runs ("RAV4 / CR-V lease · Phoenix") when /api/runs only lists ids: fetched once each, cached
async function runTitles() {
  let cache = {};
  try {
    cache = JSON.parse(sessionStorage.getItem('ct-run-titles') || '{}');
  } catch {}
  const ids = (S.pastRuns || [])
    .slice(0, 8)
    .map((r) => (typeof r === 'string' ? r : r.id))
    .filter((id) => !cache[id]);
  await Promise.all(
    ids.map((id) =>
      fetch(`/api/runs/${encodeURIComponent(id)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          const t = j?.search?.title || j?.search?.area_label;
          if (t) cache[id] = t;
        })
        .catch(() => {}),
    ),
  );
  try {
    sessionStorage.setItem('ct-run-titles', JSON.stringify(cache));
  } catch {}
  S.pastRuns = (S.pastRuns || []).map((r) => (typeof r === 'string' ? (cache[r] ? { id: r, title: cache[r] } : r) : r));
  if (ids.length && /^#\/?(search)?$/.test(location.hash || '#/')) {
    const box = $('.intake');
    if (box) renderSearch();
  }
}
// "20261223004216-qp21" -> "Dec 23, 12:42 AM"
function runDate(id) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(String(id));
  if (!m) return String(id);
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]));
  /* run ids are stamped in UTC */ return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}
// The author's note and the demo disclosure (hosted demo only). Opinion; names no dealer and no person.
const manifesto = () => `<section class="manifesto" aria-labelledby="whyH">
        <div class="mf-label" id="whyH">// why this exists</div>
        <p class="mf-text">i HATE dealerships. they rely on people not knowing there's a better deal down the street, then they wrap things in hidden fees. their sites are a maze of widgets and fine print that normal scrapers can't make sense of. so i built a tool that uses an llm to read dealer sites for deals, checks the fine print, and gives you the info they hope you don't have.</p>
        <p class="mf-sig">— the author</p>
      </section>
      <p class="mf-note">Demo build. Every dealer, price and offer on this site is fictional. Parts of the full tool (the real dealer directory and a dataset built from real advertised prices) are withheld from this public version for legal reasons.</p>`;
function renderSearch() {
  const s0 = S.searches[0] || {};
  S.form ||= { agents: 4 };
  const r0 = s0.run || {};
  view.innerHTML = `
  <section class="hero" aria-labelledby="heroH">
    <div class="hero-copy">
      <div class="eyebrow">Car-tographer · maps car deals by true cost</div>
      <h1 id="heroH">Find the real cost<br/><span class="glow">of a car deal</span></h1>
      <p class="lede">AI agents read local dealers' offers, fine print included, and rank them by what you'd <em>actually</em> pay each month.</p>
      ${!S.api ? manifesto() : ''}
      <div class="row hero-cta"><button class="btn primary lg" id="tryDemo">${S.api ? 'Start a search' : 'Try the demo'} &rarr;</button><a class="btn lg d-only" href="#/how/install">How it works</a><small class="m-only m-cta-note">${S.api ? 'Replays an example first · fictional dealers' : 'Replays an example search · fictional dealers'}</small></div>
      <ul class="tech" aria-label="What it does">${['Agents read in parallel', 'Reads the fine print', 'True monthly cost', 'Runs on your computer', 'No tracking'].map((t) => `<li>${t}</li>`).join('')}</ul>
      ${AUTHOR_LINKS.length ? `<p class="author-links">${AUTHOR_LINKS.map((l) => `<a href="${esc(l.href)}" target="_blank" rel="noopener noreferrer">${esc(l.label)}</a>`).join(' · ')}</p>` : ''}
    </div>
    <div class="term" aria-hidden="true">
      <div class="term-h"><i></i><i></i><i></i><span>simulated example run · activity log</span></div>
      <pre><span class="p">search</span> ${esc((s0.vehicles || []).join(', '))} · ${esc(MODES[s0.mode] || s0.mode || 'Lease')} · ZIP ${esc(s0.area?.zip || '94103')} · ${s0.area?.radius_miles || 60} mi
<span class="d">▸ found ${r0.dealers_found ?? '–'} dealers · ${r0.agents ?? '–'} agents reading</span>
<span class="d">▸ A1 → specials page · reading the fine print…</span>
<span class="ok">✓ ${r0.dealers_read ?? '–'} dealers read · ${r0.dealers_blocked ?? 0} skipped (site said no)</span>
<span class="ok">✓ ${r0.offers_found ?? '–'} offers · ranked by true $/mo</span>
<span class="w">! most ads leave out fees, tax and money down</span>
<span class="cursor">▌</span></pre>
    </div>
  </section>
  <div class="eyebrow" id="search">01 · Search</div>
  <h2 style="font-size:20px;margin-bottom:12px">Find the real cheapest car deal near you</h2>
  <div class="search-grid">
    ${intakePanel()}
    <div style="display:grid;gap:16px;align-content:start">
      <section class="panel" aria-labelledby="demoH">
        ${
          S.api && S.pastRuns?.length
            ? `<div class="panel-h"><h2>Your past searches</h2><span class="pill">local</span></div><div class="panel-b">${S.pastRuns
                .slice(0, 8)
                .map((r) => {
                  const id = typeof r === 'string' ? r : r.id;
                  return `<a class="demo-card" href="#/results/${esc(id)}"><div class="t">${esc((typeof r === 'object' && r.title) || 'Search from ' + runDate(id))}</div><div class="m">${typeof r === 'object' && r.title ? esc(runDate(id)) + ' · ' : ''}open results</div></a>`;
                })
                .join('')}${(S.unfinishedRuns || [])
                .slice(0, 4)
                .map(
                  (u) =>
                    `<div class="demo-card off"><div class="t">${esc(u.title || 'Search from ' + runDate(u.id))}</div><div class="m">${u.state === 'interrupted' ? "Interrupted (the engine stopped); it can't be resumed. Start it again from the search above." : 'Ended with an error.'}</div></div>`,
                )
                .join('')}</div>`
            : ''
        }
        <div class="panel-h"><h2 id="demoH">Example searches${S.api ? ' (replay)' : ''}</h2><span class="pill">fictional dealers</span></div>
        <div class="panel-b">${
          S.searches
            .map(
              (s) => `
          <button class="demo-card" data-demo="${esc(s.id)}">
            <div class="t">${esc(s.title)} ${dataTag(s)}</div>
            <div class="m">${esc(MODES[s.mode] || s.mode)} · ${s.run.agents} agents · ${s.run.dealers_found} dealers · ${s.run.offers_found} offers · ${s.run.minutes} min</div>
          </button>`,
            )
            .join('') || '<p class="muted">No demo searches found.</p>'
        }
        </div>
      </section>
      <section class="panel"><div class="panel-h"><h2>What happens next</h2><a href="#/how/install" class="btn ghost sm">How it works</a></div>
        <div class="panel-b"><ol class="steps-mini">
          <li><span class="stepnum">1</span><span><b>A few questions.</b> Only what changes the result; everything else gets a default you can edit.</span></li>
          <li><span class="stepnum">2</span><span><b>Agents read in parallel.</b> Each agent opens a dealer's specials page and reads every offer, fine print included.</span></li>
          <li><span class="stepnum">3</span><span><b>Work out the true cost.</b> Fees, tax and money down are folded in, so a "$199/mo" ad shows its real price.</span></li>
          <li><span class="stepnum">4</span><span><b>Rank and explain.</b> Cheapest real cost first, with every catch spelled out in plain English.</span></li>
        </ol></div></section>
    </div>
  </div>`;
  bindIntake();
  $$('[data-demo]').forEach((b) => (b.onclick = () => go('#/run/' + b.dataset.demo)));
  $('#tryDemo').onclick = () => go('#/run/' + (S.searches[0]?.id || ''));
}

export {
  ASK_EXAMPLES,
  CAR_VERTICALS,
  SLOT_LABEL,
  SCAN_MODES,
  scanMode,
  LOCAL_INLINE,
  maxDealers,
  nAgents,
  dealerCount,
  manyOk,
  localControl,
  estimateHTML,
  estTimer,
  scheduleEstimate,
  L_DEAL,
  L_PROG,
  L_MH,
  L_MD,
  L_TIME,
  L_CREDIT,
  L_FIN,
  L_BODY,
  newIntake,
  IT_KEY,
  saveIntake,
  vehLabel,
  clone,
  geoReady,
  ensureAreaGeo,
  geoOrTimeout,
  pickNote,
  areaText,
  areaRadius,
  taxZip,
  fmtSlot,
  opt,
  chk,
  num,
  editorHTML,
  lastAreaEdit,
  readEditor,
  FORM_SLOTS,
  intakeCall,
  isNoneChip,
  chipLabel,
  rulesNext,
  noteSource,
  setQuestion,
  intakeStart,
  intakeAnswer,
  focusTarget,
  intakePanel,
  reaskQuestion,
  rowProblems,
  withBuyRows,
  engineAreaEdit,
  summaryCard,
  redrawIntake,
  bindIntake,
  openMapPicker,
  applyPick,
  STATE_NAMES,
  zipState,
  userPlace,
  demoMatch,
  requestText,
  userAssumptions,
  limitsFor,
  playDemo,
  fitsBudget,
  demoCardLabel,
  demoOfferHTML,
  repriceNote,
  demoBanner,
  searchBody,
  startSearchFromIntake,
  runTitles,
  runDate,
  renderSearch,
};
