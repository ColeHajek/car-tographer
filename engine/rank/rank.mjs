// Ranking: turn validated rows (lib/schema.mjs) into offers (the results format in docs/API.md), ranked by true monthly cost.
// Generalized cost model:
//   - tax rate, registration, miles/yr, discount rate are user inputs (assumptions), not constants;
//   - fee treatment comes from explicit row fields (acquisition_fee_in_das etc.), not regex on fine print;
//   - lease, cash purchase and financed purchase.
//
// LEASE  flows: signing = customer cash due (+ acquisition fee if not disclosed, + doc fee, + tax on that cash,
//        + first-year registration unless the DAS already covers tax/registration); monthly payments x (1 + tax)
//        unless they already include tax; registration renewals every 12 months; mileage shortfall penalty at
//        lease end. monthly_all_in = level monthly payment with the same present value (annuity-due, PV at the
//        discount rate) over the term, so cash up front costs a bit more than the same cash later.
// BUY    (v1) price + tax + doc fee + required add-ons + registration, plus loan payments if financed,
//        spread over the loan term if financed, else over ownership_months (60). Resale is NOT subtracted in v1;
//        set subtract_resale: true to subtract an estimated resale value at the end of that period.
// total  = present value of all flows; the breakdown is nominal, so it does not sum to total.

export const DEFAULT_ASSUMPTIONS = {
  tax_rate: 0.0725,              // user must set their own; this is only a placeholder
  miles_per_year: 10000,
  registration_first_year: 450,
  registration_renewal: 300,
  discount_rate: 0.05,
  acquisition_fee_default: 650,  // added up front only when the offer does not say where it is
  doc_fee_default: 85,
  excess_mile_fee_default: 0.25,
  ownership_months: 60,           // cash purchases: spread over this many months
  subtract_resale: false,         // v1: off; estimate uses depreciation_per_year below
  depreciation_per_year: { new: 0.15, used: 0.12 },
  eligible_for: [],              // e.g. ["loyalty", "military"]; offers needing anything else rank after open-to-all offers
  credit_tier: null,             // "800+" | "740-799" | "680-739" | "below_680" | "skip": flags offers that assume top-tier credit
  money_down: null,              // "minimum" | "some" | "any": flags offers needing a lot of cash up front
  max_due: null,                 // the shopper's max due at signing, if given
  today: null,                   // "YYYY-MM-DD"; defaults to the real date
};

const r2 = (x) => Math.round(x * 100) / 100;

/** Thrown when an offer lacks what the cost model needs. Validated rows (lib/schema.mjs) never hit this. */
export class UnpricedOfferError extends Error {}
const isNum = (x) => typeof x === "number" && Number.isFinite(x);
function assertPriced(c, what) {
  if (!isNum(c.monthly_all_in) || !isNum(c.total)) throw new UnpricedOfferError(`cannot price this ${what}: ${c.why ?? "a number the cost model needs is missing"}`);
  for (const [k, v] of Object.entries(c.breakdown)) if (!isNum(v)) throw new UnpricedOfferError(`cannot price this ${what}: breakdown.${k} is not a number`);
  delete c.why;
  return c;
}

export function pv(flows, rate) {
  const r = rate / 12;
  return flows.reduce((s, [t, a]) => s + a / (1 + r) ** t, 0);
}

export function pvLevelMonthly(flows, n, rate) {
  const r = rate / 12;
  let ann = 0;
  for (let k = 0; k < n; k++) ann += 1 / (1 + r) ** k;
  return pv(flows, rate) / ann;
}

export function loanPayment(principal, aprPct, n) {
  const r = aprPct / 100 / 12;
  return r === 0 ? principal / n : (principal * r) / (1 - (1 + r) ** -n);
}

function loanBalance(principal, aprPct, n, paid) {
  const r = aprPct / 100 / 12;
  const p = loanPayment(principal, aprPct, n);
  return r === 0 ? principal - p * paid : principal * (1 + r) ** paid - (p * ((1 + r) ** paid - 1)) / r;
}

