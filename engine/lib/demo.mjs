// Demo-data bridge. The engine is the single source of truth for cost math: the fictional demo offers
// (demo-data/*.json) are priced by rank/rank.mjs through these functions, both when the dry run replays them as
// scanner rows and when tools/reprice-demo.mjs rewrites the demo files.
import { leaseCost, purchaseCost, rankOffers, DEFAULT_ASSUMPTIONS, firstPaymentIn } from "../rank/rank.mjs";

// The demo world's fixed fee policy (what its fictional fine print says).
export const DEMO_FEES = { lease_doc: 85, acquisition: 650, excess_mile_fee: 0.20, new_doc: 150, used_doc: 200 };

const money = (x) => "$" + Math.round(x).toLocaleString("en-US");
const amountIn = (catches, re) => {
  for (const c of catches ?? []) { const m = re.exec(c); if (m) return Number(m[1].replace(/,/g, "")); }
  return undefined;
};

/** A demo offer (results format, docs/API.md) -> the raw row a scanner would have recorded (lib/schema.mjs fields). */
export function demoOfferToRow(o, dealer = { id: o.dealer_id, name: o.dealer_id }, checkedAt) {
  const v = o.vehicle, p = o.price;
  const row = {
    dealer_id: dealer.id, dealer_name: dealer.name, status: "OFFER", mode: o.mode, make: v.make, model: v.model,
    trim: v.trim, year: v.year, body: v.body, hybrid: v.hybrid ? "Y" : "N", msrp: v.msrp, mileage: v.mileage,
    vin_or_stock: v.vin, eligibility: o.flags.loyalty_required ? "loyalty (current owners)" : "none",
    single_vin: o.flags.single_vin ? "Y" : "N", in_transit: o.flags.in_transit ? "Y" : "N",
    addons_required: o.flags.addons_required ? "Y" : "N",
    addons_amount: o.flags.addons_required ? amountIn(o.catches, /Requires (?:a )?\$([\d,]+)/) : undefined,
    lender: o.flags.credit_union_lender ? "Example Credit Union" : undefined, expires: o.flags.expires,
    fine_print: (o.fine_print ?? "").slice(0, 600), source_url: o.source_url, price_source: "text",
    checked_at: checkedAt ?? o.verified?.checked_at?.slice(0, 16).replace("T", " "),
  };
  if (o.mode === "lease") {
    // The (fictional) disclaimer states the cost facts in plain words; defaults are the synthetic demo's fee policy.
    const fp = o.fine_print ?? "";
    const num = (re) => { const m = re.exec(fp); return m ? Number(m[1].replace(/,/g, "")) : undefined; };
    const acqOut = /acquisition fee (is )?not included/i.test(fp);
    const acqInPay = /acquisition fee (is )?(included in|built into) the (monthly )?payment/i.test(fp);
    Object.assign(row, {
      monthly: p.monthly, due_at_signing: p.due_at_signing, term_months: p.term_months, miles_per_year: p.miles_per_year,
      das_includes_first_payment: firstPaymentIn(fp),   // silent ads: "unknown" (counted separately, with a catch)
      monthly_includes_tax: /payment includes (sales )?tax/i.test(fp) ? "Y" : "N",
      doc_fee: num(/\$([\d,]+) (?:document|doc)\w* (?:processing )?(?:fee|charge)/i) ?? DEMO_FEES.lease_doc,
      acquisition_fee: num(/\$([\d,]+) acquisition fee/i) ?? DEMO_FEES.acquisition,
      acquisition_fee_in_das: acqOut ? "unknown" : acqInPay ? "N" : "Y",
      excess_mile_fee: num(/\$(\d*\.\d+) per mile/i) ?? DEMO_FEES.excess_mile_fee,
    });
  } else {
    const financed = p.apr != null;
    Object.assign(row, {
      sale_price: p.sale_price, apr: financed ? p.apr : undefined, finance_term_months: financed ? p.term_months : undefined,
      finance_down: financed ? p.due_at_signing ?? 0 : undefined,
      doc_fee: o.mode === "new" ? DEMO_FEES.new_doc : DEMO_FEES.used_doc,
    });
  }
  for (const k of Object.keys(row)) if (row[k] === undefined || row[k] === null) delete row[k];
  return row;
}

/** Recompute one demo offer's true_cost (and derived loan payment) with the engine math; rewrite cost catches. */
export function repriceOffer(o, assumptions) {
  const a = { ...DEFAULT_ASSUMPTIONS, ...assumptions };
  const row = demoOfferToRow(o);
  const c = o.mode === "lease" ? leaseCost(row, a) : purchaseCost(row, a);
  if (o.mode === "lease") { o.price.excess_mile_fee = row.excess_mile_fee ?? null; o.flags.first_payment_included = c.first_payment_included ?? null; }   // the offer's own overage rate, from its fine print
  o.true_cost = { monthly_all_in: c.monthly_all_in, total: c.total, breakdown: c.breakdown, ...(c.out_the_door != null ? { out_the_door: c.out_the_door } : {}) };
  if (o.mode !== "lease" && c.monthly != null) o.price.monthly = c.monthly;   // derived: payment on price + required add-ons - down
  o.catches = o.catches.map((t) => t
    .replace(/(the true cost is about )\$[\d,]+(\/mo)/, (_, a1, a2) => a1 + money(c.monthly_all_in) + a2)
    .replace(/(adds about )\$[\d,]+( at lease end)/, (_, a1, a2) => a1 + money(c.breakdown.mileage_penalty) + a2));
  return o;
}

/** Reprice and re-rank one search's offers. Returns the offers sorted by rank (unranked last). */
export function repriceSearch(offers, assumptions) {
  for (const o of offers) repriceOffer(o, assumptions);
  return rankOffers(offers, assumptions);
}
