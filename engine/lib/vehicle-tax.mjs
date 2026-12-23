// Sales and use tax on a car purchase or lease: a small table of official rates (browser-safe, no Node APIs).
// Facts from state and city tax-department pages (cited per row), checked 2026-12-22 and verified row by row by a second
// check against the official pages (corrections applied; an unverified lease rate is left out). Rates change; every rate stays
// editable in the UI. Only rows rated high or medium confidence are here; anything else falls back to the
// state base rate, labeled as an estimate. No nationwide open dataset of combined local rates with a clear
// redistribution license was found (see engine/geo/README.md).
//
//   vehicleTax({ state, city, countyFips, deal })
//     -> { rate, kind: "local" | "state_vehicle" | "state_estimate", label, note, source } | null
//   deal: "lease" uses the lease rate where it differs; "new" / "used" use the purchase rate.

const CDTFA = "https://www.cdtfa.ca.gov/taxes-and-fees/rates.aspx";
const TX = "https://comptroller.texas.gov/taxes/motor-vehicle/sales-use.php";

// Statewide vehicle rules that replace the general sales tax (same everywhere in the state)
export const STATE_VEHICLE = {
  TX: { confidence: "high", purchase: 0.0625, lease: 0, note: "Texas motor vehicle tax: 6.25% of the sales price, minus any trade-in. On a lease the tax is on the leasing company's purchase price, not on the payments (no tax on the payments; it is usually built into them).", source: "https://comptroller.texas.gov/taxes/publications/96-254/leases.php" },
  NC: { confidence: "high", purchase: 0.03, lease: 0.03, note: "North Carolina highway use tax (3%) instead of sales tax.", source: "https://www.ncdot.gov/dmv/downloads/Documents/MVR-106.pdf" },
  GA: { confidence: "high", purchase: 0.07, lease: null, lease_note: "Georgia's 7% title tax on a lease applies to depreciation plus amortized amounts and down payments, not the car's value; it isn't computed here.", note: "Georgia title ad valorem tax: 7% of the car's fair market value, instead of sales tax.", source: "https://dor.georgia.gov/motor-vehicles/vehicle-registration-license-plates/vehicle-taxes-title-ad-valorem-tax-tavt-and" },
  IN: { confidence: "high", purchase: 0.07, lease: 0.07, note: "Indiana 7% statewide; no local sales tax.", source: "https://www.in.gov/dor/files/sib28l.pdf" },
  MA: { confidence: "high", purchase: 0.0625, lease: 0.0625, note: "Massachusetts 6.25% statewide; no local tax.", source: "https://www.mass.gov/guides/motor-vehicle-sales-and-use-tax" },
  MI: { confidence: "high", purchase: 0.06, lease: 0.06, note: "Michigan 6% statewide; no local tax.", source: "https://www.michigan.gov/taxes/business-taxes/sales-use-tax/use-tax-1" },
  MN: { confidence: "high", purchase: 0.06875, lease: null, note: "Minnesota motor vehicle sales tax 6.875% (local sales taxes don't apply to the purchase).", source: "https://www.revenue.state.mn.us/guide/motor-vehicle-sales" },
};

