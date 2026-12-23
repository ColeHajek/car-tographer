// Phone layout (≤ 720px): a presentation layer over the same state and logic as the desktop views.
// Bottom tab bar (Search / Run / Results / Saved), swipeable result cards, the filters and offer detail as bottom
// sheets, and a compact compare table. Desktop markup is untouched; the phone-only parts are hidden above 720px.
import { $, $$, S, clamp, esc, glossify, usd, usdDiff } from './util.js';
import { advertised, dealerOf, financed, otd, trimKey, trueMo, vName } from './offers.js';
import { isUser } from './quote.js';

const MQ = matchMedia('(max-width: 720px)');
const isPhone = () => MQ.matches;

const ICONS = {
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  run: '<path d="M3 12h4l2.5-6 4 12 2.5-6H21"/>',
  list: '<path d="M8 6h12M8 12h12M8 18h12"/><circle cx="4" cy="6" r=".8"/><circle cx="4" cy="12" r=".8"/><circle cx="4" cy="18" r=".8"/>',
  save: '<path d="M6 3.5h12v17l-6-4.5-6 4.5z"/>',
  filter: '<path d="M4 6h16M7 12h10M10 18h4"/>',
  ext: '<path d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6"/>',
  cmp: '<path d="M4 5h6v14H4zM14 5h6v14h-6z"/>',
};
const icon = (n) => `<svg class="m-i" viewBox="0 0 24 24" aria-hidden="true">${ICONS[n]}</svg>`;

