// Row schema shared by the row-writer tool (tools/add_rows.mjs), the dry-run replay, the ranker and the web UI.
// One row = one advertised offer (or one NO_OFFERS / BLOCKED marker for a dealer).
// Rules: whole batch rejected on any error, plain numbers only, unknown keys rejected, mode-specific required
// fields, and every OFFER carries what the cost model (rank/rank.mjs) needs to price it.

export const STATUS = ["OFFER", "NO_OFFERS", "BLOCKED"];
export const MODES = ["lease", "new", "used"];
export const BODIES = ["sedan", "hatchback", "suv", "truck", "coupe", "wagon", "van", "other"];
export const YNU = ["Y", "N", "unknown"];

// field -> type. "num" = plain non-negative number (string or number, "$" and "," stripped).
export const FIELDS = {
  dealer_id: "str", dealer_name: "str", status: "enum:STATUS", mode: "enum:MODES",
  // vehicle
  make: "str", model: "str", trim: "str", year: "int", body: "enum:BODIES", hybrid: "ynu", msrp: "num",
  vin_or_stock: "str", mileage: "num",
  // lease
  monthly: "num", due_at_signing: "num", customer_cash_due: "num", term_months: "int", miles_per_year: "num",
  das_includes_first_payment: "ynu", acquisition_fee: "num", acquisition_fee_in_das: "ynu",
  monthly_includes_tax: "ynu", das_includes_tax_and_registration: "ynu", excess_mile_fee: "num", disposition_fee: "num",
  // purchase (new/used)
  sale_price: "num", apr: "num", finance_term_months: "int", finance_down: "num", doc_fee: "num",
  other_dealer_fees: "num",   // sum of OTHER mandatory dealer fees the advertised price leaves out (e-filing, prep, admin); not doc fee, tax, registration or acquisition fee
  // catches
  eligibility: "str", // "none" or e.g. "loyalty", "military", "college grad", "conquest", "residency: <text>"
  single_vin: "ynu", in_transit: "ynu", addons_required: "ynu", addons_amount: "num", lender: "str",
  national_offer: "ynu", expires: "date",
  // evidence
  fine_print: "str", source_url: "url", price_source: "enum:PRICE_SOURCE", notes: "str", checked_at: "str",
  source: "enum:SOURCE",   // "scan" (default) or "user_added" (a quote the user pasted or typed)
};
const ENUMS = { STATUS, MODES, BODIES, PRICE_SOURCE: ["text", "image", "json"], SOURCE: ["scan", "user_added"] };
// For user-added rows (source "user_added", or the userAdded option) these are optional: a missing trim becomes
// "unspecified", a missing year stays empty and the offer says so. Scanner rows keep the full required set.
const USER_OPTIONAL = new Set(["source_url", "year", "trim"]);
const MAX_STR = { fine_print: 600, notes: 400 };

const REQUIRED = {
  lease: ["make", "model", "trim", "year", "monthly", "due_at_signing", "term_months", "source_url"],
  new: ["make", "model", "trim", "year", "source_url"],   // plus a price the cost model can use (checked below)
  used: ["make", "model", "year", "sale_price", "source_url"],
};

const numRe = /^\d+(\.\d+)?$/;

function clean(v) {
  return typeof v === "string" ? v.replace(/[$,]/g, "").trim() : v;
}

