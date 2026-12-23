import { $, $$, BD_KEYS, KEY, S, esc, usd, usdDiff } from './util.js';
import { advertised, dealerOf, hidden, term, trimKey, trueMo, usd2, verifiedBadge } from './offers.js';
import { renderSearch } from './intake.js';
import { view } from './shell.js';
import { compareHTML, syncSaved } from './mobile.js';

/* ---------------- compare ---------------- */
function saveCompare() {
  try {
    sessionStorage.setItem(KEY.compare, JSON.stringify(S.compare));
  } catch {}
  updateCompareCount();
}
function updateCompareCount() {
  const c = $('#cmpCount');
  c.hidden = !S.compare.length;
  c.textContent = S.compare.length;
  const t = $('#cmpTop');
  if (t) {
    t.hidden = !S.compare.length;
    t.textContent = `Compare (${S.compare.length})`;
  }
  syncSaved();
}
function toggleCompare(id) {
  const i = S.compare.indexOf(id);
  if (i >= 0) S.compare.splice(i, 1);
  else {
    let dropped = null;
    if (S.compare.length >= 4) dropped = S.compare.shift();
    S.compare.push(id);
    // compare holds 4: say which one made room (it used to be unticked silently)
    const o = dropped && S.offers.find((x) => x.id === dropped);
    if (dropped) toast(`Compare holds 4 offers, so ${o ? `${trimKey(o)} from ${dealerOf(o).name}` : 'the oldest pick'} was taken out.`);
  }
  saveCompare();
  $$(`[data-cmp="${id}"]`).forEach((c) => (c.checked = S.compare.includes(id)));
  $$('[data-cmp]').forEach((c) => (c.checked = S.compare.includes(c.dataset.cmp)));
  const b = $('#dCmp');
  if (b) {
    b.setAttribute('aria-pressed', S.compare.includes(id));
    b.textContent = S.compare.includes(id) ? '✓ In compare' : '+ Compare';
  }
  renderTray();
}
// A short status message (visible and read out), for things that happen as a side effect of a tap
function toast(msg) {
  let t = $('#toast');
  if (!t) {
    t = document.createElement('div');
    t.id = 'toast';
    t.className = 'toast';
    t.setAttribute('role', 'status');
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 5000);
}
function renderTray() {
  let t = $('#tray');
  if (!S.compare.length || !location.hash.match(/results|offer/)) {
    t?.remove();
    return;
  }
  if (!t) {
    t = document.createElement('div');
    t.id = 'tray';
    t.className = 'tray';
    t.setAttribute('role', 'status');
    t.setAttribute('aria-live', 'polite');
    document.body.appendChild(t);
  }
  document.body.classList.toggle('has-tray', S.compare.length > 0);
  t.innerHTML = `<span><b>${S.compare.length}</b> of 4 picked to compare</span>${S.compare.length < 2 ? '<span class="hint">pick at least 2</span>' : ''}<button class="btn ghost sm" id="trayClr">Clear</button><a class="btn primary sm" href="#/compare/${S.search.id}">Compare &rarr; <kbd>C</kbd></a>`;
  $('#trayClr').onclick = () => {
    S.compare = [];
    saveCompare();
    $$('[data-cmp]').forEach((c) => (c.checked = false));
    renderTray();
  };
}
function renderCompare() {
  $('#tray')?.remove();
  const s = S.search;
  if (!s) return renderSearch();
  const offers = S.compare
    .map((id) => S.offers.find((o) => o.id === id))
    .filter(Boolean)
    .sort((a, b) => trueMo(a) - trueMo(b));
  if (offers.length < 2) {
    const suggest = Object.values(
      S.offers
        .filter((o) => o.rank != null)
        .reduce((m, o) => {
          const k = trimKey(o);
          if (!m[k] || trueMo(o) < trueMo(m[k])) m[k] = o;
          return m;
        }, {}),
    )
      .sort((a, b) => trueMo(a) - trueMo(b))
      .slice(0, 3);
    view.innerHTML = `<div class="eyebrow">05 · Compare</div><h1>Compare offers side by side</h1><p class="lede"><span class="d-only">Pick 2 to 4 offers with the checkbox in the results table (or press <kbd>X</kbd> on a row).</span><span class="m-only">Tap Save on 2 to 4 offers in Results; they collect here under Saved.</span> Handy for "is the higher trim worth +$20 a month?"</p>
      <div class="row" style="justify-content:flex-start;gap:8px"><a class="btn" href="#/results/${s.id}">&larr; Back to results</a>${suggest.length > 1 ? `<button class="btn primary" id="sugg">Compare the cheapest ${suggest.length} trims</button>` : ''}</div>`;
    if ($('#sugg'))
      $('#sugg').onclick = () => {
        S.compare = suggest.map((o) => o.id);
        saveCompare();
        renderCompare();
      };
    return;
  }
  const minT = Math.min(...offers.map(trueMo)),
    maxTotal = Math.max(...offers.map((o) => BD_KEYS.reduce((a, [k]) => a + (o.true_cost.breakdown[k] || 0), 0)));
  const row = (label, fn, tipText) =>
    `<tr><th scope="row">${label}${tipText ? ` <span class="info" role="button" tabindex="0" aria-expanded="false" aria-label="What is this?" data-tip="${esc(tipText)}">?</span>` : ''}</th>${offers.map((o) => `<td>${fn(o)}</td>`).join('')}</tr>`;
  const cheapest = offers.find((o) => trueMo(o) === minT);
  const myMiles = s._repriced?.miles_per_year || s.assumptions?.miles_per_year || null;
  const milesDiffer = offers.some((o) => o.mode === 'lease' && o.price.miles_per_year && myMiles && o.price.miles_per_year !== myMiles);
  const verdict = `Cheapest here: <b>${esc(trimKey(cheapest))}</b> at ${esc(dealerOf(cheapest).name)}. ${offers
    .filter((o) => o !== cheapest)
    .map(
      (o) =>
        `The ${esc(trimKey(o))} at ${esc(dealerOf(o).name)} costs <b>${usdDiff(trueMo(o), minT)}/mo more</b> all-in${adGap(o, cheapest)}.`,
    )
    .join(' ')}`;
  view.innerHTML = `<div class="eyebrow">05 · Compare</div><h1>Side by side</h1>
  <p class="lede d-only">${verdict}</p>
  ${compareHTML(offers, s, minT, verdict)}
  ${milesDiffer ? `<div class="notice" role="note">These leases allow different yearly miles. The comparison is priced for your ${myMiles.toLocaleString()} mi/yr${s._repriced ? ' (re-priced from the example)' : ''}, so a lower allowance includes the expected overage.</div>` : ''}
  <section class="panel d-only"><div class="tbl-wrap"><table class="cmp-table">
    <thead><tr><th scope="row"></th>${offers.map((o) => `<th scope="col"><div style="font-size:15px">${esc(o.vehicle.model)} ${esc(o.vehicle.trim)}</div><div class="faint" style="font-weight:400">${o.vehicle.year ?? ''} · ${esc(dealerOf(o).name)}</div><div class="row" style="gap:6px;margin-top:6px;justify-content:flex-start"><a class="btn sm" href="#/offer/${s.id}/${o.id}">Details</a><button class="btn ghost sm" data-rm="${o.id}" aria-label="Remove ${esc(trimKey(o))} from compare">Remove</button></div></th>`).join('')}</tr></thead>
    <tbody>
      ${row('True $/month', (o) => `<span class="mono ${trueMo(o) === minT ? 'best' : ''}" style="font-size:20px">${usd(trueMo(o))}</span> ${trueMo(o) === minT ? '<span class="badge good">cheapest</span>' : `<span class="delta up">+${usdDiff(trueMo(o), minT)}</span>`}`, 'One level monthly payment with the same present value as everything you pay (5% a year)')}
      ${row('Advertised', (o) => `<span class="mono">${advertised(o) != null ? usd(advertised(o)) + '/mo' : usd(o.price.sale_price)}</span>`)}
      ${row('Above the ad, per month', (o) => (hidden(o) != null ? `<span class="mono delta up">+${usdDiff(trueMo(o), advertised(o))}</span>` : '–'), 'True monthly minus the advertised monthly')}
      ${row('Due at signing', (o) => `<span class="mono">${usd(o.price.due_at_signing)}</span>`)}
      ${row('Term · miles/yr', (o) => `<span class="mono">${term(o) ?? '–'} mo · ${o.price.miles_per_year ? o.price.miles_per_year.toLocaleString() : '–'}${o.price.excess_mile_fee != null ? ` · ${usd2(o.price.excess_mile_fee)}/mi over` : ''}</span>${o.mode === 'lease' && myMiles && o.price.miles_per_year && o.price.miles_per_year !== myMiles ? `<div class="hint ${o.price.miles_per_year < myMiles ? 'catch' : ''}">Allows ${(o.price.miles_per_year / 1000).toLocaleString()}k mi/yr vs your ${(myMiles / 1000).toLocaleString()}k${o.price.miles_per_year < myMiles ? `; ${usd(o.true_cost.breakdown?.mileage_penalty || 0)} overage priced in` : ''}</div>` : ''}`, 'The yearly mileage the lease allows. True cost prices in the expected overage at your own miles per year.')}
      ${row('Present-value total', (o) => `<span class="mono">${usd(o.true_cost.total)}</span>`, "All costs, discounted to today's money. True $/month is the level monthly payment with this same present value.")}
      ${row('Where the money goes', (o) => bdBar(o, maxTotal, 16), 'Sum of all costs before discounting. Same scale across columns: a longer bar costs more')}
      ${row('Catches', (o) => (o.catches?.length ? `<ul style="margin:0;padding-left:16px">${o.catches.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>` : '<span class="faint">None found</span>'))}
      ${row('Status', verifiedBadge)}
    </tbody></table></div>
    <div class="panel-b">${bdLegendInline()}</div></section>
  <p style="margin-top:12px"><a class="btn" href="#/results/${s.id}">&larr; Back to results</a></p>`;
  $$('[data-rm]').forEach(
    (b) =>
      (b.onclick = () => {
        toggleCompare(b.dataset.rm);
        renderCompare();
      }),
  );
}

function adGap(o, c) {
  const a = advertised(o),
    b = advertised(c);
  if (a == null || b == null) return '';
  const g = Math.round(a) - Math.round(b); // as the ads are shown
  if (g < 0) return `, even though its ad looks ${usd(-g)}/mo cheaper`;
  if (g === 0) return ', even though the ads show the same payment';
  return ` (the ads show a ${usd(g)}/mo gap)`;
}
/* ---------------- breakdown chart ---------------- */
function bdBar(o, scaleMax, h = 28, muted = false) {
  const bd = o.true_cost.breakdown,
    total = BD_KEYS.reduce((a, [k]) => a + (bd[k] || 0), 0);
  const widthPct = scaleMax ? (total / scaleMax) * 100 : 100;
  return `<div class="bd-bar" style="height:${h}px;width:${widthPct}%" role="img" aria-label="Cost breakdown: ${BD_KEYS.filter(
    ([k]) => bd[k],
  )
    .map(([k, l]) => `${l} ${usd(bd[k])}`)
    .join(
      ', ',
    )}">${BD_KEYS.map(([k, l], i) => (bd[k] > 0 ? `<div class="seg-r" style="flex:${bd[k]};background:var(--${muted ? 'm' : 's'}${i + 1})" data-tip="${esc(l)}: ${usd(bd[k])} (${Math.round((bd[k] / total) * 100)}%)"></div>` : '')).join('')}</div>`;
}
function bdLegendInline() {
  return `<div class="legend">${BD_KEYS.map(([, l, t], i) => `<span data-tip="${esc(t)}"><i class="sw sq" style="background:var(--s${i + 1})"></i>${l}</span>`).join('')}</div>`;
}

export { toast, saveCompare, updateCompareCount, toggleCompare, renderTray, renderCompare, adGap, bdBar, bdLegendInline };