export function leaseCost(row, a) {
  const notes = [], catches = [];
  const n = row.term_months, m = row.monthly;
  const das = row.customer_cash_due ?? row.due_at_signing ?? 0;
  if (row.customer_cash_due !== undefined && row.due_at_signing !== undefined && row.customer_cash_due < row.due_at_signing)
    catches.push(`Advertised $${fmt(row.due_at_signing)} due includes $${fmt(row.due_at_signing - row.customer_cash_due)} you don't pay; ranked on the $${fmt(row.customer_cash_due)} you do`);
  // the first payment counts inside due at signing only when the ad says so; unstated -> counted separately (conservative)
  const fp = row.das_includes_first_payment;
  const firstIn = fp === "Y";
  const firstKnown = fp === "Y" || fp === "N";
  // a quote the shopper typed: fees they didn't enter stay unknown (not filled with defaults); a catch says to ask
  const typed = row.source === "user_added";
  const acqFee = row.acquisition_fee ?? (typed ? 0 : a.acquisition_fee_default);
  const acqAdd = row.acquisition_fee_in_das === "unknown" || row.acquisition_fee_in_das === undefined ? acqFee : 0;
  if (acqAdd) catches.push(`$${fmt(acqAdd)} acquisition fee is not in the advertised numbers`);
  if (typed && row.acquisition_fee == null) catches.push("Acquisition fee not stated; ask the dealer (often several hundred dollars)");
  if (typed && row.doc_fee == null) catches.push("Doc fee not stated; ask the dealer");
  const docAdd = (row.doc_fee ?? (typed ? 0 : a.doc_fee_default)) + (row.other_dealer_fees ?? 0);   // other mandatory dealer fees: paid and taxed like the doc fee
  if (row.other_dealer_fees) catches.push(`$${fmt(Math.round(row.other_dealer_fees))} other dealer fees (filing etc.) are not in the advertised numbers`);
  const addonAdd = row.addons_required === "Y" ? row.addons_amount ?? 0 : 0;   // required add-ons: paid at signing
  const taxRegIn = row.das_includes_tax_and_registration === "Y";
  const monthlyTaxed = row.monthly_includes_tax === "Y";
  const mEff = monthlyTaxed ? m : m * (1 + a.tax_rate);
  const taxUp = monthlyTaxed || taxRegIn ? 0 : (das + acqAdd + docAdd + addonAdd) * a.tax_rate;
  const years = Math.ceil(n / 12);
  const regUp = taxRegIn ? 0 : a.registration_first_year;
  const flows = [[0, das + acqAdd + docAdd + addonAdd + taxUp + regUp]];
  const nPay = firstIn ? n - 1 : n;
  if (a.tax_note) catches.push(a.tax_note);       // e.g. local lease taxes not modelled for this area
  if (!firstKnown && isNum(m) && isNum(das)) catches.push(`Ad doesn't say if the first payment is in the $${fmt(das)} due at signing; counted separately (≈$${fmt(Math.round(mEff))} more than if it is)`);
  for (let k = firstIn ? 1 : 0; k < n; k++) flows.push([k, mEff]);
  for (let y = 1; y < years; y++) flows.push([12 * y, a.registration_renewal]);
  let penalty = 0;
  const miles = row.miles_per_year;
  if (miles && miles < a.miles_per_year) {
    const perMile = row.excess_mile_fee ?? a.excess_mile_fee_default;
    penalty = ((a.miles_per_year - miles) * n) / 12 * perMile;
    flows.push([n, penalty]);
    catches.push(`Only ${fmt(miles)} miles/yr: about $${fmt(penalty)} in overage at lease end at your ${fmt(a.miles_per_year)}`);
    if (row.excess_mile_fee == null) catches.push(`Overage rate not stated; assumed $${a.excess_mile_fee_default.toFixed(2)}/mi`);
  } else if (!miles) notes.push(`mileage not stated, assumed ${a.miles_per_year}`);
  notes.push(`registration: ${years} year${years === 1 ? "" : "s"} of the term, an estimate (${a.registration_label ?? "typical fees"})`);
  const breakdown = {
    payments: Math.round(m * nPay),
    due_at_signing: Math.round(das),
    tax: Math.round((mEff - m) * nPay + taxUp),
    fees: Math.round(acqAdd + docAdd + addonAdd),
    registration: Math.round(regUp + (years - 1) * a.registration_renewal),
    registration_years: taxRegIn ? Math.max(0, years - 1) : years,
    mileage_penalty: Math.round(penalty),
  };
  return assertPriced({ monthly_all_in: r2(pvLevelMonthly(flows, n, a.discount_rate)), total: Math.round(pv(flows, a.discount_rate)), breakdown, notes, catches,
    first_payment_included: firstKnown ? firstIn : null,
    why: "a lease needs monthly, due_at_signing and term_months" }, "lease");
}

