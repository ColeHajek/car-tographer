#!/usr/bin/env node
// OPTIONAL demo-data step: build the "Honda Civic & Accord leases, California" demo search from the owner's PRIVATE
// collected CSV, anonymized. It only runs when the env var CAR_TOGRAPHER_PRIVATE_CSV points at that file; otherwise it
// prints "skipped" and leaves the committed output untouched. The source path is never written anywhere.
//
//   CAR_TOGRAPHER_PRIVATE_CSV=/path/to/private.csv node engine/tools/build-real-demo.mjs
//   then: node engine/tools/reprice-demo.mjs   (prices and verifies every demo search)
//
// Anonymization: every dealer gets an invented name and a random point inside one of six big metros (dealers outside
// those metros, and any regions/cities listed in an optional local exclusion file, are left out); real names, cities, coordinates, VINs, stock
// numbers, URLs, phone numbers and all ad / fine-print text are dropped. Only the numbers and flags are kept, and a
// generic fictional disclaimer is generated from the numbers. The real-to-fake mapping lives only in memory.
// Before writing, a leak check greps the output for every real dealer name, city, URL host and VIN, plus fixed
// terms; it prints COUNTS only and refuses to write if anything leaks.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ENGINE } from "../lib/store.mjs";
import { repriceSearch, demoOfferToRow } from "../lib/demo.mjs";
import { validateRows } from "../lib/schema.mjs";
import { env } from "../lib/env.mjs";

const SRC = env("PRIVATE_CSV");
if (!SRC || !fs.existsSync(SRC)) { console.log("build-real-demo: skipped (CAR_TOGRAPHER_PRIVATE_CSV not set or not found); committed output kept"); process.exit(0); }

const DEMO = path.resolve(ENGINE, "..", "demo-data");
const SEARCH_ID = "lease-civic-accord-ca";
const OFFERS_FILE = "offers-lease-civic-accord-ca.json", DEALERS_FILE = "dealers-ca.json";
const SHOPPER = { zip: "90012", label: "California (6 metro areas)", tax_rate: 0.0975 };   // fictional shopper, LA area
// Extra words the leak check must find zero times, given at run time (comma-separated) so they are not in the code.
const FIXED_TERMS = (env("LEAK_TERMS") ?? "").split(",").map((x) => x.trim()).filter(Boolean);

// ---- seeded RNG (stable output for the same input) ----
let seed = 20261222;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const pick = (a) => a[Math.floor(rnd() * a.length)];

// ---- CSV ----
function parseCsv(t) {
  t = t.replace(/^\uFEFF/, "");
  const rows = []; let r = [], f = "", q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true; else if (c === ",") { r.push(f); f = ""; }
    else if (c === "\n") { r.push(f); rows.push(r); r = []; f = ""; } else if (c !== "\r") f += c;
  }
  if (f || r.length) { r.push(f); rows.push(r); }
  const h = rows[0];
  return rows.slice(1).filter((x) => x.length >= h.length - 2).map((x) => Object.fromEntries(h.map((k, i) => [k, (x[i] ?? "").trim()])));
}
const src = parseCsv(fs.readFileSync(SRC, "utf8"));

