import { withinLimits } from './logic.js';
import { DEFAULT_ASSUMPTIONS } from '../../engine/rank/rank.mjs';

import { S, esc, usd } from './util.js';
import { isUser } from './quote.js';
import { userLoyal } from './data.js';

/* ---------------- where a demo search's numbers come from (searches.json data_note) ----------------
   data_note may be a string ("Real, anonymized lease numbers…") or an object {kind: "real"|"fictional", text}. */
function dataInfo(s) {
  const n = s?.data_note;
  const text = typeof n === 'string' ? n : n?.text || '';
  const kind =
    typeof n === 'object' && n?.kind ? n.kind : /\breal\b/i.test(text) && !/\bfully fictional\b/i.test(text) ? 'real' : 'fictional';
  return kind === 'real'
    ? {
        real: true,
        text,
        tag: 'Real numbers, fictional dealers',
        long: 'Example built from real advertised numbers, with fictional dealer names',
        tip: 'An example built from real advertised offers. Dealer names and locations are fictional, and it was not a live run of the tool.',
      }
    : {
        real: false,
        text,
        tag: 'Simulated example',
        long: 'Simulated example (fictional dealers and prices)',
        tip: 'A simulated example: the dealers, prices and fine print are invented to show how Car-tographer works. It was not a real run.',
      };
}
// the full honesty label (simulated vs built from real ads)
const dataLong = (s) => dataInfo(s).long || dataInfo(s).tag;
const dataTag = (s) => {
  const d = dataInfo(s);
  return `<span class="data-tag ${d.real ? 'real' : ''}" data-tip="${esc(d.tip)}">${esc(d.tag)}</span>`;
};
const dataNoteLine = (s) => {
  if (!s || s._live) return '';
  const d = dataInfo(s);
  return `<p class="data-note"><span class="data-tag ${d.real ? 'real' : ''}" data-tip="${esc(d.tip)}">${esc(dataLong(s))}</span>${d.text ? ` <span>${esc(d.text)}</span>` : ''}</p>`;
};

/* ---------------- derived offer helpers ---------------- */
const vName = (o) => [o.vehicle.year, o.vehicle.make, o.vehicle.model].filter((x) => x != null && x !== '').join(' ');
const model = (o) => `${o.vehicle.make} ${o.vehicle.model}`;
const trimKey = (o) => `${o.vehicle.model} ${o.vehicle.trim}`;
const advertised = (o) => o.price.monthly ?? null;
// Purchases (new/used): the out-the-door price (sale price + sales tax + fees) and the financed payment lead.
// The ad may or may not count the first monthly payment inside "due at signing"
const firstPay = (o) => {
  const f = o.price?.first_payment_included ?? o.flags?.first_payment_included;
  return f === false
    ? '1st payment counted separately: the ad says it is not in the amount due at signing.'
    : f == null || f === 'unknown'
      ? o.price?.first_payment_included === undefined && o.flags?.first_payment_included === undefined
        ? ''
        : "1st payment counted separately: the ad doesn't say."
      : '';
};
const usd2 = (x) => '$' + (+x).toFixed(2);
const otd = (o) =>
  o.true_cost?.out_the_door ??
  (o.price.sale_price != null ? o.price.sale_price + (o.true_cost?.breakdown?.tax || 0) + (o.true_cost?.breakdown?.fees || 0) : null);
// With the shopper's own financing (own bank / credit union at an APR they gave): the loan payment for this car
const myLoan = (o) => {
  const f = S.it?.search?.financing;
  if (o.mode === 'lease' || f?.type !== 'own_bank' || !f.apr || o.price.sale_price == null) return null;
  const n = o.price.term_months || 60,
    P = Math.max(0, (otd(o) ?? o.price.sale_price) - (o.price.due_at_signing || 0)),
    r = f.apr / 100 / 12;
  return { apr: f.apr, n, pay: r ? (P * r) / (1 - Math.pow(1 + r, -n)) : P / n };
};
// true_cost.alternative (engine): the other way to pay, e.g. your own loan vs dealer financing
const altLine = (o) => {
  const x = o.true_cost?.alternative;
  if (!x || x.monthly_all_in == null) return '';
  return `With ${esc(x.label || 'the alternative')}${x.apr != null ? ` (${x.apr}%)` : ''}: ${usd(x.monthly_all_in)}/mo all-in${x.monthly != null ? ` · ${usd(x.monthly)}/mo payment` : ''}`;
};
const financed = (o) =>
  o.price.apr != null && o.price.monthly != null
    ? `${usd(o.price.monthly)}/mo · ${o.price.apr}% · ${o.price.term_months ?? '?'} mo`
    : o.price.sale_price != null
      ? 'cash price'
      : '–';
const trueMo = (o) => o.true_cost.monthly_all_in;
const hidden = (o) => (advertised(o) != null ? trueMo(o) - advertised(o) : null);
const dealerOf = (o) => S.dealerById[o.dealer_id] || { name: o.dealer_name || 'Unknown dealer', city: isUser(o) ? 'added by you' : '' };
const OWN_MONTHS = DEFAULT_ASSUMPTIONS.ownership_months || 60; // purchases: true cost is spread over this many months
const term = (o) => o.price.term_months || (o.mode === 'lease' ? null : OWN_MONTHS);

