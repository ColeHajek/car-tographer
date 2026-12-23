import { $, $$, BD_KEYS, MODES, S, esc, gl, glossify, pct, usd, usdDiff } from './util.js';
import {
  OWN_MONTHS,
  advertised,
  altLine,
  badgesFor,
  dealerOf,
  financed,
  firstPay,
  myLoan,
  otd,
  term,
  trimKey,
  trueMo,
  usd2,
  vName,
  verifiedBadge,
} from './offers.js';
import { isUser, removeUserOffer } from './quote.js';
import { setTitle } from './shell.js';
import { rankIfAdded } from './logic.js';
import { bdBar, toggleCompare } from './compare.js';
import { bindSheet, detailActsHTML, detailCatchesHTML, detailTopHTML, isPhone } from './mobile.js';

import { renderResults } from './results.js';

/* ---------------- detail drawer ---------------- */
// "#3 of 54"; a quote you added has no rank of its own, so say where it would land among that trim's offers
function trimRankText(o) {
  const same = S.offers.filter((x) => trimKey(x) === trimKey(o) && !isUser(x));
  if (!isUser(o)) return `#${o.rank_in_trim ?? '–'} of ${same.length}`;
  const ranked = same.filter((x) => x.rank_in_trim != null).map((x) => ({ rank: x.rank_in_trim, true_cost: x.true_cost }));
  return `≈#${rankIfAdded(ranked, trueMo(o))} of ${same.length + 1} (your quote)`;
}
function openDetail(id) {
  const o = S.offers.find((x) => x.id === id);
  if (!o) return;
  const d = dealerOf(o),
    bd = o.true_cost.breakdown,
    total = BD_KEYS.reduce((a, [k]) => a + (bd[k] || 0), 0),
    a = advertised(o);
  const host = $('#drawerHost'),
    prevFocus = document.activeElement;
  const months = term(o);
  host.innerHTML = `<div class="drawer-bg" id="dBg"></div>
  <aside class="drawer" role="dialog" aria-modal="true" aria-labelledby="dTitle">
    <button type="button" class="m-grab m-only" aria-expanded="true" aria-label="Collapse offer detail"><i></i></button>
    <div class="drawer-h">
      <div style="flex:1"><div class="eyebrow">04 · Offer detail · ${isUser(o) ? `added by you · ≈#${o._rankIf ?? '?'} if it were in the list` : o.rank != null ? 'rank #' + o.rank : 'not ranked (gone or stale)'}</div><h2 id="dTitle" style="font-size:20px;margin:0">${esc(vName(o))} ${esc(o.vehicle.trim)}</h2>
      <div class="muted">${esc(d.name)} · ${esc(d.city)} · ${esc(MODES[o.mode] || o.mode)}${o.vehicle.vin ? ` · <span class="mono" data-tip="Vehicle ID number (fictional)">${esc(o.vehicle.vin)}</span>` : ''}</div></div>
      <button class="btn sm d-only" id="dCmp" aria-pressed="${S.compare.includes(o.id)}">${S.compare.includes(o.id) ? '✓ In compare' : '+ Compare'}</button>
      <button class="icon-btn" id="dClose" aria-label="Close detail (Esc)">&times;</button>
    </div>
    <div class="drawer-b">
      ${detailTopHTML(o)}
      <div class="vs d-only">
        ${
          o.mode === 'lease'
            ? `<div class="box"><div class="hint">Advertised</div><div class="big">${a != null ? usd(a) : '–'}</div><div class="hint">per month · ${usd(o.price.due_at_signing)} ${gl('due at signing')}</div></div>
        <div class="arrow">${a != null ? `+${usdDiff(trueMo(o), a)}<br/>not in the ad` : '&rarr;'}</div>`
            : `<div class="box"><div class="hint">Out the door</div><div class="big">${otd(o) != null ? usd(otd(o)) : '–'}</div><div class="hint">sale ${usd(o.price.sale_price)} + tax + fees${o.mode === 'used' ? ` · ${o.vehicle.year ?? ''} · ${o.vehicle.mileage != null ? o.vehicle.mileage.toLocaleString() + ' mi' : 'mileage not listed'}` : ''}</div></div>
        <div class="arrow"><span class="hint">Financed (dealer)</span><br/>${esc(financed(o))}${myLoan(o) ? `<br/><span class="mine">With your ${myLoan(o).apr}% loan: <b>${usd(myLoan(o).pay)}/mo</b> over ${myLoan(o).n} mo</span>` : ''}</div>`
        }
        <div class="box true"><div class="hint">${o.mode === 'lease' ? 'True monthly cost' : 'All-in monthly (to compare)'}</div><div class="big">${usd(trueMo(o))}</div>${altLine(o) ? `<div class="hint mine">${altLine(o)}</div>` : ''}<div class="hint">${gl('all-in')}${o.mode === 'lease' ? (months ? `, over ${months} months` : '') : `, spread over ${OWN_MONTHS} months of ownership${o.price.term_months && o.price.term_months !== OWN_MONTHS ? ` (the loan is ${o.price.term_months} months)` : ''}`}</div></div>
      </div>
      <section><h3>Where the money goes · ${usd(total)} paid in all</h3>${bdBar(o, 0)}
        <div class="bd-legend" role="table" aria-label="Cost breakdown">
          ${BD_KEYS.filter(([k]) => o.mode === 'lease' || k !== 'mileage_penalty' || bd[k])
            .map(
              ([k, l0, t], i, _a, l = o.mode !== 'lease' && k === 'due_at_signing' ? 'Down payment' : l0) =>
                `<div role="row" style="display:contents"><span role="cell" data-tip="${esc(t)}"><i class="sw" style="background:var(--s${i + 1})"></i>${gl(l)}</span><span role="cell" class="amt">${usd(bd[k] || 0)}</span><span role="cell" class="pc">${total ? Math.round(((bd[k] || 0) / total) * 100) : 0}%</span></div>`,
            )
            .join('')}
          <span class="tot">Sum of costs</span><span class="tot amt">${usd(total)}</span><span class="tot pc"></span><span data-tip="Money paid later is worth a little less than money today, so costs are discounted at ${esc(pct(S.search.assumptions?.discount_rate ?? 0.05))} a year. True monthly cost is the level monthly payment (paid at the start of each month, same rate) with this same present value.">Present value <span class="info" role="button" tabindex="0" aria-expanded="false" aria-label="What is this?">?</span></span><span class="amt">${usd(o.true_cost.total)}</span><span class="pc"></span><span class="tot" style="color:var(--accent-ink)">${o.mode === 'lease' ? `True monthly cost${months ? ` (over ${months} mo)` : ''}` : `All-in monthly (over ${OWN_MONTHS} mo of ownership)`}</span><span class="tot amt" style="color:var(--accent-ink)">${usd(trueMo(o))}</span><span class="tot pc"></span>
        </div>
        ${o.mode === 'lease' && firstPay(o) ? `<p class="hint catch" style="margin:8px 0 0">${firstPay(o)}</p>` : ''}
        <p class="hint" style="margin:8px 0 0">${o.mode === 'lease' ? 'Lease: true monthly cost is the level monthly payment, paid at the start of each month at 5% a year, that has the same present value as everything you pay over the term.' : `Purchase: true monthly cost is the level monthly payment, paid at the start of each month at 5% a year, that has the same present value as everything you pay (price, tax, fees, registration, loan interest) over ${OWN_MONTHS} months of ownership, whatever the loan term, so cash and financed purchases compare fairly. Resale value is not subtracted yet.`}</p>
      </section>
      <section><h3>Catches, in plain English</h3>${detailCatchesHTML(o)}${o.catches?.length ? `<ul class="catch-list d-only">${o.catches.map((c) => `<li><span class="ic" aria-hidden="true">!</span><span>${glossify(c)}</span></li>`).join('')}</ul>` : '<p class="muted">No catches found in the fine print.</p>'}
        <div class="badges" style="margin-top:8px">${badgesFor(o)}</div></section>
      ${detailActsHTML(o)}
      ${o.mode === 'used' ? '<div class="notice" role="note"><b>History, title and warranty not checked.</b> Ask the dealer for a vehicle history report and what warranty is left before you buy.</div>' : ''}
      <section><h3>Fine print</h3><div class="fine">${glossify(o.fine_print || 'None published.')}</div></section>
      <section><h3>Offer facts</h3><dl class="kv">
        <dt>MSRP</dt><dd>${usd(o.vehicle.msrp)}</dd>
        ${o.price.term_months ? `<dt>Term</dt><dd>${o.price.term_months} months</dd>` : ''}
        ${o.price.miles_per_year ? `<dt>Miles per year</dt><dd>${o.price.miles_per_year.toLocaleString()}${o.price.excess_mile_fee != null ? ` · ${usd2(o.price.excess_mile_fee)}/mi over` : ''}</dd>` : ''}
        ${o.price.apr != null ? `<dt>APR</dt><dd>${o.price.apr}%</dd>` : ''}
        ${o.vehicle.mileage != null ? `<dt>Odometer</dt><dd>${o.vehicle.mileage.toLocaleString()} mi</dd>` : ''}
        ${d.phone ? `<dt>Dealer phone</dt><dd>${esc(d.phone)} <span class="faint">(fictional)</span></dd>` : ''}
        <dt>Offer expires</dt><dd>${esc(o.flags?.expires || '–')}</dd>
        <dt>Status</dt><dd>${verifiedBadge(o)}</dd>
        <dt>Rank in trim</dt><dd>${trimRankText(o)}</dd>
      </dl></section>
      ${
        isUser(o)
          ? `<p class="row" style="justify-content:flex-start;gap:8px"><button class="btn" id="dRemove">Remove this quote</button><span class="hint">Added by you. Car-tographer did not visit the site it came from${S.api ? '' : '; it stays in this browser tab only'}.</span></p>`
          : `<p class="row" style="justify-content:flex-start;gap:8px"><a class="btn primary" href="${esc(o.source_url)}" target="_blank" rel="noopener noreferrer">Open dealer page &nearr;</a><span class="hint">${S.api ? '' : 'Fictional example.com link in the demo.'}</span></p>`
      }
    </div>
  </aside>`;
  const close = () => {
    host.innerHTML = '';
    setTitle('results');
    history.replaceState({ keep: 1 }, '', `#/results/${S.search.id}`);
    $$('.nav a').forEach((x) => x.classList.toggle('on', x.dataset.nav === 'results'));
    (
      (isPhone() && document.querySelector(`.m-res [data-mopen="${o.id}"]`)) ||
      document.querySelector(`tr[data-id="${o.id}"] .row-link`) ||
      prevFocus
    )?.focus?.();
  };
  $('#dClose').onclick = close;
  $('#dBg').onclick = close;
  $('#dCmp').onclick = () => toggleCompare(o.id);
  if ($('#dRemove'))
    $('#dRemove').onclick = () => {
      removeUserOffer(o.id);
      S.closeDetail?.();
      renderResults();
    };
  S.closeDetail = close;
  const dr = $('.drawer');
  dr.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const f = $$('a[href],button,input,[tabindex="0"]', dr).filter((x) => x.offsetParent);
    if (!f.length) return;
    if (e.shiftKey && document.activeElement === f[0]) {
      e.preventDefault();
      f.at(-1).focus();
    } else if (!e.shiftKey && document.activeElement === f.at(-1)) {
      e.preventDefault();
      f[0].focus();
    }
  });
  bindSheet(dr);
  $('#dClose').focus();
}

export { openDetail };
