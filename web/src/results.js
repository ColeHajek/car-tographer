import { $, $$, ALL_IN, L, S, baseMap, clamp, drawArea, esc, okCoord, spread, usd } from './util.js';
import {
  advertised,
  catchCell,
  dataInfo,
  dataNoteLine,
  dealerOf,
  filtered,
  financed,
  hidden,
  model,
  myLoan,
  otd,
  realRun,
  term,
  trimKey,
  trueMo,
  vName,
  verifiedBadge,
} from './offers.js';
import { isUser, openQuote } from './quote.js';
import { L_DEAL, demoBanner, limitsFor, renderSearch, repriceNote, saveIntake } from './intake.js';
import { go, view } from './shell.js';
import { userLoyal } from './data.js';
import { renderTray, toggleCompare } from './compare.js';
import { openDetail } from './detail.js';
import { bindMobileResults, resultsHTML } from './mobile.js';

/* ---------------- results ---------------- */
// How many offers the budget filters alone hide (everything else unchanged)
const LIMITS = { maxMonthly: null, maxPrice: null, maxDue: null, maxMiles: null, minYear: null };
const budgetHidden = (list) => {
  const F = S.filters;
  if (Object.keys(LIMITS).every((k) => F[k] == null)) return 0;
  return filtered({ ...F, ...LIMITS }).length - list.length;
};
// The cheapest offer your limits hide (for "the closest offer is $X/mo")
const closestHidden = () => {
  const shown = new Set(filtered().map((o) => o.id));
  const h = filtered({ ...S.filters, ...LIMITS })
    .filter((o) => !shown.has(o.id))
    .sort((a, b) => trueMo(a) - trueMo(b));
  return h[0] || null;
};
const budgetText = (F) =>
  [
    F.maxMonthly != null ? `≤ ${usd(F.maxMonthly)}/mo all-in` : '',
    F.maxPrice != null ? `≤ ${usd(F.maxPrice)} out the door` : '',
    F.maxDue != null ? `≤ ${usd(F.maxDue)} due at signing` : '',
    F.maxMiles != null ? `≤ ${F.maxMiles.toLocaleString()} mi` : '',
    F.minYear != null ? `${F.minYear} or newer` : '',
  ]
    .filter(Boolean)
    .join(', ');