// ---- filters and metro mapping ----
// Optional extra exclusions, kept OUT of the repo, first found wins: the env var CAR_TOGRAPHER_EXCLUDE (JSON),
// ~/.car-tographer/private-exclusions.json, or the git-ignored engine/config/private-exclusions.local.json.
//   { "regions": ["<substring of the source's region column>", ...], "cities": ["<city>", ...] }
// If none exists, nothing extra is excluded (with a warning).
function loadExclusions() {
  const fromEnv = env("EXCLUDE");
  const file = [path.join(os.homedir(), ".car-tographer", "private-exclusions.json"), path.join(ENGINE, "config", "private-exclusions.local.json")].find((p) => fs.existsSync(p));
  let x = null;
  try { x = fromEnv ? JSON.parse(fromEnv) : file ? JSON.parse(fs.readFileSync(file, "utf8")) : null; }
  catch (e) { console.error("build-real-demo: the exclusion list is not valid JSON; refusing to build"); process.exit(1); }
  if (!x) { console.warn("build-real-demo: WARNING no exclusion list (engine/config/private-exclusions.local.json or CAR_TOGRAPHER_EXCLUDE); excluding nothing extra"); return { regions: [], cities: [] }; }
  const low = (a) => (Array.isArray(a) ? a : []).map((s) => String(s).toLowerCase().trim()).filter(Boolean);
  return { regions: low(x.regions), cities: low(x.cities) };
}
const EXCLUDE = loadExclusions();
const isExcluded = (r) => EXCLUDE.regions.some((t) => String(r.region ?? "").toLowerCase().includes(t)) || EXCLUDE.cities.includes(String(r.dealer_city ?? "").toLowerCase().trim());
const METRO_OF = (region) => {
  const r = region.toLowerCase();
  if (/bay/.test(r)) return "sf"; if (/san diego/.test(r)) return "sd"; if (/inland|desert/.test(r)) return "ie";
  if (/sacramento|north/.test(r)) return "sac"; if (/central.?valley/.test(r)) return "cv";
  if (/^la|la county|orange|socal/.test(r)) return "la";
  return null;
};
const METROS = {
  la: { label: "LA metro", box: [33.78, 34.18, -118.42, -117.88] }, sf: { label: "SF Bay Area", box: [37.32, 37.92, -122.28, -121.86] },
  sd: { label: "San Diego metro", box: [32.72, 33.12, -117.18, -116.96] }, ie: { label: "Inland Empire", box: [33.88, 34.12, -117.62, -117.18] },
  sac: { label: "Sacramento metro", box: [38.47, 38.73, -121.52, -121.22] }, cv: { label: "Central Valley", box: [36.72, 37.68, -121.05, -119.72] },
};
const SPECIFIC_RESIDENCY = /only|must (work|reside|live)|residents of|county/i;

// ---- fictional dealer names (same style as the other demo searches; no make in the name) ----
const A = ["Amber", "Basalt", "Bramble", "Cinder", "Clover", "Coral", "Dusk", "Ember", "Fennel", "Flax", "Garnet", "Gorse", "Hollyhock", "Indigo",
  "Juniper", "Kestrel", "Lichen", "Linnet", "Marigold", "Nettle", "Ochre", "Osprey", "Pewter", "Plover", "Quince", "Rowan", "Saffron", "Sorrel",
  "Starling", "Tansy", "Teal", "Thrush", "Umber", "Verbena", "Whimbrel", "Yarrow", "Zinnia", "Bittern", "Curlew", "Dunlin"];
const B = ["quill", "fern", "spire", "lantern", "teasel", "wick", "plume", "thistle", "burrow", "kettle", "loom", "mallow", "nook", "pinion",
  "rill", "sedge", "tarn", "vetch", "whorl", "wisp"];
const SUFFIX = ["Auto Plaza", "Motors", "Auto Center", "Motorworks", "Auto Group", "Car Company", "Auto Mall"];
const existing = new Set(fs.readdirSync(DEMO).filter((f) => /^dealers-.*\.json$/.test(f) && f !== DEALERS_FILE)
  .flatMap((f) => JSON.parse(fs.readFileSync(path.join(DEMO, f), "utf8")).map((d) => d.name.toLowerCase())));
const realNames = [...new Set(src.map((r) => r.dealer_name).filter(Boolean))];
const realCities = [...new Set(src.map((r) => r.dealer_city).filter(Boolean))];
const realWords = new Set([...realNames, ...realCities].flatMap((s) => s.toLowerCase().split(/[^a-z]+/)).filter((w) => w.length > 3));
function fakeName(used) {
  for (;;) {
    const first = pick(A) + pick(B);
    const name = `${first} ${pick(SUFFIX)}`;
    if (used.has(name.toLowerCase()) || existing.has(name.toLowerCase()) || realWords.has(first.toLowerCase()) || FIXED_TERMS.some((t) => name.includes(t))) continue;
    used.add(name.toLowerCase());
    return name;
  }
}

