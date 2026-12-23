import { repriceOffer, dealersInArea, rankIfAdded } from './logic.js';
import { DEFAULT_ASSUMPTIONS } from '../../engine/rank/rank.mjs';

import { rankOffers } from '../../engine/rank/rank.mjs';

import { validateArea } from '../../engine/lib/area.mjs';
import { S, getJSON } from './util.js';
import { renderCompare, saveCompare } from './compare.js';
import { isUser, mergeUserOffers } from './quote.js';
import { areaText, ensureAreaGeo, userPlace, zipState } from './intake.js';
import { renderResults } from './results.js';
import { trueMo } from './offers.js';

/* ---------------- data loading and demo re-pricing ---------------- */
function setData(search, offers, dealers) {
  S.search = search;
  S.offers = offers;
  S.dealers = dealers;
  S.dealerById = Object.fromEntries(dealers.map((d) => [d.id, d]));
  S.rowsShown = 25;
  S.filters.models = new Set();
  S.filters.modes = new Set();
  S.filters.trim = '';
  S.filters.dealer = '';
  S.filters.maxDue = null;
  S.filters.maxMiles = null;
  S.filters.minYear = null;
  S.filters.maxMonthly = null;
  S.filters.maxPrice = null;
  S.sel = 0;
  S.compare = S.compare.filter((id) => offers.some((o) => o.id === id));
  saveCompare();
  applyPendingFilters();
  mergeUserOffers();
}
function applyPendingFilters() {
  const pf = S.pendingFilters;
  if (!pf) return;
  for (const k of ['maxMonthly', 'maxPrice', 'maxDue', 'maxMiles', 'minYear']) if (pf[k] != null) S.filters[k] = pf[k];
  S.pendingFilters = null;
}
// Returns 'ok' | 'running' | 'error'. Demo ids load ./data files; other ids come from the local engine (never on the hosted demo).
async function loadSearch(id) {
  if (id && S.api && !S.searches.some((x) => x.id === id)) {
    if (S.search?.id === id) return 'ok';
    try {
      const r = await fetch(`/api/runs/${encodeURIComponent(id)}`, { cache: 'no-store' });
      const j = await r.json().catch(() => ({}));
      if (r.status === 202) return 'running';
      if (!r.ok) {
        S.loadError = j.error || 'HTTP ' + r.status;
        return 'error';
      }
      setData({ ...j.search, id, _live: true, run: j.search?.run || {} }, j.offers || [], j.dealers || []);
      const down = { zero: 1000, low: 3000, any: null }[S.pendingDown];
      if (S.pendingDown) {
        if (S.filters.maxDue == null) S.filters.maxDue = down ?? null;
        S.pendingDown = null;
      }
      return 'ok';
    } catch (e) {
      S.loadError = e.message;
      return 'error';
    }
  }
  // an id that names no example (a mistyped or old link) is reported, never swapped for the first example silently
  if (id && !S.searches.some((x) => x.id === id)) return 'missing';
  const s = S.searches.find((x) => x.id === id) || S.searches[0];
  if (!s) return 'error';
  if (S.search?.id === s.id) {
    reprice();
    areaFilterFor(S.search);
    return 'ok';
  }
  const [offers, dealers] = await Promise.all([getJSON(s.offers_file), getJSON(s.dealers_file)]);
  setData(s, offers, dealers);
  reprice();
  areaFilterFor(S.search);
  return 'ok';
}
/* Hosted demo: re-price a recorded search with the shopper's own answers (miles, tax, money down, credit, programs).
   The change is computed as a difference (yours minus the recording's assumptions) and added to the recorded
   numbers, so everything else about each offer stays exactly as recorded. Then the offers are re-ranked. */
