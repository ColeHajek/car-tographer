// Search areas: parser, include/exclude filter, polygons, map-picked dealer ids, and the intake's no-repeat rule.
// Run: node engine/test/area-tests.mjs   (offline; uses the shipped Census data and directory)
import assert from "node:assert/strict";
import { loadGeo, loadDirectory, findDealers } from "../lib/directory.mjs";
import { parseAreaText, validateArea, areaContains, locate, pointInPolygon, describeArea, plainArea } from "../lib/area.mjs";
import { prepareRows, filterRows } from "../lib/directory-filter.mjs";
import { seedSearch, applyAnswer, nextQuestion, summary, toSearchRequest, setAreaGeo, validateCarSearch } from "../lib/intake-rules.mjs";

let n = 0;
const t = (name, fn) => { fn(); n++; console.log("ok -", name); };
const geo = loadGeo();
const dir = loadDirectory();
setAreaGeo(geo);
const strip = (a) => plainArea(a);
const area = (text) => { const a = parseAreaText(text, geo); assert.ok(a, `parses: ${text}`); return validateArea(a, geo).area; };
const fipsOf = (r) => locate(geo, { lat: r.lat, lng: r.lng, zip: r.zip }).fips;

t("rules parser: ZIP, city, county, radius, region, state, exclusions, combinations", () => {
  const cases = {
    "94103": { include: [{ zip: "94103", radius_miles: 50 }], exclude: [] },
    "Oakland": { include: [{ city: "Oakland", state: "CA", radius_miles: 25 }], exclude: [] },
    "Fresno, CA": { include: [{ city: "Fresno", state: "CA", radius_miles: 25 }], exclude: [] },
    "Los Angeles County": { include: [{ county: "Los Angeles", state: "CA" }], exclude: [] },
    "within 30 miles of Fresno": { include: [{ city: "Fresno", state: "CA", radius_miles: 30 }], exclude: [] },
    "Southern California excluding San Diego": { include: [{ region: "socal" }], exclude: [{ county: "San Diego", state: "CA" }] },
    "Bay Area and Sacramento": { include: [{ region: "bay_area" }, { city: "Sacramento", state: "CA", radius_miles: 25 }], exclude: [] },
    "LA and Orange County": { include: [{ county: "Los Angeles", state: "CA" }, { county: "Orange", state: "CA" }], exclude: [] },
    "LA and OC": { include: [{ county: "Los Angeles", state: "CA" }, { county: "Orange", state: "CA" }], exclude: [] },
    "Orange County": { include: [{ county: "Orange", state: "CA" }], exclude: [] },
    "Torrence, CA as the center, 40 miles": { include: [{ city: "Torrance", state: "CA", radius_miles: 40 }], exclude: [] },
    "DFW": { include: [{ region: "dfw" }], exclude: [] },
    "the Metroplex": { include: [{ region: "dfw" }], exclude: [] },
    "houston area": { include: [{ region: "houston" }], exclude: [] },
    "SGV": { include: [{ region: "san_gabriel_valley" }], exclude: [] },
    "IE": { include: [{ region: "inland_empire" }], exclude: [] },
    "NYC": { include: [{ region: "nyc" }], exclude: [] },
    "SoCal": { include: [{ region: "socal" }], exclude: [] },
    "honda in LA": { include: [{ county: "Los Angeles", state: "CA" }], exclude: [] },
    "Austin TX": { include: [{ city: "Austin", state: "TX", radius_miles: 25 }], exclude: [] },
    "California": { include: [{ state: "CA" }], exclude: [] },
  };
  for (const [text, want] of Object.entries(cases)) {
    const got = strip(parseAreaText(text, geo));
    assert.deepEqual({ include: got.include, exclude: got.exclude }, want, text);
  }
  assert.equal(parseAreaText("asdfgh", geo), null);
  assert.match(validateArea({ include: [{ city: "Torrence", state: "CA" }], exclude: [] }, geo).errors[0], /did you mean Torrance, CA\?/);
  assert.equal(describeArea({ include: [{ region: "socal" }], exclude: [{ county: "San Diego", state: "CA" }] }, geo), "Southern California, excluding San Diego County, CA");
});

t("validation: unknown places, bad radius and bad polygons are rejected with a reason", () => {
  const v = validateArea({ include: [{ city: "Nowhereville", state: "CA" }, { zip: "00000" }, { region: "mars" }, { zip: "94103", radius_miles: 900 }, { polygon: [[1, 2], [3, 4]] }, { foo: 1 }], exclude: [] }, geo);
  assert.equal(v.area.include.length, 0);
  assert.equal(v.errors.length, 6, v.errors.join("\n"));
});