/**
 * Purchase true cost. With the shopper's own loan rate (assumptions.own_apr, e.g. a credit union at 6.5%), the offer is
 * also priced with that loan (the offer's term, else own_term or 60 months; the offer's down payment, else 0). The
 * cheaper way is the true cost; the other stays as alternative { label, apr, term_months, monthly, monthly_all_in, total }.
 */
export function purchaseCost(row, a) {
  if (!(a.own_apr > 0) || row.mode === "lease") return purchaseCostCore(row, a);
  const term = row.finance_term_months ?? row.term_months ?? a.own_term ?? 60;
  const own = purchaseCostCore({ ...row, apr: a.own_apr, finance_term_months: term, finance_down: row.finance_down ?? row.due_at_signing ?? 0 }, a);
  own.notes = [...own.notes, `priced with your own loan at ${a.own_apr}% APR for ${term} months`];
  const alt = (c, label, apr, t) => ({ label, apr, term_months: t, monthly: c.monthly ?? null, monthly_all_in: c.monthly_all_in, total: c.total });
  if (row.apr !== undefined) {
    const dealer = purchaseCostCore(row, a);
    const dTerm = row.finance_term_months ?? row.term_months;
    if (dealer.monthly_all_in < own.monthly_all_in)
      return { ...dealer, apr_used: row.apr, notes: [...dealer.notes, `dealer financing at ${row.apr}% is cheaper than your ${a.own_apr}% loan`], alternative: alt(own, "your own loan", a.own_apr, term) };
    return { ...own, apr_used: a.own_apr, alternative: alt(dealer, "dealer financing", row.apr, dTerm) };
  }
  return { ...own, apr_used: a.own_apr };
}
function purchaseCostCore(row, a) {
  const notes = [], catches = [];
  const typedP = row.source === "user_added";
  const doc = (row.doc_fee ?? (typedP ? 0 : a.doc_fee_default)) + (row.other_dealer_fees ?? 0);
  if (typedP && row.doc_fee == null) catches.push("Doc fee not stated; ask the dealer");
  if (row.other_dealer_fees) catches.push(`$${fmt(Math.round(row.other_dealer_fees))} other dealer fees (filing etc.) are not in the advertised numbers`);
  const addons = row.addons_required === "Y" ? row.addons_amount ?? 0 : 0;
  let sale = row.sale_price;
  const term = row.finance_term_months ?? row.term_months;
  const financed = row.apr !== undefined && !!term;
  const down = row.finance_down ?? row.due_at_signing ?? 0;
  if (sale === undefined && row.monthly !== undefined && financed) {
    sale = loanPrincipalFrom(row.monthly, row.apr, term) + down;
    notes.push("price backed out of the advertised payment");
  }
  if (!isNum(sale)) throw new UnpricedOfferError("cannot price this purchase: it needs sale_price, or monthly together with apr and a loan term");
  const H = financed ? term : a.ownership_months;
  const tax = (sale + addons) * a.tax_rate;
  const regYears = Math.ceil(H / 12);
  const flows = [];
  let pmt = null, paymentsTotal = 0;
  if (financed) {
    pmt = loanPayment(Math.max(0, sale + addons - down), row.apr, term);
    flows.push([0, down + tax + doc]);
    for (let k = 1; k <= term; k++) flows.push([k, pmt]);
    paymentsTotal = pmt * term;
    if (term >= 72) catches.push(`${term}-month loan: lower payment, more interest`);
  } else {
    flows.push([0, sale + addons + tax + doc]);
    notes.push(`cash price spread over ${H} months`);
  }
  for (let y = 0; y < regYears; y++) flows.push([12 * y, y === 0 ? a.registration_first_year : a.registration_renewal]);
  let resale = null;
  if (a.subtract_resale) {
    const dep = row.mode === "used" ? a.depreciation_per_year.used : a.depreciation_per_year.new;
    resale = sale * (1 - dep) ** (H / 12);
    flows.push([H, -resale]);
    notes.push(`resale after ${H} months estimated at $${fmt(resale)} (${Math.round(dep * 100)}%/yr depreciation)`);
  }
  if (addons) catches.push(`$${fmt(addons)} of required dealer add-ons`);
  notes.push(`registration: ${regYears} year${regYears === 1 ? "" : "s"} of ownership, an estimate (${a.registration_label ?? "typical fees"}); out the door counts the first year only`);
  if (VALUE_BASED_REGISTRATION.includes(a.registration_state)) catches.push("Registration here depends on the car's value; this is a rough estimate.");
  const breakdown = {
    payments: Math.round(financed ? paymentsTotal : 0),
    due_at_signing: Math.round(financed ? down : sale + addons),
    tax: Math.round(tax),
    fees: Math.round(doc),
    registration: Math.round(a.registration_first_year + (regYears - 1) * a.registration_renewal),
    registration_years: regYears,
    mileage_penalty: 0,
  };
  return assertPriced({
    monthly_all_in: r2(pvLevelMonthly(flows, H, a.discount_rate)), total: Math.round(pv(flows, a.discount_rate)),
    resale_estimate: resale === null ? null : Math.round(resale), spread_months: H, breakdown, notes, catches,
    // out the door: what it costs to drive away owning the car (price + tax + dealer fees + first-year registration/title)
    out_the_door: Math.round(sale + addons + tax + doc + a.registration_first_year),
    monthly: pmt === null ? null : r2(pmt), sale,
  }, "purchase");
}