// The shopper's trade-in (from the intake): never valued here; say so where the numbers are
function creditNote(s) {
  const fromIntake = S.demoNotice?.id === s.id || s._live,
    c = fromIntake ? S.it?.search?.credit_tier : null;
  if (!['building', 'no_history', 'below_680'].includes(c)) return '';
  return `<div class="notice warn" role="note">Advertised specials assume top-tier credit. ${c === 'below_680' ? 'With a score below 680' : c === 'building' ? 'While you build credit' : 'With no credit history'}, expect a higher rate, more due at signing or a co-signer.</div>`;
}
function tradeInNote(s) {
  const fromIntake = S.demoNotice?.id === s.id || s._live;
  const t = fromIntake ? S.it?.search?.trade_in : null;
  if (!t) return '';
  const car = typeof t === 'object' ? [t.year, t.make, t.model].filter(Boolean).join(' ') || t.text || 'your car' : 'your car';
  const maybe = typeof t === 'object' && (t.tentative || t.maybe) ? ' (maybe)' : '';
  return `<p class="hint tradein">Trade-in: ${esc(car)}${maybe}, not valued here. Get a separate offer for it (for example from CarMax or Carvana) before you negotiate, and keep it out of the car's price talk.</p>`;
}
function fitNotice(s) {
  const F = S.filters,
    list = filtered().filter((o) => !isUser(o));
  if (list.length || Object.keys(LIMITS).every((k) => F[k] == null)) return '';
  const hidden = filtered({ ...F, ...LIMITS })
    .filter((o) => !isUser(o))
    .sort((a, b) => trueMo(a) - trueMo(b));
  if (!hidden.length) return '';
  const demo = !s._live;
  return `<div class="notice warn fit" role="status"><b>None of the ${demo ? 'example ' : ''}offers fit your limits (${esc(budgetText(F))}).</b> The cheapest is ${usd(trueMo(hidden[0]))}/mo all-in${hidden[0].mode === 'lease' ? '' : ` (${usd(otd(hidden[0]))} out the door)`}. <button type="button" class="btn sm" data-show-budget>Show them anyway</button></div>`;
}
function noOffersReason(s) {
  const r = s.reason ?? s.run?.reason,
    run = s.run || {};
  const text = typeof r === 'string' ? r : r?.text || r?.message || null,
    code = typeof r === 'object' ? r?.code : null;
  const found = run.dealers_found ?? S.dealers.length,
    blocked = run.dealers_blocked ?? 0;
  if (text) return { why: text, code };
  if (run.stopped) return { why: `The search stopped early (${run.stopped}) before any offers were read.`, code: 'stopped' };
  if (!found) return { why: 'No dealers with a website Car-tographer can read were found in your area.', code: 'no_dealers' };
  if (blocked >= found)
    return {
      why: `All ${found} dealer site${found === 1 ? '' : 's'} blocked automated reading (for example with a CAPTCHA), so nothing could be read.`,
      code: 'all_blocked',
    };
  return {
    why: `${found - blocked} dealer site${found - blocked === 1 ? ' was' : 's were'} read, but none listed offers for these cars.`,
    code: 'no_matching',
  };
}
function renderResults(detailId) {
  const s = S.search;
  if (!s) return renderSearch();
  const list = filtered(),
    all = S.offers,
    F = S.filters,
    bh = budgetHidden(list),
    ah = F.inArea !== false && S.areaInside?.id === s.id ? filtered({ ...F, inArea: false }).length - list.length : 0;
  if (!all.length) {
    view.innerHTML = `<div class="eyebrow">03 · Results</div><h1>${esc(s.title || 'Your search')}</h1>${s.run?.stopped ? `<div class="notice" role="status"><b>This search stopped early:</b> ${esc(s.run.stopped)}.</div>` : ''}${(() => {
      const r = noOffersReason(s);
      return `<div class="empty zero"><p><b>No offers found.</b> ${esc(r.why)}</p><p class="hint">Next steps:</p><div class="row" style="justify-content:center"><a class="btn primary" href="#/search">${/match|model/.test(r.code || '') ? 'Try other models' : 'Widen the area or pick dealers on the map'}</a><button type="button" class="btn" id="zeroQuote">Add a quote you found</button>${r.code === 'all_blocked' || r.code === 'no_dealers' ? '<a class="btn" href="#/search" data-tip="On the search summary, Dealer sites → Edit: paste the dealer sites you want read">Paste dealer sites</a>' : ''}</div></div>`;
    })()}`;
    if ($('#zeroQuote')) $('#zeroQuote').onclick = () => openQuote('type');
    return;
  }
  const models = [...new Set(all.map(model))];
  const modesAll = [...new Set(all.map((o) => o.mode))],
    mixedModes = modesAll.length > 1 || s.mode === 'any';
  const trims = [...new Set(all.filter((o) => !F.models.size || F.models.has(model(o))).map(trimKey))].sort();
  const maxTrue = Math.max(...all.map(trueMo)),
    dues = all.map((o) => o.price.due_at_signing ?? 0),
    maxDueAll = Math.max(...dues, 0);
  const ranked = all.filter((o) => o.rank != null).length ? all.filter((o) => o.rank != null) : all.filter((o) => !isUser(o));
  const nUser = all.filter(isUser).length;
  const nGoneShown = list.filter((o) => o.rank == null && !isUser(o)).length; // shown with "Show gone / stale", never ranked
  // "Best" only among offers this shopper can get: loyalty-only offers count only if they said they qualify
  const canGet = (o) => !o.flags?.loyalty_required || userLoyal();
  const shownRanked = list.filter((o) => o.rank != null && !isUser(o)); // the cards follow your limits and filters
  const basePool = shownRanked.length ? shownRanked : ranked;
  const bestPool = basePool.filter(canGet).length ? basePool.filter(canGet) : basePool;
  const byRank = (a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9) || trueMo(a) - trueMo(b);
  const best = [...bestPool].sort(byRank)[0];
  const med = (() => {
    const v = basePool.map(trueMo).sort((a, b) => a - b);
    return v[Math.floor(v.length / 2)];
  })();
  const avgHidden = (() => {
    const v = ranked
      .filter((o) => !isUser(o))
      .map(hidden)
      .filter((x) => x != null);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  })();
  const bestPerTrim = Object.values(
    bestPool.reduce((m, o) => {
      const k = trimKey(o);
      if (!m[k] || byRank(o, m[k]) < 0) m[k] = o;
      return m;
    }, {}),
  ).sort(byRank);
  // self-check: the headline best is the top-ranked offer the shopper can get, and no trim card beats it
  if (
    best &&
    (bestPerTrim.some((o) => trueMo(o) < trueMo(best) - 0.01 && (o.rank ?? 1e9) < (best.rank ?? 1e9)) ||
      bestPool.some((o) => (o.rank ?? 1e9) < (best.rank ?? 1e9)))
  )
    console.warn('[car-tographer] best-offer self-check failed', best.id);
  S.sel = clamp(S.sel, 0, Math.max(0, list.length - 1));
  const isAny = s.mode === 'any' || modesAll.length > 1,
    isLease = s.mode === 'lease' && !isAny,
    isUsed = s.mode === 'used' && !isAny;
  const th = (k, label, cls = '', t = '') =>
    `<th class="${cls}" aria-sort="${S.sort.key === k ? (S.sort.dir > 0 ? 'ascending' : 'descending') : 'none'}"><button data-sort="${k}" ${t ? `data-tip="${esc(t)}"` : ''}>${label}${S.sort.key === k ? `<span class="arr">${S.sort.dir > 0 ? '▲' : '▼'}</span>` : ''}</button></th>`;

  view.innerHTML = `
  <div class="res-head">
    <div><div class="eyebrow">03 · Results${!S.api ? ` <span class="demo-note" data-tip="${esc(dataInfo(s).tip)}">Demo · ${esc(dataInfo(s).tag)}</span>` : ''}</div><h1>${esc(s.title)}</h1>
    <p class="lede" style="margin:0">${s.run.dealers_read ?? S.dealers.length} of ${s.run.dealers_found ?? S.dealers.length} dealers read${s.run.agents ? ` by ${s.run.agents} agents` : ''}${s.run.minutes ? ` in ${s.run.minutes} min` : ''}${s._live ? (s.run.dry_run ? ' · engine dry run, fictional data' : ' · your local search') : ''}. Ranked by <b>true monthly cost</b> <span class="info" role="button" tabindex="0" aria-expanded="false" aria-label="What is this?" data-tip="Everything you pay (money down, payments, tax, fees, registration, expected mileage charges), turned into one level monthly payment with the same present value (5% a year).">?</span>, not the advertised price.</p><p class="hint allin">${esc(ALL_IN)}</p>${s._live ? '' : dataNoteLine(s) + demoBanner(s) + repriceNote(s)}${fitNotice(s)}${tradeInNote(s)}${creditNote(s)}</div>
    ${s.run?.stopped ? `<div class="notice" role="status" style="flex:1 1 100%"><b>This search stopped early:</b> ${esc(s.run.stopped)}. Results include what was read before it stopped.</div>` : ''}
    ${
      S.justAdded
        ? (() => {
            const o = S.offers.find((x) => x.id === S.justAdded);
            S.justAdded = null;
            return o
              ? `<div class="notice" role="status" style="flex:1 1 100%"><b>Added by you:</b> ${esc(vName(o) + ' ' + (o.vehicle.trim || ''))} comes to ${usd(trueMo(o))}/mo all-in, about #${o._rankIf} of ${S.offers.filter((x) => x.rank != null).length + 1} offers.${o._warnings?.length ? ' Note: ' + esc(o._warnings.join(' ')) : ''}</div>`
              : '';
          })()
        : ''
    }
    <button class="btn sm" id="addQuote" data-tip="Found a deal yourself? Add its numbers and see how it ranks. Car-tographer never visits that site.">+ Add a quote you found</button>
    <div class="row" style="flex:0 0 auto" ${s._live ? 'hidden' : ''}><a class="btn sm" href="#/run/${esc(s.id)}">&#9654; Replay run</a><select class="input" id="pickSearch" aria-label="Switch demo search" style="width:auto">${S.searches.map((x) => `<option value="${esc(x.id)}" ${x.id === s.id ? 'selected' : ''}>${esc(x.title)} (${dataInfo(x).tag})</option>`).join('')}</select></div>
  </div>
  ${resultsHTML(list, best, s)}
  <div class="tiles d-only">
    <div class="tile"><div class="k">Best true monthly</div><div class="v">${usd(trueMo(best))}</div><div class="s">${esc(trimKey(best))} · ${esc(dealerOf(best).name)}</div></div>
    <div class="tile"><div class="k">Median true monthly</div><div class="v">${usd(med)}</div><div class="s">across ${basePool.length} ${basePool === shownRanked ? 'ranked offers shown' : 'ranked offers'}${nUser ? ' (your quotes not included)' : ''}${nGoneShown ? ` · ${nGoneShown} gone or stale listed at the end, not counted` : ''}</div></div>
    <div class="tile"><div class="k">Above the advertised payment <span class="info" role="button" tabindex="0" aria-expanded="false" aria-label="What is this?" data-tip="On average, how much more per month you really pay than the advertised payment">?</span></div><div class="v">${avgHidden != null ? '+' + usd(avgHidden) : '–'}</div><div class="s">average gap, ad vs true</div></div>
    ${(() => {
      // If (nearly) every offer has a catch, "offers with a catch" says nothing; show the most common catch instead.
      const withCatch = ranked.filter((o) => o.catches?.length).length;
      if (withCatch < ranked.length * 0.9)
        return `<div class="tile"><div class="k">Offers with a catch</div><div class="v">${withCatch}</div><div class="s">${ranked.filter((o) => o.flags?.single_vin).length} are one-car-only</div></div>`;
      const counts = new Map();
      ranked.forEach((o) => new Set(o.catches || []).forEach((c) => counts.set(c, (counts.get(c) || 0) + 1)));
      const [top, n] = [...counts].sort((a, b) => b[1] - a[1])[0] || ['', 0];
      return `<div class="tile"><div class="k">Most common catch</div><div class="v">${n}<small class="faint" style="font-size:13px"> of ${ranked.length}</small></div><div class="s" data-tip="${esc(top)}">${esc(top.length > 60 ? top.slice(0, 58) + '…' : top)}</div></div>`;
    })()}
  </div>
  <h3 class="d-only">Best deal per trim</h3>
  <div class="trims d-only" role="list">${bestPerTrim.map((o) => `<button class="trim-card" role="listitem" data-open="${o.id}"><div class="n">${esc(trimKey(o))}</div><div class="p">${usd(trueMo(o))}<span class="faint" style="font-size:12px">/mo true</span></div><div class="d">${advertised(o) != null ? `ad ${usd(advertised(o))}/mo · ` : ''}${esc(dealerOf(o).name)}</div></button>`).join('')}</div>
  <div class="res-grid">
    <div class="m-shade" id="mFiltShade" hidden></div><aside class="panel filters" id="filtersPanel" aria-label="Filters">
      <a class="skip-in" href="#tbl" id="skipOffers">Skip to offers</a><div class="m-grab-row m-only"><button type="button" class="m-btn m-done" id="mFiltClose">Done</button></div><div class="panel-h"><h3>Filters</h3><button class="btn ghost sm" id="clearF" data-tip="Clears these filters. Your own limits stay.">Reset</button>${Object.keys(LIMITS).some((k) => F[k] != null) || (F.inArea !== false && S.areaInside?.id === s.id) ? '<button class="btn ghost sm" id="clearLimits">Clear my limits</button>' : ''}</div>
      <div class="panel-b">
        <div class="field"><label for="fq">Search <kbd>/</kbd></label><input class="input" id="fq" placeholder="trim, dealer, city…" value="${esc(F.q)}" /></div>
        <div class="field"><span class="lbl">Model</span>${models.map((m) => `<label class="check"><input type="checkbox" data-model="${esc(m)}" ${F.models.has(m) ? 'checked' : ''}/>${esc(m)} <span class="faint">${all.filter((o) => model(o) === m).length}</span></label>`).join('')}</div>
        <div class="field"><label for="fTrim">Trim</label><select class="input" id="fTrim"><option value="">All trims</option>${trims.map((t) => `<option ${F.trim === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></div>
        <div class="field"><label for="fDue">Max due at signing: <b class="mono" id="dueOut">${F.maxDue == null ? 'any' : usd(F.maxDue)}</b></label><input type="range" id="fDue" min="0" max="${Math.ceil(maxDueAll / 500) * 500 || 5000}" step="500" value="${F.maxDue ?? Math.ceil(maxDueAll / 500) * 500}" /></div>
        <div class="field"><span class="lbl">Hide catches</span>
          <label class="check" data-tip="Deals that require you to already own or lease the brand"><input type="checkbox" id="fLoy" ${F.hideLoyalty ? 'checked' : ''}/>Hide loyalty-only</label>
          <label class="check" data-tip="Deals where only one specific car is available at that price"><input type="checkbox" id="fSingle" ${F.hideSingle ? 'checked' : ''}/>Hide one-car-only</label>
          ${all.some((o) => o.rank == null && !isUser(o)) ? `<label class="check" data-tip="Offers that disappeared from the dealer site or could not be re-checked. They are not ranked."><input type="checkbox" id="fGone" ${F.showGone ? 'checked' : ''}/>Show gone / stale (${all.filter((o) => o.rank == null && !isUser(o)).length})</label>` : ''}
          ${mixedModes ? `<div class="field"><span class="lbl">Deal type</span>${modesAll.map((m) => `<label class="check"><input type="checkbox" data-fmode="${esc(m)}" ${F.modes?.has(m) ? 'checked' : ''}/>${esc(L_DEAL[m] || m)} <span class="faint">${all.filter((o) => o.mode === m).length}</span></label>`).join('')}</div>` : ''}
          ${s.mode !== 'used' ? `<label class="check"><input type="checkbox" id="fHyb" ${F.hybrid ? 'checked' : ''}/>Hybrids only</label>` : ''}
        </div>
        ${isUsed ? `<div class="field"><label for="fMi">Max odometer: <b class="mono" id="miOut">${F.maxMiles == null ? 'any' : F.maxMiles.toLocaleString() + ' mi'}</b></label><input type="range" id="fMi" min="0" max="120000" step="5000" value="${F.maxMiles ?? 120000}"/></div>` : ''}
        ${F.maxMonthly != null || F.maxPrice != null || F.minYear != null ? `<div class="field"><span class="lbl">Your limits</span><div class="badges" style="flex-wrap:wrap">${F.minYear != null ? `<span class="chip">${F.minYear} or newer<button id="clrMinYr" aria-label="Clear the model-year limit">&times;</button></span>` : ''}${F.maxMonthly != null ? `<span class="chip">≤ ${usd(F.maxMonthly)}/mo all-in<button id="clrMaxMo" aria-label="Clear the monthly budget">&times;</button></span>` : ''}${F.maxPrice != null ? `<span class="chip">≤ ${usd(F.maxPrice)} out the door<button id="clrMaxPr" aria-label="Clear the out-the-door budget">&times;</button></span>` : ''}</div>${bh ? `<p class="hint" style="margin:6px 0 0">Hides ${bh} offer${bh === 1 ? '' : 's'} outside your limits. <button type="button" class="btn ghost sm" data-show-budget>Show them anyway</button></p>` : ''}</div>` : ''}
        ${F.dealer ? `<div class="field"><span class="lbl">Dealer</span><span class="chip">${esc(S.dealerById[F.dealer]?.name)}<button id="clrDealer" aria-label="Clear dealer filter">&times;</button></span></div>` : ''}
      </div>
    </aside>
    <section class="panel d-only" aria-label="Ranked offers">
      <div class="res-tools"><a class="btn sm" href="#resMap" id="skipMap">Skip to map</a><a class="btn sm primary cmp-top" id="cmpTop" href="#/compare/${esc(s.id)}" ${S.compare.length ? '' : 'hidden'}>Compare (${S.compare.length})</a></div>
      <div class="panel-h"><h3>${list.length} offer${list.length === 1 ? '' : 's'}${bh ? ` <span class="faint" style="text-transform:none;letter-spacing:0;font-weight:400">(over your limits: ${bh} hidden · <button type="button" class="linkish" data-show-budget>show</button>)${ah ? ` <span class="faint" style="text-transform:none;letter-spacing:0;font-weight:400">(${ah} outside your area hidden · <button type="button" class="linkish" data-show-area>show</button>)</span>` : ''}</span>` : ''}${!F.showGone && all.some((o) => o.rank == null && !isUser(o)) ? ` <span class="faint" style="text-transform:none;letter-spacing:0;font-weight:400" data-tip="Offers that were gone or could not be confirmed are hidden; tick 'Show gone / stale' to see them">(${all.filter((o) => o.rank == null && !isUser(o)).length} gone or stale hidden)</span>` : ''} <span class="faint" style="text-transform:none;letter-spacing:0;font-weight:400">· <kbd>J</kbd><kbd>K</kbd> move · <kbd>Enter</kbd> open · <kbd>X</kbd> compare</span></h3>
        <div class="legend hide-sm"><span><svg width="26" height="10" aria-hidden="true"><rect y="2" width="26" height="6" rx="3" fill="var(--bar-muted)"/></svg> true cost</span><span><svg width="8" height="12" aria-hidden="true"><rect x="3" width="2" height="12" fill="var(--text)"/></svg> advertised</span></div></div>
      <div class="tbl-wrap">
      ${
        list.length
          ? `<table class="offers" id="tbl">
        <thead><tr><th style="width:28px"><span class="sr">Compare</span></th>${th('rank', '#', '', 'Car-tographer rank: cheapest true monthly cost first; offers with strings attached (such as loyalty-only) rank after the rest')}${th('vehicle', 'Vehicle')}${th('dealer', 'Dealer', 'hide-xs')}${isAny ? th('adv', 'Ad price', 'r', 'Leases: the monthly payment in the ad. Purchases: the out-the-door price (sale price plus tax and fees).') : isLease ? th('adv', 'Ad $/mo', 'r', 'The monthly payment the ad shows') : th('adv', 'Out the door', 'r', 'Sale price plus sales tax and fees: what you pay to drive it home. Sale price below it.')}${th('true', isLease ? 'True $/mo' : 'All-in $/mo', 'r', isLease ? 'What you really pay per month, all-in' : 'Everything you pay (price, interest, tax, fees, registration), spread as one monthly figure, to compare cash and financed offers fairly')}${isAny ? th('due', 'Due / financed', 'r hide-sm', 'Leases: cash due at signing. Purchases: the loan in the ad (monthly, APR, term)') : isLease ? th('due', 'Due at signing', 'r hide-sm') : th('due', 'Financed', 'r hide-sm', 'The loan payment in the ad: monthly, APR and term')}${isUsed ? th('miles', 'Odometer', 'r hide-sm hide-md') : th('term', 'Term', 'r hide-sm hide-md')}${th('catches', 'Catches')}<th class="hide-sm hide-md" style="padding:9px 8px">Status</th></tr></thead>
        <tbody>${list
          .slice(0, Math.max(S.rowsShown || 25, S.sel + 1))
          .map(
            (o, i) => `<tr data-id="${o.id}" data-mode="${esc(o.mode)}" class="${i === S.sel ? 'sel' : ''}" aria-selected="${i === S.sel}">
          <td><input type="checkbox" class="cmp-box" data-cmp="${o.id}" ${S.compare.includes(o.id) ? 'checked' : ''} aria-label="Compare ${esc(vName(o) + ' ' + o.vehicle.trim)} from ${esc(dealerOf(o).name)}" /></td>
          <td class="rank">${o === best ? '<span class="badge good" data-tip="Top-ranked deal in this search">#1</span>' : isUser(o) ? `<span class="badge note" data-tip="Where your quote lands among the offers found, by true monthly cost">≈#${o._rankIf ?? '?'} <small>your quote</small></span>` : o.rank == null ? '<span class="badge crit" data-tip="Not ranked: the offer is gone or could not be re-checked">–</span>' : '#' + o.rank}</td>
          <td class="veh"><a class="row-link" href="#/offer/${esc(S.search.id)}/${esc(o.id)}" aria-label="Open ${esc(vName(o) + ' ' + (o.vehicle.trim || ''))} from ${esc(dealerOf(o).name)}, ${usd(trueMo(o))} a month all-in"><b>${esc(o.vehicle.model)} ${esc(o.vehicle.trim)}</b></a>${o.vehicle.hybrid ? ' <span class="badge">hybrid</span>' : ''}${mixedModes ? ` <span class="badge mode">${esc(L_DEAL[o.mode] || o.mode)}</span>` : ''}<div class="sub">${(isAny ? o.mode === 'used' : isUsed) ? `<b>${o.vehicle.year ?? ''}</b> · <b>${o.vehicle.mileage != null ? o.vehicle.mileage.toLocaleString() + ' mi' : 'miles ?'}</b>` : `${o.vehicle.year ?? ''} ${esc(o.vehicle.make)}`}${o.rank_in_trim === 1 ? ' · <span class="best-trim">best for trim</span>' : ''}</div></td>
          <td class="hide-xs">${esc(dealerOf(o).name)}<div class="sub">${esc(dealerOf(o).city)}</div></td>
          <td class="r num mono">${(isAny ? o.mode === 'lease' : isLease) ? (advertised(o) != null ? usd(advertised(o)) : '–') : `<b>${otd(o) != null ? usd(otd(o)) : '–'}</b>${o.price.sale_price ? `<div class="sub">sale ${usd(o.price.sale_price)}</div>` : ''}`}</td>
          <td class="r"><div class="cost">${sparkCost(o, maxTrue)}<span class="val">${usd(trueMo(o))}</span></div></td>
          <td class="r num mono hide-sm">${(isAny ? o.mode === 'lease' : isLease) ? `${usd(o.price.due_at_signing)}${isAny ? '<div class="sub">due at signing</div>' : ''}` : `${esc(financed(o))}${o.price.due_at_signing ? `<div class="sub">${usd(o.price.due_at_signing)} down</div>` : ''}${o.true_cost?.alternative?.monthly != null && !(myLoan(o) && /dealer/i.test(o.true_cost.alternative.label || '')) ? `<div class="sub mine">${esc(o.true_cost.alternative.label || 'alternative')}: ${usd(o.true_cost.alternative.monthly)}/mo${o.true_cost.alternative.apr != null ? ` at ${o.true_cost.alternative.apr}%` : ''}</div>` : myLoan(o) ? `<div class="sub mine">yours: ${usd(myLoan(o).pay)}/mo at ${myLoan(o).apr}%</div>` : ''}`}</td>
          <td class="r num mono hide-sm hide-md">${isUsed ? (o.vehicle.mileage != null ? o.vehicle.mileage.toLocaleString() : '–') : term(o) ? term(o) + ' mo' : '–'}</td>
          <td><div class="badges">${isUser(o) ? '<span class="badge note" data-tip="You added this quote">yours</span>' : ''}${catchCell(o)}</div></td>
          <td class="hide-sm hide-md">${verifiedBadge(o)}</td></tr>`,
          )
          .join(
            '',
          )}</tbody></table>${list.length > Math.max(S.rowsShown || 25, S.sel + 1) ? `<div class="more-rows"><button type="button" class="btn" id="moreRows">Show ${Math.min(25, list.length - Math.max(S.rowsShown || 25, S.sel + 1))} more (${list.length - Math.max(S.rowsShown || 25, S.sel + 1)} not shown)</button></div>` : ''}`
          : `<div class="empty">No offers match these filters.${
              bh
                ? ` Your limits (${esc(budgetText(F))}) hide ${bh} offer${bh === 1 ? '' : 's'}.${(() => {
                    const c = closestHidden();
                    return c
                      ? ` The closest is ${usd(trueMo(c))}/mo all-in${c.mode === 'used' && c.vehicle.mileage != null ? ` (${c.vehicle.mileage.toLocaleString()} mi)` : ''}.`
                      : '';
                  })()} <button class="btn sm primary" data-show-budget>Show them anyway</button>`
                : ''
            } <button class="btn sm" id="clearF2">Reset filters</button></div>`
      }
      </div>
    </section>
    <section class="panel map-panel map" aria-label="Dealer map" id="resMap" tabindex="-1">
      <div class="panel-h"><h3>Dealer map</h3><span class="hint">Click a dealer to filter</span></div>
      <div id="mapSlot"></div>
      <div class="panel-b legend" style="padding-top:8px"><span><i class="sw sq" style="background:var(--surface-3);outline:1px solid var(--line-strong)"></i>Lowest true $/mo at that dealer</span><span><i class="sw sq" style="background:var(--crit-mark)"></i>&times; Blocked</span><span class="faint">Crowded areas group as +N: click to zoom in</span>${realRun() ? '<span class="faint osm-note">Dealer data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors (ODbL)</span>' : ''}</div>
    </section>
  </div>
  <div id="drawerHost"></div>`;
  bindResults(list);
  S.rerender = renderResults;
  bindMobileResults();
  renderTray();
  if (detailId) openDetail(detailId);
}

function sparkCost(o, max) {
  const w = 90,
    t = trueMo(o),
    a = advertised(o),
    tw = Math.max(4, (t / max) * w);
  const tipText = a != null ? `Ad ${usd(a)}/mo; true ${usd(t)}/mo (+${usd(t - a)} above the ad)` : `True ${usd(t)}/mo`;
  return `<svg class="spark" viewBox="0 0 ${w} 14" aria-hidden="true" data-tip="${esc(tipText)}"><rect x="0" y="4" width="${w}" height="6" rx="3" fill="var(--surface-3)"/><rect class="fill" x="0" y="4" width="${tw}" height="6" rx="3"/>${a != null ? `<rect x="${clamp((a / max) * w, 1, w - 2) - 1}" y="1" width="2" height="12" fill="var(--text)"/>` : ''}</svg>`;
}

/* Results map: one persistent Leaflet map, re-attached on every re-render so pan/zoom survive filtering. */
const RM = { el: null, map: null, searchId: null, markers: new Map(), pick: null };
function mountResultsMap() {
  const slot = $('#mapSlot');
  if (!slot) return;
  if (!RM.el) {
    RM.el = document.createElement('div');
    RM.el.className = 'leaf res-leaf';
    RM.el.setAttribute('aria-label', 'Street map of dealers');
  }
  slot.replaceWith(RM.el);
  if (!RM.map) {
    RM.map = baseMap(RM.el);
    RM.map.on('zoomend', spreadPins);
  }
  RM.map.invalidateSize();
  const dealers = S.dealers.filter(okCoord);
  if (RM.searchId !== S.search.id) {
    RM.searchId = S.search.id;
    RM.areaLayer?.remove();
    RM.areaLayer = S.search.area?.include ? drawArea(RM.map, S.search.area) : null;
    RM.markers.forEach((m) => RM.map.removeLayer(m));
    RM.markers.clear();
    RM.map.fitBounds(L.latLngBounds(dealers.map((d) => [d.lat, d.lng])).pad(0.1));
    dealers.forEach((d) => {
      const m = L.marker([d.lat, d.lng], {
        riseOnHover: true,
        keyboard: true,
        icon: L.divIcon({ className: 'pin-ic', html: '<span class="pin"></span>', iconSize: null }),
      }).addTo(RM.map);
      m.d = d;
      m.home = L.latLng(d.lat, d.lng);
      wirePin(m);
      RM.markers.set(d.id, m);
    });
  }
  updatePins();
  spreadPins();
}
function wirePin(m) {
  const el = m.getElement();
  if (!el || el.dataset.wired) return;
  el.dataset.wired = '1';
  // A pin that stands for several nearby dealers ("+N") zooms in; a single-dealer pin filters the table.
  const act = () => (m._more ? RM.map.setView(m.home, Math.min(RM.map.getZoom() + 2, 15)) : RM.pick?.(m.d.id));
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      act();
    }
  });
  el.addEventListener('click', (e) => {
    e.stopPropagation();
    act();
  });
  L.DomEvent.disableClickPropagation(el);
}
function updatePins() {
  const list = filtered(),
    bestF = {},
    bestAll = {};
  list.forEach((o) => {
    if (bestF[o.dealer_id] == null || trueMo(o) < bestF[o.dealer_id]) bestF[o.dealer_id] = trueMo(o);
  });
  S.offers.forEach((o) => {
    if (o.rank != null && (bestAll[o.dealer_id] == null || trueMo(o) < bestAll[o.dealer_id])) bestAll[o.dealer_id] = trueMo(o);
  });
  RM.markers.forEach((m, id) => {
    const d = m.d,
      blocked = d.access === 'blocked' || d.status === 'blocked',
      b = bestF[id] ?? bestAll[id];
    const sel = S.filters.dealer === id,
      dim = !blocked && bestF[id] == null;
    const label = blocked ? '&times; blocked' : b != null ? usd(b) : '–';
    const tipText = `${d.name} · ${d.city}${blocked ? ' · blocked automated reading' : `${b != null ? ` · lowest true cost ${usd(b)}/mo` : ''} · click to ${sel ? 'clear the filter' : 'show only this dealer'}`}`;
    const el = m.getElement();
    if (!el) return;
    const pin = el.querySelector('.pin');
    m._label = label;
    m._tip = tipText;
    m._price = blocked ? Infinity : (b ?? 1e9);
    pin.innerHTML = label;
    pin.className = `pin${blocked ? ' blk' : ''}${sel ? ' sel' : ''}${dim ? ' dim' : ''}`;
    el.dataset.tip = tipText;
    el.setAttribute('aria-label', tipText);
    el.setAttribute('role', 'button');
    el.removeAttribute('title');
    m.setZIndexOffset(sel ? 1000 : dim ? -500 : 0);
  });
}
function spreadPins() {
  if (!RM.map) return;
  // Cheapest (and the selected dealer) get placed first. Pins are nudged at most ~40px from the real spot;
  // ones that still don't fit are folded into the nearest shown pin as "+N" (zoom in to see them).
  const sel = S.filters.dealer;
  const ms = [...RM.markers.values()].sort((a, b) => (b.d.id === sel) - (a.d.id === sel) || (a._price ?? 1e9) - (b._price ?? 1e9));
  const res = spread(
    RM.map,
    ms.map((m) => ({ latlng: m.home, set: (ll) => m.setLatLng(ll) })),
    [50, 22],
    40,
  );
  const shown = [];
  ms.forEach((m, i) => {
    m._more = 0;
    m._hiddenIn = null;
    if (res[i].ok) shown.push({ m, p: res[i].p });
  });
  ms.forEach((m, i) => {
    if (res[i].ok) return;
    let best = null,
      bd = Infinity;
    for (const s of shown) {
      if (s.m.d.id === sel) continue;
      const d = Math.hypot(s.p.x - res[i].p.x, s.p.y - res[i].p.y);
      if (d < bd) {
        bd = d;
        best = s.m;
      }
    } // the selected dealer's pin stays "click to clear"
    if (best) {
      best._more++;
      m._hiddenIn = best;
    }
  });
  ms.forEach((m) => {
    const el = m.getElement();
    if (!el) return;
    el.style.display = m._hiddenIn ? 'none' : '';
    const pin = el.querySelector('.pin');
    if (!pin || m._hiddenIn) return;
    pin.innerHTML = (m._label ?? '') + (m._more ? `<span class="more">+${m._more}</span>` : '');
    const tip = m._more
      ? `${m._tip?.split(' · click')[0] ?? ''} · and ${m._more} more dealer${m._more > 1 ? 's' : ''} nearby · click to zoom in`
      : m._tip;
    if (tip) {
      el.dataset.tip = tip;
      el.setAttribute('aria-label', tip);
    }
  });
}
function hoverPin(id, on) {
  const m = RM.markers.get(id);
  const el = (m?._hiddenIn || m)?.getElement()?.querySelector('.pin');
  if (el) el.classList.toggle('hov', on);
}

function bindResults(list) {
  const rer = () => {
    renderResults();
  };
  const F = S.filters;
  if ($('#pickSearch'))
    $('#pickSearch').onchange = (e) => {
      const id = e.target.value,
        rec = S.searches.find((x) => x.id === id);
      if (S.demoNotice) {
        S.demoNotice = { ...S.demoNotice, id, kind: 'example' };
        limitsFor(rec);
        saveIntake();
      } // still not their search
      go('#/results/' + id);
    };
  if ($('#addQuote')) $('#addQuote').onclick = () => openQuote('type');
  const fq = $('#fq');
  fq.oninput = () => {
    F.q = fq.value;
    S.sel = 0;
    const pos = fq.selectionStart;
    renderResults();
    const n = $('#fq');
    n.focus();
    n.setSelectionRange(pos, pos);
  };
  $$('[data-model]').forEach(
    (c) =>
      (c.onchange = () => {
        c.checked ? F.models.add(c.dataset.model) : F.models.delete(c.dataset.model);
        F.trim = '';
        S.sel = 0;
        rer();
        $(`[data-model="${CSS.escape(c.dataset.model)}"]`)?.focus();
      }),
  );
  $('#fTrim').onchange = (e) => {
    F.trim = e.target.value;
    S.sel = 0;
    rer();
    $('#fTrim').focus();
  };
  const due = $('#fDue');
  due.oninput = () => {
    $('#dueOut').textContent = +due.value >= +due.max ? 'any' : usd(+due.value);
  };
  due.onchange = () => {
    F.maxDue = +due.value >= +due.max ? null : +due.value;
    S.sel = 0;
    rer();
    $('#fDue').focus();
  };
  const chk = (id, key) => {
    const el = $(id);
    if (el)
      el.onchange = () => {
        F[key] = el.checked;
        S.sel = 0;
        rer();
        $(id).focus();
      };
  };
  chk('#fLoy', 'hideLoyalty');
  chk('#fGone', 'showGone');
  chk('#fSingle', 'hideSingle');
  chk('#fHyb', 'hybrid');
  const mi = $('#fMi');
  if (mi) {
    mi.oninput = () => ($('#miOut').textContent = +mi.value >= 120000 ? 'any' : (+mi.value).toLocaleString() + ' mi');
    mi.onchange = () => {
      F.maxMiles = +mi.value >= 120000 ? null : +mi.value;
      rer();
      $('#fMi').focus();
    };
  }
  // Reset clears the ad-hoc filters only; your own limits (budget, miles, year, area) stay until you clear them
  const reset = () => {
    Object.assign(F, {
      q: '',
      models: new Set(),
      trim: '',
      hideLoyalty: false,
      hideSingle: false,
      dealer: '',
      hybrid: false,
      showGone: false,
      modes: new Set(),
      inArea: false,
    });
    S.sel = 0;
    rer();
  };
  if ($('#clearLimits'))
    $('#clearLimits').onclick = () => {
      Object.assign(F, LIMITS, { inArea: false });
      rer();
    };
  $$('[data-show-area]').forEach(
    (b) =>
      (b.onclick = () => {
        F.inArea = false;
        rer();
      }),
  );
  $('#clearF').onclick = reset;
  if ($('#moreRows'))
    $('#moreRows').onclick = () => {
      const first = Math.max(S.rowsShown || 25, S.sel + 1);
      S.rowsShown = first + 25;
      rer();
      $$('#tbl tbody tr')[first]?.querySelector('.row-link')?.focus();
    };
  if ($('#skipOffers'))
    $('#skipOffers').onclick = (e) => {
      e.preventDefault();
      $('#tbl .row-link')?.focus();
    };
  if ($('#skipMap'))
    $('#skipMap').onclick = (e) => {
      e.preventDefault();
      const m = $('#resMap');
      m?.scrollIntoView({ block: 'start' });
      m?.focus({ preventScroll: true });
    };
  if ($('#clearF2')) $('#clearF2').onclick = reset;
  if ($('#clrDealer'))
    $('#clrDealer').onclick = () => {
      F.dealer = '';
      rer();
    };
  if ($('#clrMaxMo'))
    $('#clrMaxMo').onclick = () => {
      F.maxMonthly = null;
      rer();
    };
  $$('[data-fmode]').forEach(
    (c) =>
      (c.onchange = () => {
        F.modes = new Set($$('[data-fmode]:checked').map((x) => x.dataset.fmode));
        rer();
      }),
  );
  $$('[data-show-budget]').forEach(
    (b) =>
      (b.onclick = () => {
        Object.assign(F, LIMITS);
        rer();
        $('#tbl .row-link')?.focus();
      }),
  );
  if ($('#clrMaxPr'))
    $('#clrMaxPr').onclick = () => {
      F.maxPrice = null;
      rer();
    };
  if ($('#clrMinYr'))
    $('#clrMinYr').onclick = () => {
      F.minYear = null;
      rer();
    };
  $$('[data-sort]').forEach(
    (b) =>
      (b.onclick = () => {
        const k = b.dataset.sort;
        S.sort = { key: k, dir: S.sort.key === k ? -S.sort.dir : 1 };
        rer();
        $(`[data-sort="${k}"]`)?.focus();
      }),
  );
  $$('[data-open]').forEach((b) => (b.onclick = () => go(`#/offer/${S.search.id}/${b.dataset.open}`)));
  const tbl = $('#tbl');
  if (tbl)
    tbl.onclick = (e) => {
      const c = e.target.closest('[data-cmp]');
      if (c) {
        toggleCompare(c.dataset.cmp);
        return;
      }
      const tr = e.target.closest('tr[data-id]');
      if (!tr) return;
      S.sel = list.findIndex((o) => o.id === tr.dataset.id);
      if (e.target.closest('a.row-link')) return; // the link navigates by itself (also how keyboard users open a row)
      go(`#/offer/${S.search.id}/${tr.dataset.id}`);
    };
  RM.pick = (id) => {
    F.dealer = F.dealer === id ? '' : id;
    S.sel = 0;
    rer();
    RM.markers.get(id)?.getElement()?.focus();
  };
  mountResultsMap();
  if (tbl) {
    tbl.addEventListener('mouseover', (e) => {
      const tr = e.target.closest('tr[data-id]');
      if (!tr) return;
      const o = S.offers.find((x) => x.id === tr.dataset.id);
      $$('.pin.hov').forEach((x) => x.classList.remove('hov'));
      if (o) hoverPin(o.dealer_id, true);
    });
    tbl.addEventListener('mouseleave', () => RM.markers.forEach((_, id) => hoverPin(id, false)));
  }
  S.list = list;
}

function moveSel(d) {
  let rows = $$('#tbl tbody tr');
  if (!rows.length) return;
  if (d > 0 && S.sel + d >= rows.length && S.list?.length > rows.length) {
    S.rowsShown = rows.length + 25;
    renderResults();
    rows = $$('#tbl tbody tr');
  }
  rows[S.sel]?.classList.remove('sel');
  rows[S.sel]?.setAttribute('aria-selected', 'false');
  S.sel = clamp(S.sel + d, 0, rows.length - 1);
  rows[S.sel].classList.add('sel');
  rows[S.sel].setAttribute('aria-selected', 'true');
  rows[S.sel].scrollIntoView({ block: 'nearest' });
}

export {
  LIMITS,
  budgetHidden,
  closestHidden,
  budgetText,
  creditNote,
  tradeInNote,
  fitNotice,
  noOffersReason,
  renderResults,
  sparkCost,
  RM,
  mountResultsMap,
  wirePin,
  updatePins,
  spreadPins,
  hoverPin,
  bindResults,
  moveSel,
};
