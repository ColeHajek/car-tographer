import { filtered } from './offers.js';
import { rankIfAdded as placeQuote } from './logic.js';
import { DEFAULT_ASSUMPTIONS } from '../../engine/rank/rank.mjs';
import { offerFromRow } from '../../engine/rank/rank.mjs';
import { parseQuery } from '../../engine/lib/parse-rules.mjs';
import { validateRows } from '../../engine/lib/schema.mjs';
import { $, $$, KEY, S, esc } from './util.js';
import { trueMo } from './offers.js';

import { reprice } from './data.js';
import { renderResults } from './results.js';

/* ---------------- "Add a quote or listing you found" ----------------
   The user visits any site themselves and brings back text, a saved file or the numbers. Car-tographer never fetches
   any URL in it. Locally: POST /api/import. Hosted demo: typed numbers are priced in the browser with the engine's
   own math (rank.mjs); pasted text / saved .txt/.html are read here only to pre-fill that form. Kept in this tab only. */
const UO_KEY = KEY.userOffers;
function userOffersFor(id) {
  try {
    return JSON.parse(sessionStorage.getItem(UO_KEY) || '{}')[id] || [];
  } catch {
    return [];
  }
}
function saveUserOffers(id, list) {
  try {
    const all = JSON.parse(sessionStorage.getItem(UO_KEY) || '{}');
    all[id] = list;
    sessionStorage.setItem(UO_KEY, JSON.stringify(all));
  } catch {}
}
const isUser = (o) => o.source === 'user_added' || o.verified?.status === 'user_added';
function rankIfAdded(o) {
  const ranked = S.offers.filter((x) => x.rank != null && !isUser(x));
  return { rank: placeQuote(ranked, trueMo(o), trueMo), of: ranked.length + 1 };
}
function mergeUserOffers() {
  if (!S.search) return;
  const mine = userOffersFor(S.search.id).filter((u) => !S.offers.some((o) => o.id === u.id));
  mine.forEach((u) => {
    u._rankIf = rankIfAdded(u).rank; // always recomputed: a stored rank can be stale (or from an older rule)
  });
  S.offers.push(...mine);
}
function quoteAssumptions() {
  const a = S.search?.assumptions || {};
  return {
    ...DEFAULT_ASSUMPTIONS,
    tax_rate: a.tax_rate ?? DEFAULT_ASSUMPTIONS.tax_rate,
    miles_per_year: a.miles_per_year ?? DEFAULT_ASSUMPTIONS.miles_per_year,
    registration_first_year: a.registration_first_year ?? DEFAULT_ASSUMPTIONS.registration_first_year,
    registration_renewal: a.registration_renewal ?? DEFAULT_ASSUMPTIONS.registration_renewal,
    discount_rate: a.discount_rate ?? DEFAULT_ASSUMPTIONS.discount_rate,
  };
}
// Pull obvious numbers out of pasted text so the user only has to confirm them (no AI, no network).
function extractQuote(text) {
  const t = String(text).replace(/\s+/g, ' '),
    n = (x) => (x == null ? '' : String(x).replace(/,/g, ''));
  const m = (re) => t.match(re)?.[1];
  const it = parseQuery(t).items?.[0] || {};
  let miles = m(/([\d,]{4,6})\s*(?:mi|miles)\s*(?:\/|per|a)\s*(?:yr|year)/i);
  const k = m(/(\d{1,2}(?:\.\d)?)\s*k\s*(?:mi|miles)/i);
  if (!miles && k) miles = Math.round(+k * 1000);
  return {
    make: it.make || '',
    model: it.model || '',
    trim: it.trim || '',
    year: m(/\b(20[2-3]\d)\b/) || '',
    monthly: n(m(/\$\s?([\d,]+(?:\.\d{2})?)\s*(?:\/\s*mo|\/\s*month|per month|a month|\s*mo\b)/i)),
    due_at_signing: n(m(/\$\s?([\d,]+)\s*(?:due at signing|due|at signing|down)/i) || m(/due at signing[:\s]*\$\s?([\d,]+)/i)),
    term_months: m(/\b(\d{2})\s*(?:-|\s)?(?:months?|mos?)\b(?!\s*\/)/i) || '',
    miles_per_year: n(miles),
    msrp: n(m(/MSRP[:\s]*\$?\s?([\d,]+)/i)),
    sale_price: n(m(/(?:sale price|price|selling price)[:\s]*\$\s?([\d,]{4,})/i)),
    apr: m(/([\d.]+)\s*%\s*APR/i) || '',
    acquisition_fee: n(m(/acquisition fee[:\s]*\$\s?([\d,]+)/i) || m(/\$\s?([\d,]+)\s*acquisition fee/i)),
    dealer_name: '',
    fine_print: String(text).slice(0, 600),
  };
}
// The row validator speaks in field keys ("monthly must be a plain number, got -50"); say it in the form's words.
const FIELD_LABEL = {
  dealer_name: 'Dealer',
  year: 'Year',
  make: 'Make',
  model: 'Model',
  trim: 'Trim',
  monthly: 'Monthly payment',
  due_at_signing: 'Due at signing',
  term_months: 'Term',
  finance_term_months: 'Loan term',
  miles_per_year: 'Miles per year',
  sale_price: 'Price',
  apr: 'APR',
  msrp: 'MSRP',
  acquisition_fee: 'Acquisition fee',
  doc_fee: 'Doc fee',
  fine_print: 'Fine print',
};
function plainError(e) {
  const label = (k) => FIELD_LABEL[k] || k.replace(/_/g, ' ');
  let m;
  if ((m = /^(\w+) must be a plain number, got (.*)$/.exec(e)))
    return /^"?-/.test(m[2]) ? `${label(m[1])} can't be negative.` : `${label(m[1])}: enter just the number, like 249 (no $ or letters).`;
  if ((m = /^(\w+) must be a whole number$/.exec(e))) return `${label(m[1])}: use a whole number.`;
  if ((m = /^(\w+) required for (\w+)$/.exec(e))) return `${label(m[1])} is needed for ${m[2] === 'lease' ? 'a lease' : 'this deal'}.`;
  if ((m = /^(\w+) is longer than (\d+) chars/.exec(e))) return `${label(m[1])} is too long (${m[2]} characters at most).`;
  if (/offers need sale_price, or monthly together with apr/.test(e))
    return 'Add the price, or the monthly payment together with the APR and the loan term.';
  return e.replace(/\b([a-z]+(?:_[a-z]+)+)\b/g, (k) => label(k));
}
function quoteForm(p = {}) {
  const mode = S.search?.mode || 'lease',
    lease = mode === 'lease';
  const f = (k, label, ph = '', type = 'text') =>
    `<div><label class="hint" for="q-${k}">${label}</label><input class="input ${type === 'num' ? 'mono' : ''}" id="q-${k}" data-qf="${k}" ${type === 'num' ? 'inputmode="decimal"' : ''} value="${esc(p[k] ?? '')}" placeholder="${ph ? 'e.g. ' + esc(ph) : ''}"/></div>`;
  return `<div class="q-grid">
      ${f('dealer_name', 'Where you found it (dealer)', "the dealer's name")}${f('year', 'Year', '2026', 'num')}${f('make', 'Make', 'Honda')}${f('model', 'Model', 'Civic')}${f('trim', 'Trim', 'Sport')}
      ${
        lease
          ? f('monthly', 'Monthly payment ($)', '249', 'num') +
            f('due_at_signing', 'Due at signing ($)', '2999', 'num') +
            f('term_months', 'Term (months)', '36', 'num') +
            f('miles_per_year', 'Miles per year', '10000', 'num')
          : f('sale_price', 'Price ($)', '28500', 'num') +
            f('apr', 'APR %', '', 'num') +
            f('monthly', 'Monthly, if financing ($)', '', 'num') +
            f('due_at_signing', 'Down payment ($)', '', 'num')
      }
      ${f('msrp', 'MSRP ($)', '', 'num')}${f('acquisition_fee', lease ? 'Acquisition fee ($, if shown)' : 'Doc fee ($, if shown)', '', 'num')}
    </div>
    <label class="hint" for="q-fine_print">Fine print or notes (optional)</label><textarea class="input" id="q-fine_print" data-qf="fine_print" rows="3">${esc(p.fine_print || '')}</textarea>`;
}
function openQuote(tab = 'type', prefill = null, note = '') {
  const host = $('#drawerHost');
  if (!host) return;
  const prev = document.activeElement;
  host.innerHTML = `<div class="drawer-bg" id="qBg"></div>
  <aside class="drawer" role="dialog" aria-modal="true" aria-labelledby="qTitle">
    <div class="drawer-h"><div style="flex:1"><div class="eyebrow">Add a quote or listing you found</div><h2 id="qTitle" style="margin:0">Rank a deal you found yourself</h2>
      <div class="hint">Car-tographer never visits that site. It only reads what you paste, upload or type here${S.api ? ', on this computer' : ', in this browser tab'}.</div></div>
      <button class="icon-btn" id="qClose" aria-label="Close">&times;</button></div>
    <div class="drawer-b">
      <div class="seg" role="tablist" aria-label="How to add it">${[
        ['paste', 'Paste text'],
        ['file', S.api ? 'Upload a saved page or PDF' : 'Upload a saved page'],
        ['type', 'Type the numbers'],
      ]
        .map(
          ([k, l]) =>
            `<button type="button" role="tab" data-qtab="${k}" aria-selected="${tab === k}" aria-pressed="${tab === k}">${l}</button>`,
        )
        .join('')}</div>
      ${note ? `<div class="notice">${note}</div>` : ''}
      <div class="notice" id="qErr" role="alert" hidden></div>
      ${
        tab === 'paste'
          ? `<label class="hint" for="qText">Paste the listing or quote text you copied</label><textarea class="input" id="qText" rows="8" placeholder="e.g. 2026 Civic Sport lease $249/mo, $2,999 due at signing, 36 months, 10,000 mi/yr. Excludes tax, title, $650 acquisition fee…">${esc(S.qPaste || '')}</textarea>
          <div class="row ask-go"><button class="btn primary" id="qRead">${S.api ? 'Read it with your AI' : 'Pull out the numbers'}</button><span class="hint">${S.api ? 'Your AI reads only this text.' : 'Hosted demo: no AI here, so I pick out the obvious numbers and you check them.'}</span></div>`
          : tab === 'file'
            ? `<label class="hint" for="qFile">${S.api ? 'A saved web page (.html), a PDF or a screenshot (PNG/JPG), up to 8 MB' : 'A saved web page (.html) or text file. PDFs and screenshots need the local engine.'}</label>
          <input type="file" class="input" id="qFile" accept="${S.api ? '.html,.htm,.txt,.pdf,.png,.jpg,.jpeg' : '.html,.htm,.txt'}"/>
          <div class="row ask-go"><button class="btn primary" id="qUp">${S.api ? 'Read the file' : 'Pull out the numbers'}</button></div>`
            : `${quoteForm(prefill || {})}<div class="row ask-go"><button class="btn primary" id="qAdd">Add and rank it</button><span class="hint">Priced with the same true-cost math as every other offer.</span></div>`
      }
    </div></aside>`;
  const close = () => {
    host.innerHTML = '';
    S.closeDetail = null;
    prev?.focus?.();
  };
  S.closeDetail = close;
  $('#qClose').onclick = close;
  $('#qBg').onclick = close;
  // Keyboard: start on the selected tab and keep Tab inside the panel while it is open
  const qd = host.querySelector('.drawer');
  qd.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const f = $$('a[href],button:not([disabled]),input,select,textarea', qd).filter((x) => x.offsetParent);
    if (!f.length) return;
    if (e.shiftKey && document.activeElement === f[0]) {
      e.preventDefault();
      f.at(-1).focus();
    } else if (!e.shiftKey && document.activeElement === f.at(-1)) {
      e.preventDefault();
      f[0].focus();
    }
  });
  (qd.querySelector('textarea, [data-qf="dealer_name"], #qFile') || qd.querySelector('[data-qtab][aria-selected="true"]'))?.focus();
  // Keep what was typed when switching tabs (pasted text and any typed numbers)
  $$('[data-qtab]').forEach(
    (b) =>
      (b.onclick = () => {
        if ($('#qText')) S.qPaste = $('#qText').value;
        const draft = { ...(prefill || {}) };
        let typed = false;
        $$('[data-qf]').forEach((e) => {
          draft[e.dataset.qf] = e.value;
          typed = true;
        });
        openQuote(b.dataset.qtab, typed ? draft : prefill);
      }),
  );
  const err = (h) => {
    const e = $('#qErr');
    e.innerHTML = h;
    e.hidden = !h;
  };
  if ($('#qRead'))
    $('#qRead').onclick = async () => {
      const text = $('#qText').value.trim();
      if (!text) return err('Paste some text first.');
      if (!S.api)
        return openQuote('type', extractQuote(text), 'I pulled out the numbers I could find. Check them, fill any gaps, then add.');
      await importToEngine({ text }, err);
    };
  if ($('#qUp'))
    $('#qUp').onclick = async () => {
      const file = $('#qFile').files?.[0];
      if (!file) return err('Choose a file first.');
      if (file.size > 8 * 1024 * 1024) return err('That file is over 8 MB.');
      if (!S.api) {
        if (!/\.(html?|txt)$/i.test(file.name))
          return err(
            'In the hosted demo only saved web pages (.html) and text files can be read. Run Car-tographer locally to read PDFs and screenshots.',
          );
        const raw = await file.text();
        const text = /\.html?$/i.test(file.name) ? new DOMParser().parseFromString(raw, 'text/html').body?.textContent || '' : raw;
        return openQuote('type', extractQuote(text), `Read ${esc(file.name)} in this browser. Check the numbers, then add.`);
      }
      const buf = new Uint8Array(await file.arrayBuffer());
      let bin = '';
      for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      const mime =
        file.type ||
        {
          pdf: 'application/pdf',
          html: 'text/html',
          htm: 'text/html',
          png: 'image/png',
          jpg: 'image/jpeg',
          jpeg: 'image/jpeg',
          txt: 'text/plain',
        }[file.name.split('.').pop().toLowerCase()] ||
        'application/octet-stream';
      await importToEngine({ file: { name: file.name, mime, data_base64: btoa(bin) } }, err);
    };
  if ($('#qAdd'))
    $('#qAdd').onclick = async () => {
      const v = {};
      $$('[data-qf]').forEach((e) => (v[e.dataset.qf] = e.value.trim()));
      const N = (x) => (x === '' || x == null ? undefined : Number(String(x).replace(/[$,]/g, '')));
      const row = {
        source: 'user_added',
        status: 'OFFER',
        dealer_id: 'user-added',
        dealer_name: v.dealer_name || 'Added by you',
        mode: S.search?.mode || 'lease',
        make: v.make,
        model: v.model,
        trim: v.trim || undefined,
        year: N(v.year),
        msrp: N(v.msrp),
        monthly: N(v.monthly),
        due_at_signing: N(v.due_at_signing),
        term_months: N(v.term_months),
        miles_per_year: N(v.miles_per_year),
        sale_price: N(v.sale_price),
        apr: N(v.apr),
        fine_print: v.fine_print || undefined,
        price_source: undefined,
      };
      if (S.search?.mode === 'lease') row.acquisition_fee = N(v.acquisition_fee);
      else row.doc_fee = N(v.acquisition_fee);
      Object.keys(row).forEach((k) => row[k] === undefined && delete row[k]);
      if (!row.make || !row.model) return err('Add at least the make and model.');
      if (row.mode === 'lease' && !(row.monthly && row.term_months && row.due_at_signing != null))
        return err('A lease needs the monthly payment, the amount due at signing (0 is fine) and the term.');
      if (row.mode !== 'lease' && !(row.sale_price || row.monthly)) return err('Add the price (or the monthly payment if financing).');
      if (S.api) return importToEngine({ rows: [row] }, err, () => priceLocally(row, err, close));
      priceLocally(row, err, close);
    };
}
function priceLocally(row, err, close) {
  {
    // Same validator and required set as /api/import for user-added rows (source: "user_added").
    const errors = validateRows([row]).errors || [];
    if (errors?.length)
      return err(
        'Please check: <ul>' +
          // one message per field: a bad number also makes the field "missing", so drop that second message
          [...new Set(errors.map((e) => e.replace(/^row 0 \([^)]*\):\s*/, '')))]
            .filter((e, _i, all) => !(/ required for /.test(e) && all.some((x) => x.startsWith(e.split(' ')[0] + ' must be'))))
            .map((e) => `<li>${esc(plainError(e))}</li>`)
            .join('') +
          '</ul>',
      );
    const offer = offerFromRow(row, quoteAssumptions(), { id: 'u-' + Date.now().toString(36), source: 'user_added' });
    addUserOffers([{ ...offer, dealer_id: 'user-added', dealer_name: row.dealer_name }], close);
  }
}
async function importToEngine(payload, err, fallback) {
  const btn = $('#qRead, #qUp, #qAdd');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Reading…';
  }
  try {
    const r = await fetch('/api/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, search_id: S.search?.id, mode: S.search?.mode }),
    });
    const j = await r.json().catch(() => ({}));
    if (r.status === 404 || r.status === 405)
      return fallback ? fallback() : err('This engine version cannot read pasted text or files yet. Use "Type the numbers".');
    if (r.status === 422)
      return err(
        `${esc(j.error || 'Nothing usable came out of that.')}${j.problems?.length ? '<ul>' + j.problems.map((p) => `<li>${esc(p)}</li>`).join('') + '</ul>' : ''} You can also type the numbers instead.`,
      );
    if (!r.ok && payload.text && /model/i.test(j.error || ''))
      return openQuote(
        'type',
        extractQuote(payload.text),
        esc(j.error) + '. I pulled out the numbers I could find instead; check them, then add.',
      );
    if (!r.ok) return err(esc(j.error || 'The engine answered HTTP ' + r.status + '.'));
    const ranks = Object.fromEntries((j.rank_if_added || []).map((x) => [x.id, x.rank]));
    const offers = (j.offers || []).map((o) => ({ ...o, source: 'user_added', _rankIf: ranks[o.id] }));
    if (!offers.length) return err('No offer came out of that. Try "Type the numbers".');
    if (j.warnings?.length) offers[0]._warnings = j.warnings;
    addUserOffers(offers, () => {
      $('#drawerHost').innerHTML = '';
    });
  } catch (e) {
    err('Could not reach the local engine: ' + esc(e.message));
  } finally {
    if (btn) {
      btn.disabled = false;
    }
  }
}
function addUserOffers(offers, done) {
  S.qPaste = ''; // the quote is in; clear the saved paste draft
  offers.forEach((o) => {
    if (!o._rankIf) o._rankIf = rankIfAdded(o).rank;
  });
  S.offers.push(...offers);
  saveUserOffers(S.search.id, [...userOffersFor(S.search.id), ...offers]);
  if (S.search._repriced) {
    S.repriced = '__again';
    reprice();
  } // price the new quote with the shopper's answers too
  done?.();
  S.justAdded = offers[0].id;
  // make sure the new row is on the page (rows show 25 at a time)
  const at = filtered().findIndex((o) => o.id === offers[0].id);
  if (at >= (S.rowsShown || 25)) S.rowsShown = at + 5;
  renderResults();
  const tr = document.querySelector(`tr[data-id="${offers[0].id}"]`);
  tr?.scrollIntoView({ block: 'center' });
  (tr?.querySelector('.row-link') || $('.res-head .notice'))?.focus?.();
}
function removeUserOffer(id) {
  S.offers = S.offers.filter((o) => o.id !== id);
  saveUserOffers(
    S.search.id,
    userOffersFor(S.search.id).filter((o) => o.id !== id),
  );
}

export {
  UO_KEY,
  userOffersFor,
  saveUserOffers,
  isUser,
  rankIfAdded,
  mergeUserOffers,
  quoteAssumptions,
  extractQuote,
  quoteForm,
  openQuote,
  priceLocally,
  importToEngine,
  addUserOffers,
  removeUserOffer,
};