function badgesFor(o, max = 9) {
  const f = o.flags || {},
    b = [];
  if (f.single_vin) b.push(['warn', '1 car', 'Only one car (one VIN) is available at this price']);
  if (f.loyalty_required)
    b.push(
      userLoyal()
        ? [
            'note',
            'Loyalty: you said you qualify',
            'Your household owns or leases this brand, so this price should apply; the dealer will check',
          ]
        : [
            'warn',
            'Loyalty: if you qualify',
            'Only if your household already owns or leases this brand. Ranked after offers anyone can get.',
          ],
    );
  if (f.addons_required) b.push(['crit', 'Forced add-ons', 'Dealer requires paid add-ons on top of the price']);
  if (f.in_transit) b.push(['note', 'In transit', 'The car is not on the lot yet']);
  if (f.credit_union_lender) b.push(['note', 'Credit union', 'Financing is through a specific credit union you must join']);
  if (f.stale || o.verified?.status === 'gone') b.push(['crit', 'Gone?', 'The offer was not on the dealer page at last check']);
  if (o.verified?.status === 'changed') b.push(['note', 'Changed', 'The dealer changed this offer since the first read']);
  return b
    .slice(0, max)
    .map(([c, t, tip]) => `<span class="badge ${c}" data-tip="${esc(tip)}">${c === 'warn' || c === 'crit' ? '!' : 'i'} ${esc(t)}</span>`)
    .join('');
}
function catchCell(o) {
  const b = badgesFor(o, 2),
    n = (o.catches || []).length;
  if (!b && !n) return '<span class="faint">none found</span>';
  return b + (n ? `<span class="badge" data-tip="${esc(o.catches.join(' · '))}">${n} catch${n > 1 ? 'es' : ''}</span>` : '');
}
// A real search run by the local engine (not a recorded demo search, not a dry run).
const realRun = () => !!(S.api && S.search?._live && !S.search?.run?.dry_run);
function verifiedBadge(o) {
  const v = o.verified || {};
  const ct = v.checked_at ? new Date(v.checked_at) : null;
  const when = ct ? ct.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'unknown time';
  // Status as recorded when the offer was read. There is no separate re-check step, so nothing here claims one.
  const map = {
    live: ['good', '✓ Seen on the dealer site', 'Listed on the dealer page when this was read'],
    new: ['good', '✓ Seen on the dealer site', 'Read from the dealer page in this search'],
    changed: ['note', '~ Changed', 'Price or terms differed between two reads'],
    gone: ['crit', '✗ Gone', 'No longer listed on the dealer page when this was read'],
    unverified: ['', '? Unconfirmed', 'Could not be confirmed on the dealer page'],
    user_added: ['note', '✎ Added by you', 'You added this from a quote or listing you found. Car-tographer did not visit that site.'],
  };
  let [c, t, tip] = map[v.status] || map.unverified;
  // Only a real local run read real dealer pages. Recorded demo searches and dry runs say "Demo data" instead.
  if (!realRun() && v.status !== 'user_added') {
    c = '';
    t = 'Demo data';
    tip = 'Demo data, not read from a live dealer page. Example status: ' + tip.charAt(0).toLowerCase() + tip.slice(1);
  }
  return `<span class="badge ${c}" data-tip="${esc(tip)} · checked ${esc(when)}">${t}</span>`;
}

function filtered(F = S.filters) {
  const q = F.q.trim().toLowerCase();
  let list = S.offers.filter((o) => {
    if (isUser(o)) return true; // quotes the user added always stay visible
    if (F.models.size && !F.models.has(model(o))) return false;
    if (F.trim && trimKey(o) !== F.trim) return false;
    if (F.hideLoyalty && o.flags?.loyalty_required) return false;
    if (F.hideSingle && o.flags?.single_vin) return false;
    if (!F.showGone && o.rank == null && !isUser(o)) return false;
    if (!withinLimits(o, F, trueMo(o), otd(o))) return false; // the shopper's own limits (logic.js)
    if (F.dealer && o.dealer_id !== F.dealer) return false;
    if (F.hybrid && !o.vehicle.hybrid) return false;
    if (F.modes?.size && !F.modes.has(o.mode)) return false;
    if (F.inArea !== false && S.areaInside?.id === S.search?.id && o.dealer_id && !S.areaInside.set.has(o.dealer_id)) return false;
    if (q) {
      const hay = `${vName(o)} ${o.vehicle.trim} ${dealerOf(o).name} ${dealerOf(o).city} ${(o.catches || []).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  const k = S.sort.key,
    d = S.sort.dir;
  const val =
    {
      rank: (o) => o.rank ?? (isUser(o) ? (o._rankIf ?? 1e9) - 0.5 : 1e9),
      true: trueMo,
      adv: (o) => (o.mode === 'lease' ? advertised(o) : otd(o)) ?? o.price.sale_price ?? 1e9,
      due: (o) => o.price.due_at_signing ?? 0,
      hidden: (o) => hidden(o) ?? 0,
      vehicle: (o) => vName(o) + o.vehicle.trim,
      dealer: (o) => dealerOf(o).name,
      term: (o) => term(o) ?? 0,
      catches: (o) => (o.catches || []).length,
      miles: (o) => o.vehicle.mileage ?? 0,
    }[k] || trueMo;
  return list.sort((a, b) => {
    const x = val(a),
      y = val(b);
    return (x < y ? -1 : x > y ? 1 : 0) * d || trueMo(a) - trueMo(b);
  });
}

export {
  dataInfo,
  dataLong,
  dataTag,
  dataNoteLine,
  vName,
  model,
  trimKey,
  advertised,
  firstPay,
  usd2,
  otd,
  myLoan,
  altLine,
  financed,
  trueMo,
  hidden,
  dealerOf,
  OWN_MONTHS,
  term,
  badgesFor,
  catchCell,
  realRun,
  verifiedBadge,
  filtered,
};
