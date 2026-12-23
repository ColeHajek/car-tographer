import { REPO_URL } from './config.js';
import { $, GLOSS, S, clamp, esc, usd } from './util.js';
import { go, toggleTheme } from './shell.js';
import { addMsg, chatIn, phone, setChat } from './chat.js';
import { dealerOf, trueMo } from './offers.js';
import { moveSel } from './results.js';
import { toggleCompare } from './compare.js';

/* ---------------- command palette ---------------- */
const pal = $('#palette'),
  palIn = $('#paletteInput'),
  palList = $('#paletteList');
let palItems = [],
  palSel = 0;
function commands() {
  const c = [
    ['Go', 'New search', () => go('#/search')],
    ['Go', 'Watch the live run (replay)', () => go('#/run/' + (S.search?.id || S.searches[0]?.id))],
    ['Go', 'Results', () => go('#/results/' + (S.search?.id || S.searches[0]?.id))],
    ['Go', 'Compare picked offers', () => go('#/compare/' + (S.search?.id || S.searches[0]?.id))],
    ['Go', 'How it works', () => go('#/how')],
    ['Do', 'Toggle light / dark mode', toggleTheme],
    ['Do', `Keyboard shortcuts: turn ${keysOn() ? 'off' : 'on'}`, () => setKeys(!keysOn())],
    ...Object.entries(GLOSS).map(([k, t]) => [
      'Define',
      k,
      () => {
        setChat(true);
        addMsg(`<b>${esc(k.charAt(0).toUpperCase() + k.slice(1))}:</b> ${esc(t)}`, 'sys');
      },
    ]),
    ['Do', 'Ask a question about these deals', () => chatIn.focus()],
    [
      'Sort',
      'Sort by Car-tographer rank',
      () => {
        S.sort = { key: 'rank', dir: 1 };
        go('#/results/' + S.search?.id);
      },
    ],
    [
      'Sort',
      'Sort by true monthly cost',
      () => {
        S.sort = { key: 'true', dir: 1 };
        go('#/results/' + S.search?.id);
      },
    ],
    [
      'Sort',
      'Sort by lowest due at signing',
      () => {
        S.sort = { key: 'due', dir: 1 };
        go('#/results/' + S.search?.id);
      },
    ],
    [
      'Sort',
      'Sort by biggest gap above the advertised payment',
      () => {
        S.sort = { key: 'hidden', dir: -1 };
        go('#/results/' + S.search?.id);
      },
    ],
    [
      'Filter',
      'Hide loyalty-only deals',
      () => {
        S.filters.hideLoyalty = true;
        go('#/results/' + S.search?.id);
      },
    ],
    [
      'Filter',
      'Hide one-car-only deals',
      () => {
        S.filters.hideSingle = true;
        go('#/results/' + S.search?.id);
      },
    ],
    [
      'Filter',
      'Reset all filters',
      () => {
        Object.assign(S.filters, {
          q: '',
          models: new Set(),
          trim: '',
          hideLoyalty: false,
          hideSingle: false,
          maxDue: null,
          dealer: '',
          hybrid: false,
          maxMiles: null,
          showGone: false,
          maxMonthly: null,
          maxPrice: null,
          modes: new Set(),
        });
        go('#/results/' + S.search?.id);
      },
    ],
    ['Help', 'Keyboard shortcuts', () => openHelp()],
  ];
  S.searches.forEach((s) => c.push(['Demo', s.title, () => go('#/results/' + s.id)]));
  [...S.offers]
    .filter((o) => o.rank != null)
    .sort((a, b) => trueMo(a) - trueMo(b))
    .forEach((o) =>
      c.push([
        'Offer',
        `#${o.rank} ${o.vehicle.model} ${o.vehicle.trim} · ${dealerOf(o).name} · ${usd(trueMo(o))}/mo true`,
        () => go(`#/offer/${S.search.id}/${o.id}`),
      ]),
    );
  S.dealers.forEach((d) =>
    c.push([
      'Dealer',
      `${d.name} · ${d.city}`,
      () => {
        S.filters.dealer = d.id;
        go('#/results/' + S.search.id);
      },
    ]),
  );
  return c;
}
function renderPal() {
  const q = palIn.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
  palItems = commands()
    .filter(([g, l]) => q.every((w) => (g + ' ' + l).toLowerCase().includes(w)))
    .slice(0, 60);
  palSel = clamp(palSel, 0, Math.max(0, palItems.length - 1));
  palList.innerHTML =
    palItems
      .map(
        ([g, l], i) =>
          `<li role="option" id="po${i}" aria-selected="${i === palSel}" data-i="${i}"><span>${esc(l)}</span><span class="g">${g}</span></li>`,
      )
      .join('') || '<li class="faint">No matches</li>';
  palIn.setAttribute('aria-activedescendant', 'po' + palSel);
  $('#po' + palSel)?.scrollIntoView({ block: 'nearest' });
}
function openPal() {
  pal.hidden = false;
  palIn.value = '';
  palSel = 0;
  renderPal();
  palIn.focus();
}
function closePal() {
  pal.hidden = true;
}
palIn.oninput = () => {
  palSel = 0;
  renderPal();
};
palIn.onkeydown = (e) => {
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    palSel++;
    renderPal();
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    palSel--;
    renderPal();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const it = palItems[palSel];
    closePal();
    it?.[2]();
  }
};
palList.onclick = (e) => {
  const li = e.target.closest('[data-i]');
  if (li) {
    closePal();
    palItems[+li.dataset.i][2]();
  }
};
pal.onclick = (e) => {
  if (e.target === pal) closePal();
};
$('#openPalette').onclick = openPal;
const help = $('#help');
let helpReturn = null;
function openHelp() {
  helpReturn = document.activeElement;
  help.hidden = false;
  $('[data-close]', help).focus();
}
function closeHelp() {
  help.hidden = true;
  helpReturn?.focus?.();
  helpReturn = null;
}
help.onclick = (e) => {
  if (e.target === help || e.target.closest('[data-close]')) closeHelp();
};
help.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.stopPropagation();
    return closeHelp();
  }
  if (e.key !== 'Tab') return;
  const f = [...help.querySelectorAll('button, a[href], input, [tabindex="0"]')].filter((x) => x.offsetParent);
  if (!f.length) return;
  if (e.shiftKey && document.activeElement === f[0]) {
    e.preventDefault();
    f[f.length - 1].focus();
  } else if (!e.shiftKey && document.activeElement === f[f.length - 1]) {
    e.preventDefault();
    f[0].focus();
  }
});