t("Southern California excluding San Diego: no San Diego County dealer, everything else in SoCal kept", () => {
  const all = findDealers({ area: area("Southern California"), max: 5000 });
  const minus = findDealers({ area: area("Southern California excluding San Diego"), max: 5000 });
  const sd = all.dealers.filter((d) => fipsOf(d) === "06073");
  assert.ok(sd.length > 0, "the directory has San Diego County dealers to exclude");
  assert.equal(minus.dealers.filter((d) => fipsOf(d) === "06073").length, 0);
  assert.equal(minus.total_with_website, all.total_with_website - sd.length);
  assert.ok(minus.dealers.every((d) => d.state === "CA"));
});

t("a city with no ZIP works: 'Fresno' finds Fresno-area dealers; the intake accepts it and never asks for a ZIP", () => {
  const r = findDealers({ area: area("Fresno") });
  assert.ok(r.dealers.length > 0 && r.dealers.every((d) => d.distance_miles <= 26));
  let s = seedSearch("lease a Honda Civic");
  let q = nextQuestion(s); assert.equal(q.slot, "area");
  s = applyAnswer({ ...s, meta: { ...s.meta, pending: "area" } }, { text: "Fresno" });
  assert.deepEqual(s.area.include, [{ city: "Fresno", state: "CA", radius_miles: 25 }]);
  assert.notEqual(nextQuestion(s)?.slot, "area");
  assert.ok(s.tax_rate > 0.07, "tax from the city's state");
  const seeded = seedSearch("lease a civic near Fresno under $350");
  assert.deepEqual(seeded.area.include, [{ city: "Fresno", state: "CA", radius_miles: 25 }]);
});

t("Bay Area and Sacramento: the union of both parts", () => {
  const both = findDealers({ area: area("Bay Area and Sacramento"), max: 5000 });
  const bay = findDealers({ area: area("Bay Area"), max: 5000 }), sac = findDealers({ area: area("Sacramento"), max: 5000 });
  const ids = new Set(both.dealers.map((d) => d.id));
  assert.ok(bay.dealers.length && sac.dealers.length);
  for (const d of [...bay.dealers, ...sac.dealers]) assert.ok(ids.has(d.id), d.name);
  assert.equal(ids.size, new Set([...bay.dealers, ...sac.dealers].map((d) => d.id)).size);
});

t("polygons: point in polygon, include, exclude, and several parts as a multi-polygon", () => {
  const sq = [[0, 0], [0, 10], [10, 10], [10, 0]];
  assert.equal(pointInPolygon({ lat: 5, lng: 5 }, sq), true);
  assert.equal(pointInPolygon({ lat: 11, lng: 5 }, sq), false);
  const c = [[10, 0], [0, 0], [0, 10], [10, 10], [10, 8], [2, 8], [2, 2], [10, 2]];     // a "C" shape (concave)
  assert.equal(pointInPolygon({ lat: 6, lng: 5 }, c), false); assert.equal(pointInPolygon({ lat: 1, lng: 5 }, c), true);
  // San Francisco drawn by hand, minus a box around downtown; plus a second shape around Oakland
  const sf = [[37.81, -122.52], [37.81, -122.35], [37.70, -122.35], [37.70, -122.52]];
  const downtown = [[37.80, -122.42], [37.80, -122.38], [37.77, -122.38], [37.77, -122.42]];
  const oak = [[37.86, -122.32], [37.86, -122.15], [37.72, -122.15], [37.72, -122.32]];
  const rows = prepareRows(dir.rows.filter((r) => r.state === "CA"), geo);
  const inSf = filterRows(rows, { area: validateArea({ include: [{ polygon: sf }], exclude: [] }, geo).area }, geo);
  const sfMinus = filterRows(rows, { area: validateArea({ include: [{ polygon: sf }], exclude: [{ polygon: downtown }] }, geo).area }, geo);
  const multi = filterRows(rows, { area: validateArea({ include: [{ polygon: sf }, { polygon: oak }], exclude: [] }, geo).area }, geo);
  const inOak = filterRows(rows, { area: validateArea({ include: [{ polygon: oak }], exclude: [] }, geo).area }, geo);
  assert.ok(inSf.length > 0 && inOak.length > 0);
  assert.ok(inSf.every((r) => r._pt.lat <= 37.81 && r._pt.lat >= 37.70 && r._pt.lng >= -122.52 && r._pt.lng <= -122.35));
  assert.ok(sfMinus.length < inSf.length && sfMinus.every((r) => !pointInPolygon(r._pt, downtown)));
  assert.equal(multi.length, inSf.length + inOak.length);
  // a polygon mixed with a named place: polygon include, county exclude
  const a = validateArea({ include: [{ polygon: [[38.2, -123], [38.2, -121.5], [37.2, -121.5], [37.2, -123]] }], exclude: [{ county: "San Francisco", state: "CA" }] }, geo).area;
  assert.ok(filterRows(rows, { area: a }, geo).every((r) => r._pt.fips !== "06075"));
});