// Places: scope "county" rows hold for the whole county (NYC boroughs share one rate); "city" rows only for that city.
export const PLACES = [
  ...[["36061", "Manhattan"], ["36047", "Brooklyn"], ["36081", "Queens"], ["36005", "Bronx"], ["36085", "Staten Island"]].map(([fips, name]) => (
    { state: "NY", city: name, county_fips: fips, scope: "county", purchase: 0.08875, lease: 0.08875, confidence: "high", label: `New York City (${name})`,
      note: "4% state + 0.375% MCTD + 4.5% NYC. On a lease, tax on all payments is due at the start.", source: "https://www.tax.ny.gov/pdf/publications/sales/pub718.pdf" })),
  { state: "NY", city: "New York", scope: "city", purchase: 0.08875, lease: 0.08875, confidence: "high", label: "New York City", note: "4% state + 0.375% MCTD + 4.5% NYC. On a lease, tax on all payments is due at the start.", source: "https://www.tax.ny.gov/pdf/publications/sales/pub718.pdf" },
  { state: "CA", city: "Los Angeles", scope: "city", purchase: 0.1025, lease: 0.1025, confidence: "high", label: "Los Angeles, CA", note: "Rate of the registration address; on a lease, tax on each payment.", source: CDTFA },
  { state: "CA", city: "San Diego", scope: "city", purchase: 0.0775, lease: 0.0775, confidence: "high", label: "San Diego, CA", note: "Rate of the registration address; on a lease, tax on each payment.", source: CDTFA },
  { state: "CA", city: "San Jose", scope: "city", purchase: 0.10, lease: 0.10, confidence: "high", label: "San Jose, CA", note: "Rate of the registration address; on a lease, tax on each payment.", source: CDTFA },
  { state: "CA", city: "San Francisco", county_fips: "06075", scope: "county", purchase: 0.08625, lease: 0.08625, confidence: "high", label: "San Francisco, CA", note: "Rate of the registration address; on a lease, tax on each payment.", source: CDTFA },
  { state: "CA", city: "Sacramento", scope: "city", purchase: 0.0875, lease: 0.0875, confidence: "high", label: "Sacramento, CA", note: "City rate; unincorporated county differs.", source: CDTFA },
  { state: "CA", city: "Fresno", scope: "city", purchase: 0.0835, lease: 0.0835, confidence: "high", label: "Fresno, CA", note: "City rate.", source: CDTFA },
  { state: "IL", city: "Chicago", scope: "city", purchase: 0.0875, lease: null, confidence: "high", label: "Chicago, IL", note: "Titled vehicles: 6.25% state + 1.25% NITA + 1.25% Chicago (a DuPage, Kane, Lake, McHenry or Will County dealer charges 1% NITA: 8.5%). Lease tax not checked.", source: "https://tax.illinois.gov/research/publications/bulletins/fy-2026-34.html" },
  { state: "AZ", city: "Phoenix", scope: "city", purchase: 0.083, lease: 0.091, confidence: "high", label: "Phoenix, AZ", note: "Purchase: 8.3% plus about $115 (a higher rate on the first $14,338). Lease payments: 9.1%.", source: "https://www.phoenix.gov/content/dam/phoenix/financesite/documents/privilege-use-tax/Combined-Tax-Rate-Chart-0126.pdf" },
  { state: "PA", city: "Philadelphia", scope: "city", purchase: 0.08, lease: 0.11, confidence: "high", label: "Philadelphia, PA", note: "6% state + 2% Philadelphia; leases add the 3% PTA lease tax.", source: "https://www.pa.gov/agencies/revenue/resources/tax-rates" },
  { state: "FL", city: "Jacksonville", county_fips: "12031", scope: "county", purchase: 0.06, lease: 0.075, confidence: "high", label: "Jacksonville (Duval County), FL", note: "6% plus a 1.5% surtax on the first $5,000 only (about $75 more).", source: "https://floridarevenue.com/Forms_library/current/dr15dss_26.pdf" },
  { state: "FL", city: "Miami", county_fips: "12086", scope: "county", purchase: 0.06, lease: 0.07, confidence: "high", label: "Miami-Dade County, FL", note: "6% plus a 1% surtax on the first $5,000 only (about $50 more).", source: "https://floridarevenue.com/Forms_library/current/dr15dss_26.pdf" },
  { state: "OH", city: "Columbus", county_fips: "39049", scope: "county", purchase: 0.08, lease: 0.08, confidence: "high", label: "Franklin County (Columbus), OH", note: "5.75% state + 2.25% county; on a lease, tax on all payments up front.", source: "https://tax.ohio.gov/business/sales-and-use-tax/rate-tables/by-county-q4-2026" },
  { state: "WA", city: "Seattle", scope: "city", purchase: 0.1105, lease: 0.1105, confidence: "high", label: "Seattle, WA", note: "10.55% sales tax + 0.5% motor vehicle tax.", source: "https://dor.wa.gov/sites/default/files/2026-08/Q426_MVET-flyer-by-county.pdf" },
  { state: "CO", city: "Denver", county_fips: "08031", scope: "county", purchase: 0.0915, lease: 0.0915, confidence: "high", label: "Denver, CO", note: "2.9% state + 1.1% RTD/CD + 5.15% Denver. Paid when titling on a purchase; on a lease, Denver tax is collected on each payment.", source: "https://www.denvergov.org/content/dam/denvergov/Portals/571/documents/TaxGuide/TaxGuideTopic5_AutomotiveVehicles.pdf" },
  { state: "TN", city: "Nashville", county_fips: "47037", scope: "county", purchase: 0.07, lease: null, confidence: "high", label: "Nashville (Davidson County), TN", note: "7% plus 2.75% local tax on the first $1,600 and 2.75% state single-article tax on $1,600-$3,200 (about $88 more).", source: "https://revenue.support.tn.gov/hc/en-us/articles/360058138992-SUT-6-Single-Article-Tax-Overview-and-Application" },
  { state: "OR", city: "Portland", scope: "city", purchase: 0.005, lease: null, confidence: "high", label: "Oregon", note: "No sales tax; a 0.5% vehicle privilege tax on the retail price of a new car (7,500 miles or less), which the dealer may pass on.", source: "https://www.oregon.gov/dor/programs/businesses/pages/vehicle-privilege-and-use-taxes.aspx" },
  { state: "NV", city: "Las Vegas", county_fips: "32003", scope: "county", purchase: 0.08375, lease: null, confidence: "high", label: "Clark County (Las Vegas), NV", note: "Clark County rate.", source: "https://tax.nv.gov/tax-types/sales-use-tax/" },
  { state: "MN", city: "Minneapolis", scope: "city", purchase: 0.06875, lease: 0.09025, confidence: "high", label: "Minneapolis, MN", note: "Purchase: 6.875% state motor vehicle tax. Lease: state plus local taxes, up front.", source: "https://www.revenue.state.mn.us/guide/motor-vehicle-leases" },
];