function loanPrincipalFrom(pmt, aprPct, n) {
  const r = aprPct / 100 / 12;
  return r === 0 ? pmt * n : (pmt * (1 - (1 + r) ** -n)) / r;
}

function fmt(x) { return Math.round(x).toLocaleString("en-US"); }

function offerKey(r) {
  return [r.dealer_id, r.mode, r.make, r.model, r.year, r.trim, r.term_months, r.monthly, r.due_at_signing,
    r.customer_cash_due, r.miles_per_year, r.sale_price, r.apr, r.finance_term_months, r.finance_down, r.mileage,
    r.vin_or_stock, r.eligibility].map((x) => String(x ?? "").toLowerCase().trim()).join("|");
}

/**
 * rows: validated OFFER rows. Returns results-format offers, sorted, with rank and rank_in_trim.
 * A row the cost model cannot price (only possible for rows that skipped validation, e.g. an old run file) is left
 * out of the result, never ranked with an unknown cost; onSkip(row, message) is told about each one.
 */
export function rankRows(rows, assumptions = {}, { onSkip = () => {} } = {}) {
  const a = { ...DEFAULT_ASSUMPTIONS, ...assumptions,
    depreciation_per_year: { ...DEFAULT_ASSUMPTIONS.depreciation_per_year, ...(assumptions.depreciation_per_year ?? {}) } };
  const today = a.today ?? new Date().toISOString().slice(0, 10);
  const seen = new Map();
  for (const r of rows) {
    if (r.status !== "OFFER") continue;
    const k = offerKey(r);
    if (!seen.has(k) || (r.fine_print ?? "").length > (seen.get(k).fine_print ?? "").length) seen.set(k, r);
  }
  const offers = [];
  [...seen.values()].forEach((r, i) => {
    try { offers.push(toOffer(r, a, today, i)); }
    catch (e) { if (e instanceof UnpricedOfferError) onSkip(r, e.message); else throw e; }
  });
  return rankOffers(offers, a);
}

// What an offer's eligibility text must contain to count as a program the shopper qualifies for.
// Whole words only: "ems" must not match "systems", "fire" not "Firestone", "grad" not "upgrade".
const PROGRAM_WORDS = { loyalty: /\bloyal(ty)?\b|\bcurrent (\w+ )?owners?\b/i, conquest: /\bconquest\b|\bcompetitive\b/i,
  college_grad: /\bcollege\b|\bgrad(uate)?s?\b/i, military: /\bmilitary\b|\bveterans?\b|\barmed forces\b/i,
  first_responder: /\bfirst responders?\b|\bpolice\b|\bfire ?fighters?\b|\bfire\b|\bems\b|\bnurses?\b/i };
export function programMatches(eligText, program) {
  const known = Object.hasOwn(PROGRAM_WORDS, program) ? PROGRAM_WORDS[program] : null;
  const word = String(program).replace(/[^a-z0-9 ]/gi, "").trim();
  return (known ?? (word ? new RegExp(`\\b${word}\\b`, "i") : /$^/)).test(eligText);
}