// ---- rows -> offers ----
const num = (v) => { const m = /-?\d[\d,]*(\.\d+)?/.exec(String(v ?? "")); return m ? Number(m[0].replace(/,/g, "")) : null; };
const yn = (v) => (/^y/i.test(v) ? "Y" : /^n/i.test(v) ? "N" : "unknown");
const money = (x) => "$" + Math.round(x).toLocaleString("en-US");
const STATUS = (c) => (/^gone/i.test(c) ? "gone" : /^new/i.test(c) ? "new" : /^(updated|changed)/i.test(c) ? "changed" : /not re-checked/i.test(c) ? "unverified" : "live");

const dropped = { excluded_region: 0, not_eligible_or_residency: 0, missing_numbers: 0, duplicate: 0, invalid: 0 };
const dealerOf = new Map();      // real name -> fake dealer (memory only)
const usedNames = new Set();
const offers = [], seen = new Set();
for (const r of src) {
  const metro = METRO_OF(r.region || "");
  if (!metro || isExcluded(r)) { dropped.excluded_region++; continue; }   // outside the six metros, or excluded locally
  const eligCol = Object.keys(r).find((k) => /_eligible$/.test(k));   // the source's own eligibility verdict column
  if ((eligCol && r[eligCol] === "N") || (r.residency_required && SPECIFIC_RESIDENCY.test(r.residency_required))) { dropped.not_eligible_or_residency++; continue; }
  const monthly = num(r.monthly_payment), das = num(r.due_at_signing), term = num(r.term_months), year = num(r.model_year);
  if (!monthly || das === null || !term || !year || !r.trim_norm || !r.model_norm) { dropped.missing_numbers++; continue; }
  if (!dealerOf.has(r.dealer_name)) {
    const m = METROS[metro], [la0, la1, lo0, lo1] = m.box;
    const i = dealerOf.size + 1;
    const name = fakeName(usedNames);
    dealerOf.set(r.dealer_name, { id: `d-ca-${String(i).padStart(2, "0")}`, name, city: m.label, lat: +(la0 + rnd() * (la1 - la0)).toFixed(4), lng: +(lo0 + rnd() * (lo1 - lo0)).toFixed(4),
      website: `https://example.com/${name.toLowerCase().replace(/[^a-z]+/g, "-").replace(/-$/, "")}`, phone: `(213) 555-01${String(i % 100).padStart(2, "0")}`,   // the reserved fictional range 555-0100 to 555-0199
      platform: "dealer website", access: "text", offers_found: 0, status: "Read" });
  }
  const d = dealerOf.get(r.dealer_name);
  const mn = r.model_norm;
  const model = /accord/i.test(mn) ? "Accord" : "Civic";
  const hybrid = /hybrid/i.test(mn), hatch = /hatch/i.test(mn), si = /\bSi\b/.test(mn) || r.trim_norm === "Si";
  const trim = si ? "Si" : `${r.trim_norm}${hybrid && !/hybrid/i.test(r.trim_norm) ? " Hybrid" : ""}${hatch ? " Hatchback" : ""}`;
  const miles = num(r.miles_per_year);
  const loyalty = r.requires_loyalty === "Y" || r.requires_loyalty === "likely";
  const single = /^y|1 vin|1 vehicle|1 at/i.test(r.limited_stock || "") && !/5 or more|3 (vehicles|units)/i.test(r.limited_stock || "");
  const addonsTxt = r.dealer_addons_required || "";
  const addons = /^(y|yes)/i.test(addonsTxt);
  const addonsAmt = addons ? num(addonsTxt) : null;
  const cu = /credit union|\bcula\b|\bcu\b/i.test(r.lender || "");
  const transit = /in[- ]transit/i.test(`${r.restrictions} ${r.red_flags}`);
  const national = /^y/i.test(r.is_national_offer || "");
  const exp = /^(\d{4}-\d{2}-\d{2})/.exec(r.offer_expires || "")?.[1] ?? null;
  const status = STATUS(r.checked_12_22 || "");
  const firstIn = yn(r.das_includes_first_payment) !== "N";
  const acqIn = yn(r.acquisition_fee_in_das), acqAmt = num(r.acquisition_fee) ?? 595;
  const doc = num(r.doc_fee) ?? 85, xs = num(r.excess_mile_fee);
  const taxIn = yn(r.monthly_includes_tax) === "Y";
  const key = [d.id, model, trim, year, monthly, das, term, miles, loyalty].join("|");
  if (seen.has(key)) { dropped.duplicate++; continue; }
  seen.add(key);

  const fine = [`Closed-end lease on a new ${year} Honda ${model} ${trim} for ${term} months${miles ? `, ${miles.toLocaleString("en-US")} miles per year` : ""}, ${money(das)} due at signing, on approved credit.`,
    firstIn ? "Amount due at signing includes the first month's payment." : "The first payment is due separately.",
    acqIn === "Y" ? `${money(acqAmt)} acquisition fee included in due at signing.` : acqIn === "N" ? `${money(acqAmt)} acquisition fee is included in the monthly payment.` : `${money(acqAmt)} acquisition fee not included.`,
    `${taxIn ? "Payment includes tax; title and registration extra" : "Plus tax, title and registration"}; ${money(doc)} document fee.`,
    ...(xs ? [`Excess mileage $${xs.toFixed(2)} per mile.`] : []),
    ...(loyalty ? ["Requires current Honda ownership or lease in the household."] : []),
    ...(single ? ["One vehicle at this price."] : []),
    "Fictional disclaimer generated from the advertised numbers."];
  const catches = [];
  if (status === "gone") catches.push("No longer on the dealer site at the last check");
  else if (status === "changed") catches.push("Terms changed since the previous check; confirm with the dealer");
  else if (status === "unverified") catches.push("Could not be re-checked; confirm it is still offered");
  if (loyalty) catches.push("Loyalty only: you must already lease or own a Honda");
  if (single) catches.push("Only one car (one VIN) at this price");
  if (acqIn !== "Y" && acqIn !== "N") catches.push(`${money(acqAmt)} acquisition fee is not in the advertised numbers`);
  if (addons) catches.push(addonsAmt ? `Requires ${money(addonsAmt)} of dealer add-ons` : "Dealer add-ons required");
  if (cu) catches.push("Price assumes a credit-union lender; you must qualify and join");
  if (miles && miles < 10000) catches.push(`Only ${miles.toLocaleString("en-US")} miles a year; driving 10,000 adds about $0 at lease end`);
  if (transit) catches.push("Car is still in transit; arrival date not guaranteed");
  if (national) catches.push("Honda national offer shown on the dealer's page");
  if (das >= 6000) catches.push(`Large ${money(das)} due at signing lowers the advertised payment`);

  offers.push({ id: null, dealer_id: d.id, mode: "lease",
    vehicle: { make: "Honda", model, body: hatch ? "hatchback" : "sedan", trim, year, hybrid, msrp: num(r.msrp), mileage: null, vin: null, image_hint: hatch ? "hatchback" : "sedan" },
    price: { monthly, due_at_signing: das, term_months: term, miles_per_year: miles, sale_price: null, apr: null },
    true_cost: { monthly_all_in: 0, total: 0, breakdown: {} },
    flags: { loyalty_required: loyalty, single_vin: single, in_transit: transit, addons_required: addons, credit_union_lender: cu, expires: exp, stale: !!exp && exp < "2026-12-22" },
    catches, fine_print: fine.join(" "), verified: { status, checked_at: "2026-12-22T12:00:00-08:00" }, rank: null, rank_in_trim: null,
    source_url: `${d.website}/specials` });
}
// ids in a shuffled order (not the source order)
for (let i = offers.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [offers[i], offers[j]] = [offers[j], offers[i]]; }
offers.forEach((o, i) => { o.id = `c-${String(i + 1).padStart(4, "0")}`; });
const valid = offers.filter((o) => { const ok = !validateRows([demoOfferToRow(o)]).errors.length; if (!ok) dropped.invalid++; return ok; });
for (const o of valid) if (o.flags.stale) o.catches.unshift(`The dealer page says this offer expired on ${o.flags.expires}`);