/** Validate a batch. Returns { rows, errors }. rows are normalized copies; nothing is written by this function. */
// userAdded: rows from a quote the user pasted/typed ("Add a quote you found"): source_url is optional there.
export function validateRows(input, { dealerIds = null, now = new Date(), userAdded = false } = {}) {
  const list = Array.isArray(input) ? input : [input];
  const errors = [];
  const rows = [];
  list.forEach((raw, i) => {
    const tag = `row ${i} (${[raw?.dealer_id ?? "?", raw?.model, raw?.trim].filter(Boolean).join(" ")}):`;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) { errors.push(`${tag} must be a JSON object`); return; }
    const bad = Object.keys(raw).filter((k) => !(k in FIELDS));
    if (bad.length) errors.push(`${tag} unknown keys ${JSON.stringify(bad)}`);
    const row = {};
    for (const [k, type] of Object.entries(FIELDS)) {
      let v = raw[k];
      if (v === undefined || v === null || v === "") continue;
      if (type === "num" || type === "int") {
        v = clean(String(v));
        if (!numRe.test(v)) { errors.push(`${tag} ${k} must be a plain number, got ${JSON.stringify(raw[k])}`); continue; }
        v = Number(v);
        if (type === "int" && !Number.isInteger(v)) { errors.push(`${tag} ${k} must be a whole number`); continue; }
      } else if (type === "ynu") {
        if (v === true) v = "Y"; else if (v === false) v = "N";
        if (!YNU.includes(v)) { errors.push(`${tag} ${k} must be Y, N or unknown`); continue; }
      } else if (type.startsWith("enum:")) {
        if (!ENUMS[type.slice(5)].includes(v)) { errors.push(`${tag} ${k} must be one of ${ENUMS[type.slice(5)].join(", ")}`); continue; }
      } else if (type === "url") {
        if (!/^https?:\/\/\S+$/i.test(String(v))) { errors.push(`${tag} ${k} must be an http(s) URL`); continue; }
      } else if (type === "date") {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) { errors.push(`${tag} ${k} must be YYYY-MM-DD (as printed; blank if none)`); continue; }
      } else {
        v = String(v);
        if (v.length > (MAX_STR[k] ?? 200)) { errors.push(`${tag} ${k} is longer than ${MAX_STR[k] ?? 200} chars; shorten it`); continue; }
      }
      row[k] = v;
    }
    if (raw.status === undefined || raw.status === "") errors.push(`${tag} status required (${STATUS.join(", ")})`);
    if (!row.dealer_id) errors.push(`${tag} dealer_id required`);
    else if (dealerIds && !dealerIds.has(row.dealer_id)) errors.push(`${tag} dealer_id ${row.dealer_id} is not in your dealer list`);
    if (raw.status === "OFFER") {
      if (!MODES.includes(raw.mode)) errors.push(`${tag} mode must be one of ${MODES.join(", ")}`);
      const ua = userAdded || raw.source === "user_added";
      if (ua) row.source = "user_added";
      for (const k of REQUIRED[raw.mode] ?? []) if (row[k] === undefined && !(ua && USER_OPTIONAL.has(k))) errors.push(`${tag} ${k} required for ${raw.mode}`);
      if (ua && row.trim === undefined) row.trim = "unspecified";
      // The cost model prices a purchase from sale_price, or backs the price out of monthly + apr + term. A payment
      // with no APR or term cannot be priced, so it is rejected here rather than ranked with an unknown cost.
      if (raw.mode === "new" && row.sale_price === undefined) {   // used: sale_price is already required
        const term = row.finance_term_months ?? row.term_months;
        if (row.monthly === undefined || row.apr === undefined || term === undefined)
          errors.push(`${tag} ${raw.mode} offers need sale_price, or monthly together with apr and finance_term_months`);
      }
      if (row.finance_term_months !== undefined && (row.finance_term_months < 12 || row.finance_term_months > 96)) errors.push(`${tag} finance_term_months looks wrong`);
      if (row.year !== undefined && (row.year < 1990 || row.year > now.getFullYear() + 2)) errors.push(`${tag} year looks wrong`);
      if (row.term_months !== undefined && (row.term_months < 12 || row.term_months > 96)) errors.push(`${tag} term_months looks wrong`);
      if (row.apr !== undefined && row.apr > 30) errors.push(`${tag} apr is a percent like 4.99, not a fraction or a payment`);
      if (raw.mode === "lease" && row.monthly !== undefined && (row.monthly < 50 || row.monthly > 5000))
        errors.push(`${tag} monthly ${row.monthly} looks wrong`);
    }
    rows.push(row);
  });
  return { rows, errors };
}