t("map picker: dealer_ids searches exactly those dealers (with websites); exclude_dealer_ids always wins; ids are stable and unique", () => {
  const ids = dir.rows.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length, "ids unique");
  assert.ok(ids.every((x) => /^(ct|ny|wd|osm)-[A-Za-z0-9-]+$/.test(x)));
  const withSite = dir.rows.filter((r) => r.website && r.state === "CA").slice(0, 3).map((r) => r.id);
  const noSite = dir.rows.find((r) => !r.website).id;
  const r = findDealers({ dealer_ids: [...withSite, noSite] });
  assert.deepEqual(r.dealers.map((d) => d.id).sort(), withSite.slice().sort());
  assert.equal(r.nearby_without_website, 1);
  const r2 = findDealers({ dealer_ids: withSite, exclude_dealer_ids: [withSite[0]] });
  assert.deepEqual(r2.dealers.map((d) => d.id).sort(), withSite.slice(1).sort());
  const fres = findDealers({ area: area("Fresno") });
  const r3 = findDealers({ area: area("Fresno"), exclude_dealer_ids: [fres.dealers[0].id] });
  assert.equal(r3.dealers.length, fres.dealers.length - 1);
  // browser-safe filter by bbox, state and make
  const bb = filterRows(prepareRows(dir.rows, geo), { bbox: [37.2, -122.6, 38.0, -121.7], makes: ["Honda"], has_website: true }, geo);
  assert.ok(bb.length > 0 && bb.every((x) => x.makes.includes("Honda") && x.website && x._pt.lat >= 37.2 && x._pt.lat <= 38));
  assert.ok(filterRows(prepareRows(dir.rows.slice(0, 500), geo), { states: ["NY"] }, geo).every((x) => x.state === "NY"));
});

t("back-compat: zip + radius_miles gives the same dealers as the area form", () => {
  const a = findDealers({ zip: "94103", radius_miles: 20 });
  const b = findDealers({ area: { include: [{ zip: "94103", radius_miles: 20 }], exclude: [] } });
  assert.deepEqual(a.dealers.map((d) => d.id), b.dealers.map((d) => d.id));
  assert.ok(a.dealers.length > 0);
});

t("no rigid repeats: one gentle follow-up in other words, then a default with a note on the summary card", () => {
  let s = seedSearch("lease a Honda Civic");
  const q1 = nextQuestion(s);
  assert.equal(q1.slot, "area");
  s = applyAnswer({ ...s, meta: { ...s.meta, pending: "area" } }, { text: "somewhere with good deals" });
  const q2 = nextQuestion(s);
  assert.equal(q2.slot, "area"); assert.notEqual(q2.text, q1.text, "the follow-up is worded differently");
  s = applyAnswer({ ...s, meta: { ...s.meta, pending: "area" } }, { text: "you pick" });
  const q3 = nextQuestion(s);
  assert.notEqual(q3?.slot, "area", "never a third area question");
  const row = summary(s).find((x) => x.slot === "area");
  assert.equal(row.status, "default"); assert.match(row.note, /No search area yet/);
  assert.deepEqual(validateCarSearch(s), []);
  // a radius alone is a partial answer: keep it, ask only for the missing center
  let r = seedSearch("lease a Honda Civic");
  r = applyAnswer({ ...r, meta: { ...r.meta, pending: "area" } }, { radius_miles: 25 });
  assert.equal(r.area.radius_miles, 25);
  assert.match(nextQuestion(r).text, /25-mile radius start from/);
  r = applyAnswer({ ...r, meta: { ...r.meta, pending: "area" } }, { text: "Oakland" });
  assert.deepEqual(r.area.include, [{ city: "Oakland", state: "CA", radius_miles: 25 }]);
  // the deal slot: an unclear answer twice -> "new", noted
  let d = seedSearch("");
  d = applyAnswer({ ...d, meta: { ...d.meta, pending: "deal" } }, { text: "hmm" });
  assert.equal(nextQuestion(d).slot, "deal"); assert.match(nextQuestion(d).text, /Just to check/);
  d = applyAnswer({ ...d, meta: { ...d.meta, pending: "deal" } }, { text: "dunno really" });
  assert.equal(d.deal, "any"); assert.notEqual(nextQuestion(d).slot, "deal");
  assert.match(summary(d).find((x) => x.slot === "deal").note, /Showing leases and purchases, new and used/);
});