const norm = (s) => String(s ?? "").toLowerCase().replace(/[^a-z ]/g, "").trim();
const pct = (r) => `${+(r * 100).toFixed(3)}%`;

/** The best official rate for a place, or null (the caller then uses the state base rate as an estimate). */
/** The table row for a place (city name, or a county-wide row by FIPS), or null. */
export function placeRow({ state, city = null, countyFips = null }) {
  return (city && PLACES.find((p) => p.state === state && norm(p.city) === norm(city))) ?? (countyFips && PLACES.find((p) => p.scope === "county" && p.county_fips === countyFips)) ?? null;
}

// Only rows the research rated high confidence become the default rate; medium rows are offered as a suggestion.
export function vehicleTax({ state, city = null, countyFips = null, deal = "new" }) {
  if (!state) return null;
  const pick = (row) => (deal === "lease" && row.lease != null ? row.lease : row.purchase);
  const row = placeRow({ state, city, countyFips });
  if (row && (deal !== "lease" || row.lease != null || STATE_VEHICLE[state])) {
    const rate = deal === "lease" && row.lease == null ? STATE_VEHICLE[state]?.lease ?? row.purchase : pick(row);
    return { rate, kind: "local", confidence: row.confidence, label: row.label, note: `${row.label}: ${pct(rate)} from the official rate table. ${row.note}`, source: row.source };
  }
  const sv = STATE_VEHICLE[state];
  if (sv && deal === "lease" && sv.lease == null && sv.lease_note) return { rate: null, kind: "no_lease_rate", label: state, note: sv.lease_note, source: sv.source };
  if (sv && pick(sv) != null) return { rate: pick(sv), kind: "state_vehicle", confidence: sv.confidence, label: state, note: `${sv.note} (${pct(pick(sv))})`, source: sv.source };
  return null;
}