/**
 * Rank results-format offers in place (also used to reprice the demo data). Gone, stale or unpriced offers get rank null.
 * Open-to-all offers come first, then conditional ones (loyalty etc.) unless the shopper is eligible; within each
 * group by monthly_all_in, ties by id. Returns the offers sorted by rank (unranked last).
 */
export function rankOffers(offers, assumptions = {}) {
  const eligible = assumptions.eligible_for ?? [];
  const elig = (o) => o._eligibility ?? (o.flags.loyalty_required ? "loyalty" : "none");
  const conditional = (o) => elig(o) !== "none" && !eligible.some((e) => programMatches(elig(o), e));
  // An offer without a finite cost is never ranked (it would make the sort order undefined); it goes with the rest.
  const unpriced = (o) => !isNum(o.true_cost?.monthly_all_in);
  // an offer whose expiry date has passed is never ranked (checked again here: offers can be re-ranked on a later day)
  const today = assumptions.today ?? new Date().toISOString().slice(0, 10);
  for (const o of offers) if (o.flags?.expires && o.flags.expires < today) { o.flags.stale = true; o.flags.expired = true; }
  const excluded = (o) => o.flags.stale || o.flags.expired || o.verified?.status === "gone" || unpriced(o);
  const byCost = (x, y) => x.true_cost.monthly_all_in - y.true_cost.monthly_all_in;
  const live = offers.filter((o) => !excluded(o))
    .sort((x, y) => (Number(conditional(x)) - Number(conditional(y))) || byCost(x, y) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  const trimRank = new Map();
  live.forEach((o, i) => {
    o.rank = i + 1;
    const tk = [o.mode, o.vehicle.make, o.vehicle.model, o.vehicle.trim].join("|").toLowerCase();
    trimRank.set(tk, (trimRank.get(tk) ?? 0) + 1);
    o.rank_in_trim = trimRank.get(tk);
  });
  const rest = offers.filter(excluded).sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  for (const o of rest) { o.rank = null; o.rank_in_trim = null; }
  for (const o of offers) delete o._eligibility;
  return [...live, ...rest];
}

// VIN position 10 encodes the model year on a 30-year cycle (no I, O, Q, U, Z or 0)
const VIN_YEAR = "ABCDEFGHJKLMNPRSTVWXY123456789";
/** A catch when a 17-character VIN's year code fits neither cycle of the stated model year; null otherwise. */
export function vinYearMismatch(vin, year) {
  const v = String(vin ?? "").trim().toUpperCase();
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(v) || !Number.isInteger(Number(year))) return null;
  const i = VIN_YEAR.indexOf(v[9]);
  if (i < 0) return null;
  const years = [1980 + i, 2010 + i];
  return years.includes(Number(year)) ? null : `The VIN says model year ${years[1] <= new Date().getFullYear() + 1 ? years[1] : years[0]}, but the listing says ${year}; check which is right`;
}

// States whose registration (or a yearly tax paid with it) scales with the car's value: the flat estimate can be far off
export const VALUE_BASED_REGISTRATION = ["CA", "CO", "WA", "IA", "AZ", "MN", "IN", "MI", "NV", "MA", "ME", "WY"];

/** Catches that depend on the shopper's own answers (credit tier, money-down preference, max due). */
export function shopperFlags(r, a) {
  const out = [];
  const tier = a.credit_tier;
  if (["680-739", "below_680"].includes(tier) && (r.mode === "lease" || r.apr !== undefined))
    out.push(`Advertised ${r.mode === "lease" ? "payment" : "APR"} assumes top-tier credit (usually 740+); at your ${tier === "below_680" ? "below-680" : tier} tier expect it to be higher`);
  if (["building", "no_history"].includes(tier) && (r.mode === "lease" || r.apr !== undefined))
    out.push(`Advertised specials assume top-tier credit (usually 740+); with ${tier === "no_history" ? "no credit history yet" : "credit still being built"}, expect a higher ${r.mode === "lease" ? "payment" : "APR"}, a co-signer or a bigger down payment`);
  const due = r.customer_cash_due ?? r.due_at_signing ?? r.finance_down;
  if (due !== undefined) {
    if (a.max_due != null && due > a.max_due) out.push(`Needs $${fmt(due)} at signing, over your $${fmt(a.max_due)} limit`);
    else if (a.money_down === "minimum" && due >= 3000) out.push(`Needs $${fmt(due)} at signing; you asked for as little as possible up front`);
  }
  return out;
}