t("search request carries the area structure, its text, and zip/radius only for a single-ZIP area", () => {
  let s = seedSearch("lease a Honda Civic in Southern California but not San Diego, 10k miles");
  for (const slot of ["eligibility", "budget", "money_down", "credit", "term", "must_haves"]) s = applyAnswer({ ...s, meta: { ...s.meta, pending: slot } }, "skip");
  const req = toSearchRequest(s);
  assert.deepEqual(req.area.include, [{ region: "socal" }]); assert.deepEqual(req.area.exclude, [{ county: "San Diego", state: "CA" }]);
  assert.match(req.area.text, /Southern California/i); assert.equal(req.zip, undefined);
  assert.equal(req.tax_rate, 0.0725);
  const z = toSearchRequest(seedSearch("lease a Honda Civic near 94103, 10k miles"));
  assert.equal(z.zip, "94103"); assert.equal(z.radius_miles, 50);
});

t("map picker -> intake: a whole area object answers the area slot and replaces the old area", () => {
  let s = seedSearch("lease a Honda Civic near Fresno");
  s = applyAnswer({ ...s, meta: { ...s.meta, pending: "area" } }, { area: { include: [{ polygon: [[37.9, -122.6], [37.9, -122], [37.3, -122], [37.3, -122.6]] }], exclude: [{ county: "San Francisco", state: "CA" }], text: "Drawn area" } });
  assert.equal(s.area.include.length, 1); assert.ok(s.area.include[0].polygon); assert.deepEqual(s.area.exclude, [{ county: "San Francisco", state: "CA" }]);
  assert.equal(summary(s).find((r) => r.slot === "area").value, "Drawn area");
  assert.notEqual(nextQuestion(s)?.slot, "area");
  const req = toSearchRequest({ ...s, miles_per_year: 10000 });
  assert.ok(req.area.include[0].polygon);
});

t("ambiguous city names: the clearly most populous wins; otherwise ask once with chips; an earlier state or ZIP decides", () => {
  const at = (x, slot) => ({ ...x, meta: { ...x.meta, pending: slot } });
  for (const [text, want] of [["lease a civic in Portland", { city: "Portland", state: "OR" }], ["lease a civic in Columbus", { city: "Columbus", state: "OH" }]]) {
    const x = seedSearch(text);
    assert.deepEqual(x.area.include.map((p) => ({ city: p.city, state: p.state })), [want], text);
  }
  let x = seedSearch("lease an Accord in Pasadena");
  assert.deepEqual(x.area.include, []);
  let q = nextQuestion(x);
  assert.equal(q.slot, "area"); assert.equal(q.text, "Which Pasadena? Pasadena, TX or Pasadena, CA?");
  x = applyAnswer(at(x, "area"), q.chips.find((c) => c.label === "Pasadena, CA").value);
  assert.deepEqual(x.area.include, [{ city: "Pasadena", state: "CA", radius_miles: 25 }]); assert.notEqual(nextQuestion(x)?.slot, "area");
  const spr = nextQuestion(seedSearch("lease a civic in Springfield"));
  assert.equal(spr.text, "Which Springfield? Springfield, MO or Springfield, MA or Springfield, IL?"); assert.equal(spr.chips.length, 3);
  // context wins: an earlier ZIP in California or Texas settles "Pasadena"
  const ca = applyAnswer(at(seedSearch("lease a civic near 91101"), "area"), { text: "actually Pasadena" });
  assert.deepEqual(ca.area.include, [{ city: "Pasadena", state: "CA", radius_miles: 25 }]);
  const tx = applyAnswer(at(seedSearch("lease a civic near 77002"), "area"), { text: "Pasadena" });
  assert.equal(tx.area.include[0].state, "TX");
  assert.equal(seedSearch("lease a civic in Pasadena, CA").area.include[0].state, "CA");
  assert.match(validateArea({ include: [{ city: "Springfield" }], exclude: [] }, geo).errors[0], /ambiguous city Springfield: Springfield, MO or Springfield, MA or Springfield, IL\? Add the state/);
});

console.log(`${n} area tests passed`);
