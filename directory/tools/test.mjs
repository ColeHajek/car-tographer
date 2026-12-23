// Directory tests (CI-safe: local files only, no network).   node directory/tools/test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateFile, validateOptout } from "./validate.mjs";
import { collapseCt } from "./build.mjs";
import { FIELDS, looksLikePerson, makesFromName, NON_CAR, needsReview, notCarDealer, isMakerSite, websiteMismatch } from "../lib/rules.mjs";

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const load = (f) => JSON.parse(fs.readFileSync(path.join(DIR, f), "utf8"));
const main = load("dealers.json"), optout = load("optout.json");
const osmPath = path.join(DIR, "osm", "dealers-osm.json");
const osm = fs.existsSync(osmPath) ? JSON.parse(fs.readFileSync(osmPath, "utf8")) : null;
let n = 0;
const t = (name, fn) => { fn(); n++; console.log("ok -", name); };

t("the published files pass the validator", () => {
  assert.deepEqual(validateOptout(optout), []);
  assert.deepEqual(validateFile(main, { file: "dealers.json", optout }), []);
  if (osm) assert.deepEqual(validateFile(osm, { file: "osm/dealers-osm.json", osm: true, optout }), []);
});

t("schema: every row has exactly the facts-only fields; no person, price or rating columns exist", () => {
  for (const r of [...main.dealers, ...(osm?.dealers ?? [])]) {
    assert.deepEqual(Object.keys(r), FIELDS);
  }
  for (const k of FIELDS) assert.ok(!/owner|licensee|person|email|price|rating|review|photo/i.test(k), k);
});