// Did the shopper say their household owns the brand (intake eligible_for includes loyalty)?
const userLoyal = () => !!(S.search?._repriced?.eligible_for || S.it?.search?.eligible_for || []).includes('loyalty');
// The day a demo was recorded, so offers don't 'expire' when the demo is replayed later
const recordedOn = (s, offers) =>
  (
    s.run?.started ||
    offers
      .map((o) => o.verified?.checked_at || '')
      .sort()
      .pop() ||
    ''
  ).slice(0, 10) || null;
// Re-draw whichever search view is showing after the area check finishes (never swap one view for another)
function rerenderView() {
  if (/^#\/compare\//.test(location.hash)) renderCompare();
  else if (/^#\/(results|offer)\//.test(location.hash)) renderResults();
}
function areaFilterFor(s) {
  const n = S.demoNotice,
    ua = S.it?.search?.area;
  if (!s || s._live || !n || n.id !== s.id || !ua?.include?.length) return;
  const same = !!zipState(s.area?.zip) && zipState(s.area?.zip) === userPlace(S.it.search).state;
  n.areaApplies = same;
  if (!same || S.areaInside?.id === s.id || n.areaChecked === s.id) return;
  n.areaChecked = s.id; // once per recording: the check re-renders the results, so never loop
  ensureAreaGeo()
    .then((geo) => {
      const v = validateArea(ua, geo).area;
      if (!v?.include?.length || S.search?.id !== s.id) return;
      const inside = dealersInArea(S.dealers, v, geo);
      const offersInside = S.offers.some((o) => !isUser(o) && inside.has(o.dealer_id));
      if (!offersInside) {
        n.areaApplies = false;
        n.areaNote = `This example is from ${s.area?.label || 'another area'}; your ${areaText(S.it.search) || 'search'} area isn't applied.`;
        S.areaInside = null;
        rerenderView(); // (the compare page used to be replaced by the results here)
        return;
      }
      n.areaNote = null;
      S.areaInside = { id: s.id, set: inside };
      rerenderView(); // (the compare page used to be replaced by the results here)
    })
    .catch(() => {});
}
function reprice() {
  const s = S.search;
  if (!s || s._live) return;
  const n = S.demoNotice?.id === s.id ? S.demoNotice.assumptions : null;
  const key = n ? s.id + JSON.stringify(n) : null;
  if ((S.repriced || null) === key) return;
  const user = S.offers.filter(isUser),
    rec = S.offers.filter((o) => !isUser(o));
  for (const o of [...rec, ...user]) {
    o._rec ||= {
      true_cost: JSON.parse(JSON.stringify(o.true_cost)),
      catches: [...(o.catches || [])],
      rank: o.rank,
      rank_in_trim: o.rank_in_trim,
    };
    Object.assign(o, JSON.parse(JSON.stringify({ true_cost: o._rec.true_cost, catches: o._rec.catches })), {
      rank: o._rec.rank,
      rank_in_trim: o._rec.rank_in_trim,
    });
  }
  S.repriced = key;
  s._repriced = null;
  if (!n) return;
  const base = { ...(s.assumptions || {}) },
    mine = { ...base, ...n };
  // Registration follows the shopper's state: the recording's state figures never carry over. Without a state table
  // (registrationFor gives only the state), use the general estimate and say so.
  const recState = zipState(s.area?.zip);
  if (n.registration_state && n.registration_state !== recState) {
    mine.registration_first_year = n.registration_first_year ?? DEFAULT_ASSUMPTIONS.registration_first_year;
    mine.registration_renewal = n.registration_renewal ?? DEFAULT_ASSUMPTIONS.registration_renewal;
  }
  for (const o of [...rec, ...user]) {
    try {
      repriceOffer(o, base, mine);
    } catch {
      /* an offer the cost model can't price keeps its recorded numbers */
    }
  }
  rankOffers(rec, { eligible_for: n.eligible_for || [], today: recordedOn(s, rec) });
  s._repriced = n;
  for (const u of user) u._rankIf = rankIfAdded(rec, trueMo(u), trueMo);
}

export { setData, applyPendingFilters, loadSearch, userLoyal, recordedOn, areaFilterFor, reprice };