/**
 * Browser-safe true cost for ONE offer (no Node APIs; web-b imports this file). input = a scanner row
 * (lib/schema.mjs fields, e.g. typed in by the user) or a results-format offer. Returns
 * { monthly_all_in, total, breakdown, notes, catches } with the same math the engine ranks with. Throws
 * UnpricedOfferError when the input lacks what the cost model needs (never returns a null or NaN cost).
 */
export function trueCost(input, assumptions = {}) {
  const a = { ...DEFAULT_ASSUMPTIONS, ...assumptions, depreciation_per_year: { ...DEFAULT_ASSUMPTIONS.depreciation_per_year, ...(assumptions.depreciation_per_year ?? {}) } };
  const r = input && input.price ? offerToRow(input) : input;
  const c = r.mode === "lease" ? leaseCost(r, a) : purchaseCost(r, a);
  return { monthly_all_in: c.monthly_all_in, total: c.total, breakdown: c.breakdown, ...(c.out_the_door != null ? { out_the_door: c.out_the_door } : {}), ...(c.alternative ? { alternative: c.alternative } : {}), notes: c.notes, catches: [...c.catches, ...shopperFlags(r, a)] };
}

/** A full results-format offer from one row (e.g. a quote the user added), with the source label. Not ranked. */
export function offerFromRow(row, assumptions = {}, { id = "u-0001", source = "user_added" } = {}) {
  const a = { ...DEFAULT_ASSUMPTIONS, ...assumptions, depreciation_per_year: { ...DEFAULT_ASSUMPTIONS.depreciation_per_year, ...(assumptions.depreciation_per_year ?? {}) } };
  const o = toOffer({ status: "OFFER", source, ...row }, a, a.today ?? new Date().toISOString().slice(0, 10), 0);
  delete o._eligibility;
  return { ...o, id, source, rank: null, rank_in_trim: null, verified: { status: source === "user_added" ? "user_added" : o.verified.status, checked_at: o.verified.checked_at } };
}