t("every row has a source, source id, source URL and retrieved date", () => {
  for (const r of [...main.dealers, ...(osm?.dealers ?? [])]) {
    assert.ok(r.source && r.source_id && /^https:\/\//.test(r.source_url) && /^\d{4}-\d{2}-\d{2}$/.test(r.retrieved), r.id);
  }
});

t("licenses: CC0 compilation, OSM only in its own ODbL file with attribution", () => {
  assert.match(main.meta.license, /CC0/);
  assert.ok(main.dealers.every((r) => r.source !== "osm"));
  if (osm) { assert.match(osm.meta.license, /ODbL/); assert.match(osm.meta.license, /OpenStreetMap contributors/); assert.ok(osm.dealers.every((r) => r.source === "osm")); }
  assert.match(fs.readFileSync(path.join(DIR, "osm", "LICENSE.md"), "utf8"), /Open Database License/);
});

t("no published name looks like a person's name", () => {
  for (const r of [...main.dealers, ...(osm?.dealers ?? [])]) assert.ok(!looksLikePerson(r.name), r.name);
});

const good = main.dealers[0];
const bad = (patch, file = "dealers.json", opts = {}) => validateFile({ meta: main.meta, dealers: [{ ...good, ...patch }] }, { file, optout, ...opts });
t("the validator rejects: person columns, person-like names, missing source, OSM rows in the CC0 file, bad websites", () => {
  assert.ok(bad({ owner_name: "x" }).some((e) => /forbidden field owner_name|unknown field/.test(e)));
  assert.ok(bad({ licensee: "x" }).some((e) => /forbidden/.test(e)));
  assert.ok(bad({ price: 1 }).some((e) => /forbidden/.test(e)));
  assert.ok(bad({ name: "JOHN A SMITH" }).some((e) => /person/.test(e)));
  assert.ok(bad({ source: null }).some((e) => /source must be/.test(e)));
  assert.ok(bad({ source_url: null }).some((e) => /source_url/.test(e)));
  assert.ok(bad({ retrieved: "" }).some((e) => /retrieved/.test(e)));
  assert.ok(bad({ source: "osm" }).some((e) => /OSM rows belong only/.test(e)));
  assert.ok(bad({ website: "https://www.facebook.com/somedealer" }).some((e) => /denylist/.test(e)));
  assert.ok(bad({ website: "https://web.archive.org/web/x" }).some((e) => /denylist/.test(e)));
  assert.ok(bad({ makes: ["Hondaa"] }).some((e) => /makes/.test(e)));
  assert.ok(validateFile({ meta: { ...main.meta, license: "all rights reserved" }, dealers: [] }, { file: "x" }).some((e) => /license/.test(e)));
});

t("opt-out: an opted-out domain may not appear; entries store only domain, level, date and verification method", () => {
  const withSite = { ...good, website: "https://www.optedout-dealer.example/" };
  const opt = { schema_version: 1, entries: [{ domain: "optedout-dealer.example", level: "remove_listing", date: "2026-12-22" },
    { domain: "other-dealer.example", level: "never_visit", date: "2026-12-22", verified_by: "site_token" }] };
  assert.ok(validateFile({ meta: main.meta, dealers: [withSite] }, { file: "x", optout: opt }).some((e) => /opted-out/.test(e)));
  assert.deepEqual(validateOptout(opt), []);
  assert.ok(validateOptout({ schema_version: 1, entries: [{ domain: "x.example", level: "never_visit", date: "2026-12-22", verified_by: "domain_email", email: "a@b.c" }] }).some((e) => /only domain, level, date and verified_by/.test(e)));
  // never_visit must show it came from the dealer (a competitor can't make a rival disappear)
  assert.ok(validateOptout({ schema_version: 1, entries: [{ domain: "x.example", level: "never_visit", date: "2026-12-22" }] }).some((e) => /never_visit needs verified_by/.test(e)));
  assert.ok(validateOptout({ schema_version: 1, entries: [{ domain: "x.example", level: "never_visit", date: "2026-12-22", verified_by: "said so" }] }).some((e) => /verified_by must be/.test(e)));
  assert.ok(validateOptout({ schema_version: 1, entries: [{ domain: "https://x.example/", level: "never_visit", date: "2026-12-22" }] }).some((e) => /bare domain/.test(e)));
  assert.ok(validateOptout({ schema_version: 1, entries: [{ domain: "x.example", level: "maybe", date: "2026-12-22" }] }).some((e) => /level/.test(e)));
});

t("name rules: person-like detection, make detection, non-car filter", () => {
  for (const p of ["JOHN A SMITH", "SMITH, JOHN", "MARY JONES"]) assert.ok(looksLikePerson(p), p);
  for (const b of ["JIM SMITH MOTORS", "ACURA OF BEDFORD HILLS", "DAVID MICHAEL MOTORCARS", "BRISTOL PARTNERS AUTO LLC"]) assert.ok(!looksLikePerson(b), b);
  assert.deepEqual(makesFromName("LIBERTY CDJR"), ["Chrysler", "Dodge", "Jeep", "Ram"]);
  assert.deepEqual(makesFromName("ROBERTS CHRSYLER DODGE"), ["Chrysler", "Dodge"]);
  assert.ok(NON_CAR.test("HARLEY DAVIDSON OF DANBURY") && !NON_CAR.test("TOYOTA OF BRISTOL"));
});

t("legal-review rules: person at a street address, non-car rows, maker sites, mismatched sites, current licenses only", () => {
  // B2: no make + no business word + street address -> review, never published
  assert.ok(needsReview("ELLIOTT BURROUGHS", "11 KNOLLWOOD DR"));
  assert.ok(bad({ name: "ELLIOTT BURROUGHS", address: "11 KNOLLWOOD DR", makes: [], makes_source: null }).some((e) => /no business word/.test(e)));
  for (const ok of ["JIM SMITH MOTORS", "SMITH HONDA", "BRISTOL AUTO SALES LLC"]) assert.ok(!needsReview(ok, "1 MAIN ST"), ok);
  assert.ok(!needsReview("LIVEWIRE BRISTOL", null), "no street address: not this rule");
  // I1: non-car and maker/supplier licensees
  for (const x of ["BULLDOG FIRE APPARATUS INC", "AMERICAN LADDERS AND SCAFFOLDS INC", "BOBCAT OF CONNECTICUT LLC", "KAHN TRACTOR & EQUIPMENT INC",
    "CT POWER & SPORT", "CONNECTICUT SCOOTER PROS LLC", "GENERAL MOTORS LLC", "FCA US LLC", "DELPHI POWERTRAIN SYSTEMS LLC", "MAHLE BEHR TROY INC",
    "GABRIELLI TRUCK SALES", "MOTORSPORTS NATION LLC"]) assert.ok(notCarDealer(x), x);
  for (const x of ["LEE BUICK GMC TRUCKS INC", "GALPIN FORD TRUCK CENTER", "TOYOTA OF BRISTOL", "STATEN ISLAND BUICK GMC"]) assert.ok(!notCarDealer(x), x);
  // I3: a vehicle maker's own site is never a directory website
  for (const u of ["https://www.tesla.com/findus/location/store/x", "https://rivian.com/spaces/x", "https://www.lucidmotors.com/locations/x", "https://dealer.porsche.com/us/x"])
    { assert.ok(isMakerSite(u), u); assert.ok(bad({ website: u }).some((e) => /maker's own site/.test(e)), u); }
  assert.ok(!isMakerSite("https://www.smithtesla-service.example/") && !isMakerSite("https://www.bradfordtoyota.example/"));
  // I4: a host naming a different make is an obvious mismatch; a sister make is not
  assert.ok(websiteMismatch("https://www.centralmainechryslerdodgejeep.com/", ["Buick", "Chevrolet"]));
  assert.ok(!websiteMismatch("https://www.smithchevrolet.example/", ["Buick", "Chevrolet"]));
  assert.ok(!websiteMismatch("https://www.smithbuickgmc.example/", ["Chevrolet"]));
  // I4: closed rows
  assert.ok(bad({ source: "wikidata", name: "Halbinsel Toyota - Closed" }).some((e) => /closed or former/.test(e)));
  // B1: the state-list meta must say the rows are filtered to current licenses
  const m = { ...main.meta, sources: { ...main.meta.sources, "ny-dmv": { ...main.meta.sources["ny-dmv"], licenses_current_on: undefined } } };
  assert.ok(validateFile({ meta: m, dealers: [] }, { file: "x" }).some((e) => /current licenses/.test(e)));
  assert.ok(main.meta.sources["ny-dmv"].licenses_current_on >= "2026-12-22" && main.meta.sources["ct-dmv"].licenses_current_on >= "2026-12-22");
  // I1: no "franchised" claim; makes are defined as a name/tag fact
  assert.ok(validateFile({ meta: { ...main.meta, scope: "US franchised dealers" }, dealers: [] }, { file: "x" }).some((e) => /franchised/.test(e)));
  assert.match(main.meta.makes, /not a statement of franchise/);
  // make detection: the NY list's abbreviations and source misspellings
  assert.deepEqual(makesFromName("DANA FRD LNCLN"), ["Ford", "Lincoln"]);
  assert.deepEqual(makesFromName("BOB JOHNSON VLKSWGEN OF ROCHESTER"), ["Volkswagen"]);
  assert.deepEqual(makesFromName("NEW COUNTRY MINI"), ["Mini"]);
});

t("stable ids: a CT license's locations are numbered by address, whatever order the feed lists them in", () => {
  const rows = [
    { license_num: "777", business_address: "9 Elm St", business_name: "DBA ELM MOTORS", dba_indicator: "DBA" },
    { license_num: "777", business_address: "1 Oak Ave", business_name: "DBA OAK MOTORS", dba_indicator: "DBA" },
    { license_num: "555", business_address: "5 Main St", business_name: "MAIN AUTO", dba_indicator: "" },
  ];
  const ids = (r) => Object.fromEntries(collapseCt(r).map((x) => [x.business_name, x.license_num]));
  const a = ids(rows), b = ids([rows[2], rows[0], rows[1]]), c = ids([rows[1], rows[2], rows[0]]);
  assert.deepEqual(a, b); assert.deepEqual(a, c);
  assert.deepEqual(a, { "OAK MOTORS": "777", "ELM MOTORS": "777-2", "MAIN AUTO": "555" });
});

console.log(`\n${n} directory tests passed`);