const assumptions = { tax_rate: SHOPPER.tax_rate, miles_per_year: 10000, registration_first_year: 450, registration_renewal: 300, discount_rate: 0.05 };
const ranked = repriceSearch(valid, { ...assumptions, eligible_for: [], today: "2026-12-22" });
const dealers = [...dealerOf.values()].map((d) => ({ ...d, offers_found: ranked.filter((o) => o.dealer_id === d.id).length })).filter((d) => d.offers_found > 0);

const search = { id: SEARCH_ID, title: "Honda Civic & Accord leases, California", mode: "lease",
  // area.center = the shopper's ZIP (the map hub)
  area: { label: SHOPPER.label, zip: SHOPPER.zip, radius_miles: 500, center: { lat: 34.0614, lng: -118.2385 } }, vehicles: ["Honda Civic", "Honda Accord"], assumptions,
  // the counts are what this demo holds; how the data was collected is in collected_by (not an engine run)
  run: { started: "2026-12-18T10:00:00-08:00", minutes: 15, agents: 8, dealers_found: dealers.length, dealers_read: dealers.length, dealers_blocked: 0, offers_found: ranked.length },
  collected_by: { method: "hand-run Claude agents, before this engine existed (not an engine run)", sites_visited: 127, offers_collected: src.length,
    offers_in_demo: ranked.length, dealers_in_demo: dealers.length, note: "After checks and exclusions, this demo keeps the offers and dealers counted in run." },
  offers_file: OFFERS_FILE, dealers_file: DEALERS_FILE,
  data_note: { kind: "real", text: "Real advertised lease offers collected from California Honda dealers in December 2026. Dealer names, locations, VINs and ad text are fictional or removed; numbers may contain errors." },
  collected: "2026-12" };

