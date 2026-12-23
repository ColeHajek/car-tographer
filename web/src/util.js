// Leaflet is only needed on the run and results views, so it loads on demand (the landing page stays light).
let L,
  baseMap,
  centerFor,
  okCoord,
  spread,
  drawArea,
  mapsReady = null;
// a failed chunk load is not cached, so Retry can try again
const loadMaps = () =>
  (mapsReady ||= import('./maps.js')
    .then((m) => ({ L, baseMap, centerFor, okCoord, spread, drawArea } = m))
    .catch((e) => {
      mapsReady = null;
      throw e;
    }));
// Shared keyword parser from the engine (pure ES module; imported, not forked).
// Guided intake, true-cost math and row validation from the engine (browser-safe ES modules; imported, not forked).

/* ---------------- utilities ---------------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const usd = (n, d = 0) =>
  n == null || isNaN(n) ? '–' : '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
// The difference between two dollar amounts as shown (each rounded first), so "$333 vs $330" never reads "$4 more".
const usdDiff = (a, b) => usd(Math.round(a) - Math.round(b));
const pct = (n) =>
  (n * 100)
    .toFixed((n * 100) % 1 ? 3 : 0)
    .replace(/0+$/, '')
    .replace(/\.$/, '') + '%';
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const DATA = './data/';
const MODES = { lease: 'Lease', new: 'New', used: 'Used', any: 'Lease or buy' };
const BD_KEYS = [
  ['payments', 'Payments', 'All the monthly payments over the term'],
  ['due_at_signing', 'Due at signing', 'Cash you hand over on day one'],
  ['tax', 'Sales tax', 'Tax on payments and on the amount due at signing'],
  ['fees', 'Fees', 'Acquisition, doc and disposition fees not in the ad price'],
  ['registration', 'Registration', 'DMV registration for each year you have the car'],
  ['mileage_penalty', 'Mileage penalty', 'Expected over-mileage charge if you drive more than the lease allows'],
];

/* ---------------- plain-English glossary ("What's this?" on tap, click or focus) ---------------- */
const ALL_IN = 'All-in = payments + money down + taxes + fees + registration, spread per month. Excludes insurance, gas and maintenance.';
const GLOSS = {
  'all-in': ALL_IN,
  'due at signing':
    'The cash you hand over on the day you sign. Usually the first payment plus a down payment and some fees; it is not the same as a down payment alone.',
  'acquisition fee':
    "A lender's fee for setting up a lease, often $595-$1,095. Ads often leave it out; it is paid up front or added to the payments.",
  'present value':
    "What a stream of payments is worth in today's money. Money you pay later counts a little less (here 5% a year), so a deal with more paid up front is compared fairly with one paid monthly.",
  "today's money": "What a stream of payments is worth in today's money. Money you pay later counts a little less (here 5% a year).",
  'money factor': 'Lease interest rate written as a small decimal; × 2400 ≈ APR. 0.00125 ≈ 3% APR.',
  residual:
    "What the car is expected to be worth at the end of the lease. The lease payments cover the drop from today's price to the residual, plus interest.",
  loyalty:
    'A discount only for people whose household already owns or leases the same brand. The dealer checks it (usually your registration).',
  'disposition fee': 'A fee charged when you hand a leased car back at the end, often $350-$500.',
  msrp: "The maker's suggested retail price (the sticker price).",
};
const GL_RE = new RegExp(
  `\\b(${Object.keys(GLOSS)
    .map((k) => k.replace(/[.*+?^${}()|[\]\\']/g, '\\$&'))
    .join('|')})\\b`,
  'gi',
);
const gl = (label, term = label) => {
  const t = GLOSS[term.toLowerCase()];
  return t ? `<span class="gl" role="button" tabindex="0" aria-expanded="false" data-tip="${esc(t)}">${label}</span>` : label;
};
// Escape a sentence and mark the first use of each glossary term in it
function glossify(text) {
  const seen = new Set();
  return esc(text).replace(GL_RE, (m) => {
    const k = m.toLowerCase();
    if (seen.has(k)) return m;
    seen.add(k);
    return gl(m, k);
  });
}
const S = {
  searches: [],
  search: null,
  offers: [],
  dealers: [],
  dealerById: {},
  chat: [],
  api: false,
  filters: {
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
  },
  sort: { key: 'rank', dir: 1 },
  sel: 0,
  compare: [],
  form: null,
};
// Storage keys (ct-*)
const KEY = { theme: 'ct-theme', chat: 'ct-chat', compare: 'ct-compare', userOffers: 'ct-user-offers' };
try {
  S.compare = JSON.parse(sessionStorage.getItem(KEY.compare) || '[]');
} catch {}

async function getJSON(f) {
  const r = await fetch(DATA + f);
  if (!r.ok) throw new Error(f + ' ' + r.status);
  return r.json();
}

export {
  L,
  baseMap,
  centerFor,
  okCoord,
  spread,
  drawArea,
  mapsReady,
  loadMaps,
  $,
  $$,
  esc,
  usd,
  usdDiff,
  pct,
  clamp,
  DATA,
  MODES,
  BD_KEYS,
  ALL_IN,
  GLOSS,
  GL_RE,
  gl,
  glossify,
  S,
  KEY,
  getJSON,
};