/* ---------------- tab bar ---------------- */
const TAB_OF = {
  search: 'search',
  how: 'search',
  disclaimer: 'search',
  run: 'run',
  results: 'results',
  offer: 'results',
  compare: 'compare',
};
function syncTabs(page) {
  document.body.dataset.page = page;
  const id = S.search?.id || S.searches?.[0]?.id || '';
  const bar = $('#mTabs');
  if (!bar) return;
  const hrefs = { search: '#/search', run: `#/run/${id}`, results: `#/results/${id}`, compare: `#/compare/${id}` };
  $$('[data-tab]', bar).forEach((a) => {
    a.setAttribute('href', hrefs[a.dataset.tab]);
    if (a.dataset.tab === TAB_OF[page]) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  syncSaved();
}
// The Saved badge and every Save button follow S.compare (called from updateCompareCount).
function syncSaved() {
  const n = S.compare.length,
    c = $('#mSavedCnt');
  if (c) {
    c.hidden = !n;
    c.textContent = n;
  }
  const tab = $('#mTabs [data-tab="compare"]');
  tab?.setAttribute('aria-label', `Saved, ${n} offer${n === 1 ? '' : 's'}`);
  $$('[data-msave]').forEach((b) => {
    const on = S.compare.includes(b.dataset.msave);
    b.setAttribute('aria-pressed', String(on));
    const t = b.querySelector('.m-lbl');
    if (t) t.textContent = on ? 'Saved' : b.dataset.lbl || 'Save';
  });
}
function announce(msg) {
  const lr = $('#tipLive');
  if (!lr) return;
  lr.textContent = '';
  setTimeout(() => (lr.textContent = msg), 30);
}

/* ---------------- results: swipe cards + compact list ---------------- */
const catchN = (o) => (o.catches || []).length;
const catchTag = (o) => {
  const n = catchN(o);
  return n
    ? `<span class="m-tag red"><i class="m-dot" aria-hidden="true"></i>${n} catch${n > 1 ? 'es' : ''}</span>`
    : '<span class="m-tag">no catches found</span>';
};
function gapBar(o) {
  const a = advertised(o),
    t = trueMo(o);
  if (a == null || !(t > 0) || a > t) return '';
  const w = clamp(Math.round((a / t) * 100), 4, 100);
  return `<div class="m-gap" role="img" aria-label="Ad payment ${usd(a)} is ${w}% of the ${usd(t)} true monthly cost"><i class="a" style="width:${w}%"></i><i class="b" style="width:${100 - w}%"></i></div>
    <div class="m-gaplg num"><span>Ad shows ${usd(a)}</span><span class="m-red">+${usdDiff(t, a)} the ad leaves out</span></div>`;
}
function kv(o) {
  const lease = o.mode === 'lease',
    a = advertised(o);
  const first = lease
    ? `<div><small>Ad says</small><b>${a != null ? `<s>${usd(a)}</s>` : '–'}</b></div>`
    : `<div><small>Out the door</small><b>${otd(o) != null ? usd(otd(o)) : '–'}</b></div>`;
  const second = lease
    ? `<div><small>Due at signing</small><b>${usd(o.price.due_at_signing)}</b></div>`
    : o.mode === 'used' && o.vehicle.mileage != null
      ? `<div><small>Odometer</small><b>${o.vehicle.mileage.toLocaleString()} mi</b></div>`
      : `<div><small>Financed</small><b class="m-sm">${esc(financed(o))}</b></div>`;
  return `<div class="m-kv num">${first}${second}</div>`;
}
const saveBtn = (o, cls = 'm-btn m-sq', label = 'Save') =>
  `<button type="button" class="${cls}" data-msave="${esc(o.id)}" data-lbl="${label}" aria-pressed="${S.compare.includes(o.id)}" aria-label="Save ${esc(trimKey(o))} from ${esc(dealerOf(o).name)} to compare">${icon('save')}<span class="m-lbl ${cls.includes('m-sq') ? 'sr' : ''}">${S.compare.includes(o.id) ? 'Saved' : label}</span></button>`;

function rankLabel(o, best, nRanked) {
  if (isUser(o)) return `<span class="m-tag">≈#${o._rankIf ?? '?'} · your quote</span>`;
  if (o.rank == null) return '<span class="m-tag red">not ranked · gone or stale</span>';
  return o === best
    ? `<span class="m-tag cy">#${o.rank} of ${nRanked} · lowest true cost</span>`
    : `<span class="m-tag">#${o.rank} of ${nRanked}</span>`;
}

function resultsHTML(list, best, s) {
  const nRanked = S.offers.filter((o) => o.rank != null).length;
  const top = list.slice(0, 10);
  const shown = Math.max(S.rowsShown || 25, 0);
  const F = S.filters;
  const nF =
    (F.q ? 1 : 0) +
    F.models.size +
    (F.trim ? 1 : 0) +
    (F.maxDue != null ? 1 : 0) +
    (F.hideLoyalty ? 1 : 0) +
    (F.hideSingle ? 1 : 0) +
    (F.hybrid ? 1 : 0) +
    (F.dealer ? 1 : 0) +
    (F.modes?.size || 0);
  const card = (o) => {
    const isBest = o === best;
    return `<article class="m-card m-lt${isBest ? ' lit' : ''}" role="group" aria-roledescription="offer card" aria-label="${esc(vName(o) + ' ' + (o.vehicle.trim || ''))}, ${usd(trueMo(o))} a month true cost">
      <div class="m-rank">${rankLabel(o, best, nRanked)}${catchTag(o)}</div>
      <div class="m-car">${esc(vName(o))} ${esc(o.vehicle.trim || '')}</div>
      <div class="m-dl">${esc(dealerOf(o).name)}${dealerOf(o).city ? ` · ${esc(dealerOf(o).city)}` : ''}</div>
      <div class="m-big num"><span class="${isBest ? 'm-best' : ''}">${usd(trueMo(o))}</span><small>/mo ${o.mode === 'lease' ? 'true' : 'all-in'}</small></div>
      ${gapBar(o)}${kv(o)}
      <div class="m-row"><a class="m-btn pri" href="#/offer/${esc(s.id)}/${esc(o.id)}" data-mopen="${esc(o.id)}">See the catches</a>${saveBtn(o)}</div>
    </article>`;
  };
  const row = (o) => {
    const isBest = o === best,
      a = advertised(o);
    const sub = [
      esc(trimKey(o)),
      o.mode === 'lease' ? (a != null ? `ad ${usd(a)}` : '') : otd(o) != null ? `${usd(otd(o))} out the door` : '',
      o.mode === 'lease' ? `${usd(o.price.due_at_signing)} due` : '',
      catchN(o) ? `<span class="m-red">${catchN(o)} catch${catchN(o) > 1 ? 'es' : ''}</span>` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    return `<li><a class="m-lrow m-lt${isBest ? ' lit' : ''}" href="#/offer/${esc(s.id)}/${esc(o.id)}" data-mopen="${esc(o.id)}"><span class="m-rk">${o.rank ?? (isUser(o) ? '≈' : '–')}</span><span class="m-mid"><b>${esc(dealerOf(o).name)}</b><small>${sub}</small></span><span class="m-px num"><b class="${isBest ? 'm-best' : ''}">${usd(trueMo(o))}</b><small>${o.mode === 'lease' ? 'true' : 'all-in'}/mo</small></span></a></li>`;
  };
  return `<section class="m-res m-only" aria-labelledby="mResH">
    <div class="m-sum"><div><h2 id="mResH">${list.length} offer${list.length === 1 ? '' : 's'}, ranked by true $/mo</h2></div>
      <button type="button" class="m-chip" id="mFilt" aria-haspopup="dialog" aria-expanded="${!!S.mFilt}" aria-controls="filtersPanel">${icon('filter')}<span>Filters${nF ? ` (${nF})` : ''}</span></button></div>
    ${
      top.length
        ? `<div class="m-swipe" id="mSwipe" role="region" aria-label="Top ${top.length} offers, swipe sideways">${top.map(card).join('')}</div>
    <div class="m-pager" aria-hidden="true">${top.map((_, i) => `<i class="${i === 0 ? 'on' : ''}"></i>`).join('')}</div>
    <h3 class="m-lbl-h">All ${list.length} at a glance</h3>
    <ol class="m-list">${list.slice(0, shown).map(row).join('')}</ol>
    ${list.length > shown ? `<button type="button" class="m-btn" id="mMore">Show ${Math.min(25, list.length - shown)} more (${list.length - shown} not shown)</button>` : ''}`
        : ''
    }
  </section>`;
}

function bindMobileResults() {
  const sw = $('#mSwipe');
  if (sw) {
    if (S.mSwipe?.id === S.search?.id) sw.scrollLeft = S.mSwipe.x;
    const dots = $$('.m-pager i');
    const upd = () => {
      S.mSwipe = { id: S.search?.id, x: sw.scrollLeft };
      const w = sw.firstElementChild?.offsetWidth || 1;
      const i = clamp(Math.round(sw.scrollLeft / (w + 12)), 0, dots.length - 1);
      dots.forEach((d, j) => d.classList.toggle('on', j === i));
    };
    sw.addEventListener('scroll', upd, { passive: true });
    upd();
  }
  if ($('#mMore'))
    $('#mMore').onclick = () => {
      const first = Math.max(S.rowsShown || 25, 0);
      S.rowsShown = first + 25;
      S.rerender?.();
      $$('.m-list .m-lrow')[first]?.focus();
    };
  const fb = $('#mFilt');
  if (fb) fb.onclick = () => setFilters(true);
  if ($('#mFiltClose')) $('#mFiltClose').onclick = () => setFilters(false);
  if ($('#mFiltShade')) $('#mFiltShade').onclick = () => setFilters(false);
  if (S.mFilt && isPhone()) openFiltersSheet(false);
}
/* The filters panel is the desktop one; on phones it becomes a bottom sheet. Filter changes re-render the view,
   so "open" lives in S.mFilt and is re-applied after each render. */
function openFiltersSheet(focus) {
  const p = $('#filtersPanel');
  if (!p) return;
  p.classList.add('m-open');
  $('#mFiltShade')?.removeAttribute('hidden');
  p.setAttribute('role', 'dialog');
  p.setAttribute('aria-modal', 'true');
  document.body.classList.add('m-sheet-open');
  if (!focus && S.mFiltY) p.scrollTop = S.mFiltY;
  p.onscroll = () => (S.mFiltY = p.scrollTop);
  if (focus) {
    S.mFiltY = 0;
    $('#mFiltClose')?.focus();
  }
}
function setFilters(open) {
  S.mFilt = open;
  if (open) return openFiltersSheet(true);
  const p = $('#filtersPanel');
  p?.classList.remove('m-open');
  p?.removeAttribute('role');
  p?.removeAttribute('aria-modal');
  $('#mFiltShade')?.setAttribute('hidden', '');
  document.body.classList.remove('m-sheet-open');
  $('#mFilt')?.focus();
}
const trap = (box, e) => {
  const f = $$('a[href],button,input,select,[tabindex="0"]', box).filter((x) => x.offsetParent && !x.disabled);
  if (!f.length) return;
  if (e.shiftKey && document.activeElement === f[0]) {
    e.preventDefault();
    f.at(-1).focus();
  } else if (!e.shiftKey && document.activeElement === f.at(-1)) {
    e.preventDefault();
    f[0].focus();
  }
};
document.addEventListener(
  'keydown',
  (e) => {
    if (!S.mFilt || !isPhone() || !$('#filtersPanel.m-open')) return;
    if (e.key === 'Escape') {
      e.stopPropagation();
      e.preventDefault();
      setFilters(false);
    } else if (e.key === 'Tab') trap($('#filtersPanel'), e);
  },
  true,
);

/* ---------------- offer detail as a bottom sheet ---------------- */
function detailTopHTML(o) {
  const a = advertised(o);
  return `<div class="m-dsum m-only"><div class="m-big num"><span class="${o.rank === 1 ? 'm-best' : ''}">${usd(trueMo(o))}</span><small>/mo ${o.mode === 'lease' ? 'true' : 'all-in'}${a != null ? ` · ad says ${usd(a)}` : ''}</small></div>${gapBar(o)}</div>`;
}
function detailCatchesHTML(o) {
  if (!o.catches?.length) return '';
  // "Headline; detail" → an expandable item (headline as the summary); a one-part catch is a plain item.
  return `<div class="m-catches m-only">${o.catches
    .map((c) => {
      const m = /^(.{8,}?)(?:;\s+|:\s+|\.\s+)(.+)$/.exec(c);
      if (!m)
        return `<div class="m-catch m-lt"><div class="m-csum"><i class="m-dot" aria-hidden="true"></i><span>${glossify(c)}</span></div></div>`;
      const body = m[2].charAt(0).toUpperCase() + m[2].slice(1);
      return `<details class="m-catch m-lt"><summary class="m-csum"><i class="m-dot" aria-hidden="true"></i><span>${esc(m[1])}</span></summary><p>${glossify(body)}</p></details>`;
    })
    .join('')}</div>`;
}
function detailActsHTML(o) {
  return `<div class="m-acts m-only">${saveBtn(o, 'm-btn', 'Compare').replace(icon('save'), icon('cmp'))}${isUser(o) ? '' : `<a class="m-btn" href="${esc(o.source_url)}" target="_blank" rel="noopener noreferrer">${icon('ext')}Dealer’s ad</a>`}</div>`;
}
function bindSheet(dr) {
  const grab = $('.m-grab', dr);
  if (!grab) return;
  grab.onclick = () => {
    const low = dr.classList.toggle('m-low');
    grab.setAttribute('aria-expanded', String(!low));
    grab.setAttribute('aria-label', low ? 'Expand offer detail' : 'Collapse offer detail');
  };
}

/* ---------------- compare ---------------- */
function compareHTML(offers, s, minT, verdict) {
  const cell = (fn) => offers.map((o) => `<td>${fn(o)}</td>`).join('');
  const row = (label, fn) => `<tr><th scope="row">${label}</th>${cell(fn)}</tr>`;
  const lease = offers.every((o) => o.mode === 'lease');
  return `<section class="m-cmpwrap m-only" aria-label="Saved offers side by side">
    <div class="m-cmp-box m-lt"><table class="m-cmp num">
      <thead><tr><td></td>${offers.map((o) => `<th scope="col"><a href="#/offer/${esc(s.id)}/${esc(o.id)}">${esc(dealerOf(o).name.split(' ')[0])}</a><small>${esc(trimKey(o))}</small></th>`).join('')}</tr></thead>
      <tbody>
        ${row(lease ? 'True $/mo' : 'All-in $/mo', (o) => `<b class="${trueMo(o) === minT ? 'm-best' : ''}">${usd(trueMo(o))}</b>`)}
        ${row(lease ? 'Ad $/mo' : 'Out the door', (o) => (o.mode === 'lease' ? (advertised(o) != null ? usd(advertised(o)) : '–') : otd(o) != null ? usd(otd(o)) : '–'))}
        ${row('Due at signing', (o) => usd(o.price.due_at_signing))}
        ${row(lease ? 'Miles / year' : 'Term', (o) => (o.mode === 'lease' ? (o.price.miles_per_year ? `${(o.price.miles_per_year / 1000).toLocaleString()}k` : '–') : o.price.term_months ? `${o.price.term_months} mo` : 'cash'))}
        ${row("Total, today's $", (o) => usd(o.true_cost.total))}
        ${row('Catches', (o) => (catchN(o) ? `<span class="m-red">${catchN(o)} found</span>` : 'none'))}
        ${row('Where', (o) => esc(dealerOf(o).city || '–'))}
      </tbody></table></div>
    <div class="m-bottomline m-lt"><h2 class="m-lbl-h">The bottom line</h2><p>${verdict}</p></div>
    <div class="m-sec"><h3 class="m-lbl-h">Saved offers</h3><div class="m-chips">${offers.map((o) => `<button type="button" class="m-chip on" data-rm="${esc(o.id)}" aria-label="Remove ${esc(trimKey(o))} from ${esc(dealerOf(o).name)}">${esc(dealerOf(o).name.split(' ')[0])} <span aria-hidden="true">&times;</span></button>`).join('')}<a class="m-chip ghost" href="#/results/${esc(s.id)}">+ Add from results</a></div></div>
  </section>`;
}

/* ---------------- global wiring ---------------- */
// Save buttons anywhere (cards, rows, detail sheet)
document.addEventListener('click', async (e) => {
  const b = e.target.closest?.('[data-msave]');
  if (!b) return;
  e.preventDefault();
  const { toggleCompare } = await import('./compare.js');
  const id = b.dataset.msave;
  toggleCompare(id);
  const n = S.compare.length;
  announce(`${S.compare.includes(id) ? 'Saved' : 'Removed'}. ${n} saved to compare${n === 1 ? '; save one more to compare' : ''}.`);
});
// Phone header "Ask" button opens the chat sheet
document.addEventListener('click', (e) => {
  if (e.target.closest?.('#mAsk')) {
    if (document.documentElement.classList.contains('chat-closed')) $('#chatToggle')?.click();
    $('#chatInput')?.focus();
  }
});
// The fixed bars hide while the on-screen keyboard is up, so they never cover the field being typed in
const typingField = (t) => t?.matches?.('input:not([type=checkbox]):not([type=radio]):not([type=range]),textarea,select,[contenteditable]');
document.addEventListener('focusin', (e) => document.body.classList.toggle('m-typing', !!typingField(e.target)));
document.addEventListener('focusout', () =>
  setTimeout(() => document.body.classList.toggle('m-typing', !!typingField(document.activeElement)), 0),
);
// Crossing the 720px line re-renders the current view so each layout gets its own markup state
MQ.addEventListener?.('change', () => {
  if (!MQ.matches && S.mFilt) {
    S.mFilt = false;
    document.body.classList.remove('m-sheet-open');
  }
  window.dispatchEvent(new HashChangeEvent('hashchange'));
});

export {
  isPhone,
  syncTabs,
  syncSaved,
  resultsHTML,
  bindMobileResults,
  setFilters,
  detailTopHTML,
  detailCatchesHTML,
  detailActsHTML,
  bindSheet,
  compareHTML,
  icon,
};