// ---- leak check (counts only; never prints a real value) ----
const out = { offers: JSON.stringify(ranked), dealers: JSON.stringify(dealers), search: JSON.stringify(search) };
const blob = Object.values(out).join("\n").toLowerCase();
const count = (needles) => needles.filter(Boolean).reduce((n, x) => n + (blob.split(String(x).toLowerCase()).length - 1), 0);
const hosts = [...new Set(src.map((r) => { try { return new URL(r.source_url).hostname.replace(/^www\./, ""); } catch { return ""; } }).filter(Boolean))];
const urls = [...new Set(src.map((r) => r.source_url).filter((u) => /^https?:/.test(u)))];
const vins = [...new Set(src.flatMap((r) => (`${r.vin} ${r.limited_stock} ${r.restrictions}`.match(/\b[A-HJ-NPR-Z0-9]{17}\b/g) ?? [])))];
const metroLabels = Object.values(METROS).map((m) => m.label.toLowerCase());
const citiesOutsideLabels = realCities.filter((c) => !metroLabels.some((l) => l.includes(c.toLowerCase())));
const leaks = { dealer_names: count(realNames), cities: count(citiesOutsideLabels), url_hosts: count(hosts), urls: count(urls), vins: count(vins),
  ...Object.fromEntries(FIXED_TERMS.map((t) => [t, count([t])])) };
const metroOverlap = realCities.length - citiesOutsideLabels.length;
console.log(`dealers ${dealers.length}, offers ${ranked.length} (${ranked.filter((o) => o.rank).length} ranked); dropped ${JSON.stringify(dropped)}`);
console.log(`leak check (occurrences in the output): ${JSON.stringify(leaks)}; real city names checked: ${citiesOutsideLabels.length} (${metroOverlap} equal to a metro label word and skipped)`);
if (Object.values(leaks).some((n) => n > 0)) { console.error("LEAK: nothing written"); process.exit(1); }

const write = (f, data) => fs.writeFileSync(path.join(DEMO, f), JSON.stringify(data, null, 1) + "\n");
write(OFFERS_FILE, ranked);
write(DEALERS_FILE, dealers);
const searches = JSON.parse(fs.readFileSync(path.join(DEMO, "searches.json"), "utf8")).filter((s) => s.id !== SEARCH_ID);
for (const s of searches) if (!s.collected && !s.data_note) s.data_note = { kind: "fictional", text: "Fully fictional demo data." };
write("searches.json", [...searches, search]);
const top = ranked.filter((o) => o.rank).slice(0, 3).map((o) => `#${o.rank} ${o.vehicle.model} ${o.vehicle.trim} $${o.price.monthly}/$${o.price.due_at_signing} -> $${o.true_cost.monthly_all_in}/mo`);
console.log("wrote", OFFERS_FILE, DEALERS_FILE, "and searches.json; top 3:", top.join(" | "));