/* ---------------- global keys ---------------- */
// ?, T, A and the G chords work on every page; the rest only in the search views below.
const RESULT_VIEWS = /^#\/(results|offer|compare|run)(\/|$)/;
let gPending = 0,
  lastTyped = 0;
const keysOn = () => {
  try {
    return localStorage.getItem('ct-keys') !== 'off';
  } catch {
    return true;
  }
};
function setKeys(on) {
  try {
    localStorage.setItem('ct-keys', on ? 'on' : 'off');
  } catch {}
  const c = document.getElementById('keysToggle');
  if (c) c.checked = on;
}
document.getElementById('keysToggle')?.addEventListener('change', (e) => setKeys(e.target.checked));
if (document.getElementById('keysToggle')) document.getElementById('keysToggle').checked = keysOn();
// Single-letter shortcuts are for keyboard users only: never on touch screens, never while (or just after) typing
// in a field, and never inside the intake or chat panels.
const coarse = matchMedia('(pointer: coarse)');
document.addEventListener(
  'input',
  (e) => {
    if (e.target.matches?.('input:not([type=checkbox]):not([type=radio]),textarea,[contenteditable]')) lastTyped = Date.now();
  },
  true,
);
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    pal.hidden ? openPal() : closePal();
    return;
  }
  if (e.key === 'Escape') {
    if (!pal.hidden) return closePal();
    if (!help.hidden) return closeHelp();
    if ($('.drawer')) return S.closeDetail?.();
    if (document.activeElement === chatIn) {
      chatIn.blur();
      if (phone.matches) setChat(false);
      return;
    }
    const f = document.activeElement;
    if (f?.matches?.('#view input:not([type=checkbox]):not([type=radio]), #view select, #view textarea') && !f.closest('.intake')) {
      f.blur(); // Esc leaves the filter box, so the next shortcut letter isn't typed into it
      lastTyped = 0;
      return;
    }
    if (S.skip) return S.skip();
    return;
  }
  const t = e.target,
    typing = (t.matches?.('input,select,textarea') && !t.matches('input[type=checkbox], input[type=radio]')) || t.isContentEditable;
  if (typing || e.ctrlKey || e.metaKey || e.altKey || e.repeat || !pal.hidden) return;
  if (coarse.matches || Date.now() - lastTyped < 2500 || t.closest?.('.intake, .chat, #chat, .pk') || S.it?.busy) return;
  if (e.key !== '?' && !keysOn()) return; // the user turned single-key shortcuts off
  const k = e.key.toLowerCase();
  if (gPending) {
    gPending = 0;
    const m = {
      s: '#/search',
      r: '#/results/' + (S.search?.id || S.searches[0]?.id),
      h: '#/how',
      c: '#/compare/' + (S.search?.id || ''),
      l: '#/run/' + (S.search?.id || S.searches[0]?.id),
    }[k];
    if (m) {
      e.preventDefault();
      go(m);
    }
    return;
  }
  if (k === 'g') {
    gPending = 1;
    setTimeout(() => (gPending = 0), 1200);
    return;
  }
  if (k === '?') {
    e.preventDefault();
    openHelp();
    return;
  }
  if (k === 't') {
    toggleTheme();
    return;
  }
  if (k === 'a') {
    e.preventDefault();
    chatIn.focus();
    return;
  }
  // Everything below acts on a search (skip the replay, compare, move through offers): only in those views.
  // '#/results' with no id (the nav tab) counts too.
  if (!RESULT_VIEWS.test(location.hash)) return;
  if (k === 's' && S.skip) {
    S.skip();
    return;
  }
  const inResults = $('#tbl') && !$('.drawer');
  if (k === 'c' && S.search) {
    go('#/compare/' + S.search.id);
    return;
  }
  if (!inResults && !$('.drawer')) return;
  if ($('.drawer')) return;
  if (k === '/') {
    e.preventDefault();
    $('#fq')?.focus();
  } else if (k === 'j' || (e.key === 'ArrowDown' && t.closest?.('#tbl'))) {
    e.preventDefault();
    moveSel(1);
  } else if (k === 'k' || (e.key === 'ArrowUp' && t.closest?.('#tbl'))) {
    e.preventDefault();
    moveSel(-1);
  } else if (k === 'enter' && !t.closest?.('button,a,input,[role=button]')) {
    const o = S.list?.[S.sel];
    if (o) go(`#/offer/${S.search.id}/${o.id}`);
  } else if (k === 'x') {
    const o = S.list?.[S.sel];
    if (o) toggleCompare(o.id);
  }
});

/* ---------------- repo link (header + footer) ---------------- */
if (REPO_URL) {
  const a = `<a href="${esc(REPO_URL)}" target="_blank" rel="noopener noreferrer">View on GitHub</a>`;
  const fl = document.getElementById('footLinks');
  if (fl) fl.innerHTML = `${a} · <a href="#/how/install">Run it on your computer</a>`;
  document
    .querySelector('.top .nav')
    ?.insertAdjacentHTML('beforeend', `<a class="gh-link" href="${esc(REPO_URL)}" target="_blank" rel="noopener noreferrer">GitHub</a>`);
}
if (REPO_URL)
  document.querySelectorAll('a.dealers-doc').forEach((a) => {
    a.href = REPO_URL.replace(/\/$/, '') + '/blob/main/docs/DEALERS.md';
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
  });

export {
  pal,
  palIn,
  palList,
  palItems,
  palSel,
  commands,
  renderPal,
  openPal,
  closePal,
  help,
  helpReturn,
  openHelp,
  closeHelp,
  gPending,
  lastTyped,
  keysOn,
  setKeys,
  coarse,
};