/** Does the fine print say the first payment is in due at signing? "Y" / "N" / "unknown". Pure; exported. */
export function firstPaymentIn(text) {
  const t = String(text ?? "");
  if (/(?:does not|doesn'?t|excludes?|not including|plus) (?:the )?first (?:month'?s? )?payment|first (?:month'?s? )?payment (?:is )?(?:not included|due separately|extra)/i.test(t)) return "N";
  if (/includes? (?:the )?first (?:month'?s? )?payment|first (?:month'?s? )?payment (?:is )?included|including (?:the )?first (?:month'?s? )?payment/i.test(t)) return "Y";
  return "unknown";
}
/** "$0.20 per mile" / "20 cents per mile" in fine print -> 0.2 (or null). Pure; exported. */
export function excessRateIn(text) {
  const t = String(text ?? "");
  const d = /\$\s?(0?\.\d{2})\s*(?:per|\/|a)\s*(?:mile|mi\b)/i.exec(t);
  if (d) return Number(d[1]);
  const c = /\b(\d{1,2})\s*(?:cents|¢)\s*(?:per|\/|a)\s*(?:mile|mi\b)/i.exec(t);
  return c ? Number(c[1]) / 100 : null;
}
/** Minimal results-format offer -> row mapping (fields a UI has), for trueCost on offers. */
function offerToRow(o) {
  const p = o.price ?? {}, v = o.vehicle ?? {};
  const row = { mode: o.mode, make: v.make, model: v.model, trim: v.trim, year: v.year, msrp: v.msrp ?? undefined };
  if (o.mode === "lease") Object.assign(row, { monthly: p.monthly, due_at_signing: p.due_at_signing, term_months: p.term_months, miles_per_year: p.miles_per_year ?? undefined,
    excess_mile_fee: p.excess_mile_fee ?? excessRateIn(o.fine_print) ?? undefined,
    das_includes_first_payment: o.flags?.first_payment_included === true ? "Y" : o.flags?.first_payment_included === false ? "N" : firstPaymentIn(o.fine_print) });
  else Object.assign(row, { sale_price: p.sale_price, apr: p.apr ?? undefined, finance_term_months: p.apr != null ? p.term_months : undefined, finance_down: p.apr != null ? p.due_at_signing ?? 0 : undefined });
  for (const k of Object.keys(row)) if (row[k] === undefined || row[k] === null) delete row[k];
  return row;
}

function toOffer(r, a, today, i) {
  const lease = r.mode === "lease";
  const c = lease ? leaseCost(r, a) : purchaseCost(r, a);
  const elig = (r.eligibility ?? "none").toLowerCase();
  const catches = [];
  if (elig !== "none") catches.push(`Only for buyers who qualify: ${r.eligibility}`);
  if (r.single_vin === "Y") catches.push("One car at this price" + (r.vin_or_stock ? ` (${r.vin_or_stock})` : ""));
  if (r.in_transit === "Y") catches.push("Car is in transit, not on the lot");
  if (r.addons_required === "Y" && lease) catches.push("Dealer add-ons required" + (r.addons_amount ? ` ($${fmt(r.addons_amount)})` : ""));
  const cu = !!r.lender && /credit union|\bcu\b|fcu/i.test(r.lender);
  if (cu) catches.push(`Lender is ${r.lender}: you must qualify and join`);
  if (r.national_offer === "Y") catches.push("Manufacturer national offer, not a dealer special");
  const stale = !!r.expires && r.expires < today;
  if (stale) catches.push(`Expired on ${r.expires}; not ranked. Ask the dealer whether it still applies`);
  const vy = vinYearMismatch(r.vin_or_stock, r.year);
  if (vy) catches.push(vy);
  if (lease && (r.customer_cash_due ?? r.due_at_signing) > 6000) catches.push("Large amount due at signing");
  if (r.price_source === "image") catches.push("Price read from an image; double-check at the dealer");
  catches.push(...shopperFlags(r, a));
  if (r.source === "user_added" && r.year === undefined) catches.push("Model year not given");
  if (r.source === "user_added" && r.trim === "unspecified") catches.push("Trim not given; compare it with the same trim elsewhere");
  catches.push(...c.catches);
  return {
    id: `${r.mode[0]}-${String(i + 1).padStart(4, "0")}`,
    dealer_id: r.dealer_id,
    mode: r.mode,
    vehicle: {
      make: r.make, model: r.model, body: r.body ?? null, trim: r.trim ?? null, year: r.year ?? null,
      hybrid: r.hybrid === "Y", msrp: r.msrp ?? null, mileage: r.mileage ?? null, vin: r.vin_or_stock ?? null,
      image_hint: r.body ?? null,
    },
    price: {
      monthly: (c.apr_used != null && c.apr_used !== r.apr ? c.monthly : r.monthly ?? c.monthly) ?? null,
      due_at_signing: r.customer_cash_due ?? r.due_at_signing ?? r.finance_down ?? null,
      term_months: r.term_months ?? r.finance_term_months ?? null,
      miles_per_year: r.miles_per_year ?? null,
      ...(lease ? { excess_mile_fee: r.excess_mile_fee ?? null } : {}),
      sale_price: r.sale_price ?? (c.sale ? Math.round(c.sale) : null), apr: c.apr_used ?? r.apr ?? null,
    },
    true_cost: {
      monthly_all_in: c.monthly_all_in, total: c.total, breakdown: c.breakdown,
      ...(lease ? {} : { spread_months: c.spread_months, out_the_door: c.out_the_door, ...(c.alternative ? { alternative: c.alternative } : {}), ...(c.resale_estimate !== null ? { resale_estimate: c.resale_estimate } : {}) }),
      notes: c.notes,
    },
    flags: {
      loyalty_required: elig !== "none", single_vin: r.single_vin === "Y", in_transit: r.in_transit === "Y",
      addons_required: r.addons_required === "Y", credit_union_lender: cu, expires: r.expires ?? null, stale, expired: stale,
      ...(lease ? { first_payment_included: c.first_payment_included ?? null } : {}),
    },
    catches,
    fine_print: r.fine_print ?? "",
    verified: { status: "new", checked_at: r.written_at ?? r.checked_at ?? null },   // ISO time the row was recorded
    rank: 0, rank_in_trim: 0,
    source_url: r.source_url,
    _eligibility: elig,
  };
}
