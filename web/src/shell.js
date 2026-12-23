import { $, $$, KEY, S, clamp, esc, loadMaps } from './util.js';

import { chatDefaultFor, chatRefresh } from './chat.js';
import { renderLiveRun, renderRun } from './run.js';
import { renderCompare, updateCompareCount } from './compare.js';
import { loadSearch } from './data.js';
import { renderSearch } from './intake.js';
import { renderResults } from './results.js';
import { renderDisclaimer, renderHow } from './pages.js';
import { syncTabs } from './mobile.js';

/* ---------------- tooltip ---------------- */
const tip = $('#tip');
function showTip(el, text) {
  if (!text) return;
  tip.textContent = text;
  tip.hidden = false;
  const r = el.getBoundingClientRect(),
    w = tip.offsetWidth,
    h = tip.offsetHeight;
  let x = r.left + r.width / 2 - w / 2,
    y = r.top - h - 8;
  if (y < 4) y = r.bottom + 8;
  tip.style.left = clamp(x, 6, innerWidth - w - 6) + 'px';
  tip.style.top = y + 'px';
}
document.addEventListener('mouseover', (e) => {
  const el = e.target.closest?.('[data-tip]');
  if (el) showTip(el, el.dataset.tip);
  else tip.hidden = true;
});
document.addEventListener('focusin', (e) => {
  const el = e.target.closest?.('[data-tip]');
  if (el) showTip(el, el.dataset.tip);
  else tip.hidden = true;
});
document.addEventListener('scroll', () => (tip.hidden = true), true);
// "?" bubbles also open on tap/click and Enter/Space (phones have no hover); tapping again or elsewhere closes them.
let tipOpen = null;
function toggleInfo(el) {
  if (tipOpen === el && !tip.hidden) {
    tip.hidden = true;
    el.setAttribute('aria-expanded', 'false');
    tipOpen = null;
    return;
  }
  tipOpen?.setAttribute('aria-expanded', 'false');
  showTip(el, el.dataset.tip);
  el.setAttribute('aria-expanded', 'true');
  el.setAttribute('aria-describedby', 'tip');
  tipOpen = el;
  const lr = $('#tipLive');
  if (lr) {
    lr.textContent = '';
    setTimeout(() => (lr.textContent = el.dataset.tip), 30);
  } // screen readers speak the definition
}
document.addEventListener(
  'click',
  (e) => {
    const el = e.target.closest?.('.info[data-tip], .gl[data-tip]');
    if (el) {
      e.preventDefault();
      e.stopPropagation();
      return toggleInfo(el);
    }
    if (tipOpen) {
      tip.hidden = true;
      tipOpen.setAttribute('aria-expanded', 'false');
      tipOpen = null;
    }
  },
  true,
);
document.addEventListener('keydown', (e) => {
  const el = e.target.closest?.('.info[data-tip], .gl[data-tip]');
  if (el && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    toggleInfo(el);
  }
});

/* ---------------- theme ---------------- */
function toggleTheme() {
  const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = t;
  try {
    localStorage.setItem(KEY.theme, t);
  } catch {}
}
$('#themeBtn').onclick = toggleTheme;

/* ---------------- router ---------------- */
let routedOnce = false; // the view teardown lives on S.cleanup (shared by the run and results modules)
const view = $('#view');
async function route() {
  if (S.cleanup) {
    S.cleanup();
    S.cleanup = null;
  }
  tip.hidden = true;
  const [, page = 'search', a, b] = location.hash.replace(/^#\/?/, '#/').split('/');
  $$('.nav a').forEach((x) => x.classList.toggle('on', x.dataset.nav === page || (page === 'offer' && x.dataset.nav === 'results')));
  chatDefaultFor(page);
  syncTabs(page);
  if (['run', 'results', 'offer'].includes(page)) {
    try {
      await loadMaps();
    } catch {
      view.innerHTML = '<div class="empty"><p>Could not load the map code. Check your connection and reload the page.</p></div>';
      return;
    }
  }
  const id = page === 'offer' ? a : a || S.search?.id;
  S.chatLive = page === 'run' && id && S.api && !S.searches.some((x) => x.id === id) ? id : null;
  if (S.chatLive) {
    renderLiveRun(id);
    view.focus({ preventScroll: true });
    scrollTo(0, 0);
    updateCompareCount();
    chatRefresh();
    return;
  }
  if (['run', 'results', 'offer', 'compare'].includes(page)) {
    const st = await loadSearch(id);
    if (st === 'running') {
      go('#/run/' + id);
      return;
    }
    if (st === 'missing') {
      view.innerHTML = `<div class="eyebrow">Not found</div><h1>There's no example search called "${esc(id)}"</h1><p class="lede">The link may be mistyped or from an older version. These are the example searches:</p><div class="demo-cards">${S.searches.map((x) => `<a class="demo-card" href="#/${page === 'offer' ? 'results' : page}/${esc(x.id)}"><div class="t">${esc(x.title)}</div></a>`).join('')}</div><p style="margin-top:14px"><a class="btn" href="#/search">&larr; Back to search</a></p>`;
      document.title = 'Not found · Car-tographer' + (S.api ? ' (local)' : ' (demo)');
      syncTabs(page);
      return;
    }
    if (st === 'error') {
      view.innerHTML = `<div class="empty"><p>Could not load this search: ${esc(S.loadError || 'unknown error')}.</p><a class="btn" href="#/search">Back to search</a></div>`;
      return;
    }
  }
  const pages = {
    search: renderSearch,
    run: renderRun,
    results: renderResults,
    offer: () => renderResults(b),
    compare: renderCompare,
    how: () => renderHow(a),
    disclaimer: renderDisclaimer,
  };
  (pages[page] || renderSearch)();
  setTitle(page);
  if (page !== 'offer' && routedOnce && !document.activeElement?.closest?.('#chat, input, textarea, [contenteditable]'))
    view.focus({ preventScroll: true });
  routedOnce = true;
  if (page !== 'offer' && !(page === 'results' && history.state?.keep)) scrollTo(0, 0);
  updateCompareCount();
  syncTabs(page);
  chatRefresh();
}
addEventListener('hashchange', route);
$('.skip')?.addEventListener('click', (e) => {
  e.preventDefault();
  const h = view.querySelector('h1, h2') || view;
  if (!h.hasAttribute('tabindex')) h.setAttribute('tabindex', '-1');
  h.focus();
});
// A title per page (screen readers and browser tabs)
const PAGE_TITLES = {
  search: 'Search',
  run: 'Live run',
  results: 'Results',
  offer: 'Offer detail',
  compare: 'Compare',
  how: 'How it works',
  disclaimer: 'Disclaimer',
};
function setTitle(page) {
  const t = PAGE_TITLES[page] || 'Search';
  const what = ['run', 'results', 'offer', 'compare'].includes(page) && S.search?.title ? ` · ${S.search.title}` : '';
  document.title = `${t}${what} · Car-tographer${S.api ? (S.apiMode === 'dry-run' ? ' (engine dry run)' : ' (local)') : ' (demo)'}`;
}
const go = (h) => {
  if (location.hash === h) route();
  else location.hash = h;
};

export { tip, showTip, tipOpen, toggleInfo, toggleTheme, routedOnce, view, route, PAGE_TITLES, setTitle, go };
