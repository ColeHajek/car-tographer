#!/usr/bin/env node
// Build the dealer directory from clean open-data sources. Run by a maintainer, by hand, rarely:
//   node directory/tools/build.mjs            uses cached downloads if present, downloads what is missing
//   node directory/tools/build.mjs --refresh  re-downloads every source (one request each, with pauses)
// Downloads go to a cache OUTSIDE the repo (env DIRECTORY_CACHE, default <os tmp>/car-tographer-directory-cache).
// Rows that may describe a person (a person-like name, or no make + no business word + a street address) and rows
// that are not clearly a car dealer are NOT published: they are listed in <cache>/review-flagged.json for a human to
// check; that file is never written into the repo. State-list rows are kept only if the license is current on the
// build date. No dealer website is ever contacted.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { FIELDS, SCHEMA_VERSION, makesFromName, notCarDealer, looksLikePerson, needsReview, notClearlyCar, CLOSED, DEFUNCT_MAKE,
  isMakerSite, websiteMismatch, hostOf } from "../lib/rules.mjs";
import { isBlocklisted, isProxyHost } from "../../engine/browser/policy.mjs";

/**
 * A website is kept only if it is a plain http(s) URL that is not a denylisted platform or proxy (e.g. a Facebook page),
 * not a vehicle maker's own site (the directory must never send the engine to tesla.com and the like), and not a host
 * that names a different make than the row (an obvious mismatch). Otherwise the row is kept with no website.
 */
function cleanWebsite(w, drop, makes = []) {
  if (!w) return null;
  let u = String(w).trim().split(/[;\s]/)[0];
  if (!/^https?:\/\//i.test(u)) u = "https://" + u.replace(/^\/+/, "");
  try { new URL(u); } catch { drop("website: not a URL (removed, row kept)"); return null; }
  if (isBlocklisted(u) || isProxyHost(u)) { drop("website: denylisted platform page (removed, row kept)"); return null; }
  if (isMakerSite(u)) { drop("website: a vehicle maker's own site (removed, row kept)"); return null; }
  if (websiteMismatch(u, makes)) { drop("website: names a different make than the dealer (removed, row kept)"); return null; }
  return u;
}

/** Rows checked by hand and found wrong. Keyed by row id; the value is the reason. */
const EXCLUDE = {
  "wd-Q95302388": "not a dealership (a historic building)",
  "wd-Q61162030": "stale (Oldsmobile ended in 2004)",
  "wd-Q5094370": "stale (Saturn ended in 2010)",
};
/** Websites checked by hand and found to belong to another business: the row is kept without a website. name -> host. */
const WEBSITE_WRONG = { "Diehl Chevrolet of Hermitage": "drivetaylor.com" };

/** License expiry as YYYY-MM-DD. NY gives "MM/DD/YYYY" text, CT an ISO timestamp. null if missing or unreadable. */
export function expiryDate(v) {
  const s = String(v ?? "");
  const us = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(s);
  if (us) return `${us[3]}-${us[1]}-${us[2]}`;
  const iso = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return iso ? iso[1] : null;
}

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CACHE = process.env.DIRECTORY_CACHE || path.join(os.tmpdir(), "car-tographer-directory-cache");
const REFRESH = process.argv.includes("--refresh");
const UA = "Car-tographer-directory/0.1 (open-source dealer directory build; one-off download; see the Car-tographer project on GitHub)";
fs.mkdirSync(CACHE, { recursive: true });

// ---- sources (exact URLs recorded in SOURCES.md and in every row) ----
export const SRC = {
  "ct-dmv": {
    page: "https://data.ct.gov/d/apne-w8c6", license: "Public Domain (data.ct.gov dataset metadata; portal terms: https://data.ct.gov/terms)",
    url: "https://data.ct.gov/resource/apne-w8c6.json?" + new URLSearchParams({ $where: "license_type='NEW DEALER'", $limit: "5000",
      $select: "business_name,business_address,city,state,zip_code,geocoded_column,license_num,license_type,license_expiration,dba_indicator" }),
    file: "ct.json" },
  "ny-dmv": {
    page: "https://data.ny.gov/d/nhjr-rpi2",
    license: "OPEN-NY Terms of Use (https://data.ny.gov/download/77gx-ii52/application/pdf): reuse allowed, no attribution or share-alike required; a revocable license, with an indemnity of the State owed by the downloader; lawful use only",
    // owner_name / owner_name_overflow are deliberately NOT requested: people's names are never downloaded
    url: "https://data.ny.gov/resource/nhjr-rpi2.json?" + new URLSearchParams({ $where: "business_type='DLN'", $limit: "5000",
      $select: "facility,facility_name,facility_name_overflow,facility_street,facility_city,facility_state,facility_zip_code,georeference,expiration_date,business_type" }),
    file: "ny.json" },
  wikidata: {
    page: "https://www.wikidata.org/wiki/Q786803", license: "CC0 1.0 (https://www.wikidata.org/wiki/Wikidata:Licensing)",
    url: "https://query.wikidata.org/sparql", file: "wikidata.json",
    query: `SELECT ?item ?itemLabel ?coord ?website ?street ?zip ?placeLabel ?stateCode (GROUP_CONCAT(DISTINCT ?brandLabel; separator="|") AS ?brands) WHERE {
 ?item wdt:P31/wdt:P279* wd:Q786803 . ?item wdt:P17 wd:Q30 .
 OPTIONAL { ?item wdt:P625 ?coord } OPTIONAL { ?item wdt:P856 ?website }
 OPTIONAL { ?item wdt:P6375 ?street FILTER(LANG(?street) = "en" || LANG(?street) = "") } OPTIONAL { ?item wdt:P281 ?zip }
 OPTIONAL { ?item wdt:P131 ?place . OPTIONAL { ?place wdt:P131*/wdt:P300 ?stateCode FILTER(STRSTARTS(?stateCode, "US-")) } }
 OPTIONAL { ?item wdt:P1716 ?brand . ?brand rdfs:label ?brandLabel FILTER(LANG(?brandLabel) = "en") }
 SERVICE wikibase:label { bd:serviceParam wikibase:language "en". } } GROUP BY ?item ?itemLabel ?coord ?website ?street ?zip ?placeLabel ?stateCode` },
  osm: {
    page: "https://www.openstreetmap.org/copyright", license: "ODbL 1.0 (https://opendatacommons.org/licenses/odbl/1-0/), (c) OpenStreetMap contributors",
    url: "https://overpass-api.de/api/interpreter", file: "osm.json",
    query: '[out:json][timeout:300];area["ISO3166-1"="US"][admin_level=2]->.us;(nwr["shop"="car"]["brand"](area.us);nwr["shop"="car"]["website"](area.us);nwr["shop"="car"]["contact:website"](area.us););out center tags qt;' },
  census: {
    page: "https://www.census.gov/geographies/reference-files/time-series/geo/gazetteer-files.html", license: "Public domain (US Census Bureau, US Government work)",
    url: "https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2024_Gazetteer/2024_Gaz_zcta_national.zip", file: "zcta.zip" },
};

// Phone numbers are not published in v1 (see SOURCES.md).
const MAKES_NOTE = "makes: a make named in the business name (makes_source \"name\") or in a source tag (makes_source \"source\"); not a statement of franchise status or authorization by the maker";
/** One dealer per line: readable, and every git diff shows exactly which dealers changed. */
const writeRows = (file, meta, rows) => fs.writeFileSync(file, `{"meta": ${JSON.stringify(meta, null, 1)},\n"dealers": [\n${rows.map((r) => JSON.stringify(r)).join(",\n")}\n]}\n`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function download(key) {
  const s = SRC[key], out = path.join(CACHE, s.file);
  if (fs.existsSync(out) && !REFRESH) return { cached: true, date: fs.statSync(out).mtime.toISOString().slice(0, 10) };
  const opt = s.query
    ? { method: "POST", headers: { "user-agent": UA, accept: key === "wikidata" ? "application/sparql-results+json" : "application/json", "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(key === "wikidata" ? { query: s.query } : { data: s.query }) }
    : { headers: { "user-agent": UA } };
  const res = await fetch(s.url, opt);
  if (!res.ok) throw new Error(`${key}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (/\.json$/.test(s.file)) { try { JSON.parse(buf.toString("utf8")); } catch { throw new Error(`${key}: answer is not JSON (server busy?)`); } }   // never cache an error page
  fs.writeFileSync(out, buf);
  await sleep(3000);                                         // polite pause between sources
  return { cached: false, date: new Date().toISOString().slice(0, 10) };
}

// ---- normalizers ----
const clean = (s) => (s == null ? null : String(s).replace(/\s+/g, " ").trim() || null);
const zip5 = (z) => (/^\d{5}/.exec(String(z ?? "")) ?? [null])[0];
const pt = (g) => (g && Array.isArray(g.coordinates) ? { lat: +g.coordinates[1], lng: +g.coordinates[0] } : { lat: null, lng: null });
const row = (o) => Object.fromEntries(FIELDS.map((k) => [k, o[k] ?? (k === "makes" || k === "also_in" ? [] : null)]));

function fromState(key, r, date) {
  const s = SRC[key];
  if (key === "ct-dmv") return row({ id: `ct-${r.license_num}`, name: clean(r.business_name), address: clean(r.business_address), city: clean(r.city), state: "CT",
    zip: zip5(r.zip_code), ...pt(r.geocoded_column), source: key, source_id: r.license_num, source_url: s.page, retrieved: date });
  return row({ id: `ny-${r.facility}`, name: clean([r.facility_name, r.facility_name_overflow].filter(Boolean).join(" ")), address: clean(r.facility_street),
    city: clean(r.facility_city), state: clean(r.facility_state), zip: zip5(r.facility_zip_code), ...pt(r.georeference), source: key, source_id: r.facility,
    source_url: s.page, retrieved: date });
}

function fromWikidata(b, date) {
  const v = (k) => b[k]?.value ?? null;
  const qid = v("item").split("/").pop();
  const m = /Point\(([-\d.]+) ([-\d.]+)\)/.exec(v("coord") ?? "");
  const brands = (v("brands") ?? "").split("|").filter(Boolean);
  const st = (v("stateCode") ?? "").replace(/^US-/, "") || null;
  return row({ id: `wd-${qid}`, name: clean(v("itemLabel")), address: clean(v("street")), city: clean(v("placeLabel")), state: st && /^[A-Z]{2}$/.test(st) ? st : null,
    zip: zip5(v("zip")), lat: m ? +m[2] : null, lng: m ? +m[1] : null, website: v("website"),
    makes: brands.length ? brands.filter((x) => makesFromName(x).length).flatMap(makesFromName) : [], makes_source: brands.length ? "source" : null,
    source: "wikidata", source_id: qid, source_url: `https://www.wikidata.org/wiki/${qid}`, retrieved: date });
}

function fromOsm(e, date) {
  const t = e.tags ?? {};
  const lat = e.lat ?? e.center?.lat ?? null, lng = e.lon ?? e.center?.lon ?? null;
  const brandMakes = makesFromName(t.brand ?? "");
  return row({ id: `osm-${e.type[0]}${e.id}`, name: clean(t.name ?? t.brand), address: clean([t["addr:housenumber"], t["addr:street"]].filter(Boolean).join(" ")),
    city: clean(t["addr:city"]), state: /^[A-Z]{2}$/.test(t["addr:state"] ?? "") ? t["addr:state"] : null, zip: zip5(t["addr:postcode"]),
    lat, lng, website: clean(t.website ?? t["contact:website"]), phone: null,   // v1: no phone numbers published
    makes: brandMakes.length ? brandMakes : [], makes_source: brandMakes.length ? "source" : null,
    source: "osm", source_id: `${e.type}/${e.id}`, source_url: `https://www.openstreetmap.org/${e.type}/${e.id}`, retrieved: date });
}

/**
 * CT lists one license under its legal name AND each trade name ("DBA TOYOTA OF X"). Keep one row per license and
 * address, named by the trade name shoppers know; the legal licensee name (sometimes a person) is never output.
 */
export function collapseCt(raw) {
  const groups = new Map();
  for (const r of raw) {
    const key = r.license_num + "|" + String(r.business_address ?? "").toUpperCase();
    (groups.get(key) ?? groups.set(key, []).get(key)).push(r);
  }
  const perLicense = new Map();
  const out = [];
  // Stable ids across rebuilds: a license's locations are numbered in order of their normalized address, not in the
  // feed's row order (ct-<license> for the first, ct-<license>-2, -3 ... for the others).
  const normAddr = (k) => k.split("|")[1].replace(/[^A-Z0-9]+/g, " ").trim();
  const ordered = [...groups.entries()].sort(([a], [b]) => { const la = a.split("|")[0], lb = b.split("|")[0]; return la < lb ? -1 : la > lb ? 1 : normAddr(a) < normAddr(b) ? -1 : normAddr(a) > normAddr(b) ? 1 : 0; });
  for (const [, rows] of ordered) {
    const dba = rows.filter((r) => r.dba_indicator === "DBA" || /^DBA\s/i.test(r.business_name ?? ""));
    const pick = (dba.length ? dba : rows).slice().sort((a, b) => makesFromName(b.business_name).length - makesFromName(a.business_name).length)[0];
    const n = (perLicense.get(pick.license_num) ?? 0) + 1;
    perLicense.set(pick.license_num, n);
    // "DBA " prefix, also written without the space ("DBATOYOTA OF X")
    out.push({ ...pick, business_name: String(pick.business_name).replace(/^DBA\s*/i, ""), license_num: n === 1 ? pick.license_num : `${pick.license_num}-${n}` });
  }
  return out;
}

const normName = (s) => String(s ?? "").toLowerCase().replace(/\b(inc|llc|corp|co|ltd|the|of)\b/g, " ").replace(/[^a-z0-9]+/g, "");

// ---- build ----
async function main() {
  const dates = {}, counts = {};
  for (const k of ["ct-dmv", "ny-dmv", "wikidata", "census"]) {
    const d = await download(k);
    dates[k] = d.date;
    console.log(`${k}: ${d.cached ? "cached" : "downloaded"} (${d.date})`);
  }
  let osmOk = true;
  try { const d = await download("osm"); dates.osm = d.date; console.log(`osm: ${d.cached ? "cached" : "downloaded"} (${d.date})`); }
  catch (e) { osmOk = false; console.log(`osm: not available (${e.message}); directory/osm/ left as is`); }

  const optout = JSON.parse(fs.readFileSync(path.join(DIR, "optout.json"), "utf8"));
  const optHosts = new Set(optout.entries.map((x) => x.domain.toLowerCase()));
  const optedOut = (r) => r.website && [...optHosts].some((d) => { const h = hostOf(r.website); return h === d || h?.endsWith("." + d); });

  const today = new Date().toISOString().slice(0, 10);
  const flagged = [], dropped = {};
  const drop = (why) => { dropped[why] = (dropped[why] ?? 0) + 1; };
  const review = (r, why) => { flagged.push({ source: r.source, source_id: r.source_id, name: r.name, why }); drop(`sent to human review, not published: ${why}`); return false; };
  /** Shared row checks for every source. Returns true if the row is published. */
  const keep = (r) => {
    if (!r.name || (r.source !== "osm" && !r.state)) { drop("missing name or state"); return false; }
    if (EXCLUDE[r.id]) { drop(`checked by hand: ${EXCLUDE[r.id]}`); return false; }
    if (r.source !== "ct-dmv" && r.source !== "ny-dmv") {             // no license behind these rows: drop stale ones
      if (CLOSED.test(r.name)) { drop("closed or former (named so)"); return false; }
      if (DEFUNCT_MAKE.test(r.name) && !makesFromName(r.name).length) { drop("stale (named for a make no longer sold)"); return false; }
    }
    if (notCarDealer(r.name)) { drop("not a car dealer (non-car vehicles, equipment, commercial trucks, or a maker/supplier licensee)"); return false; }
    if (looksLikePerson(r.name)) return review(r, "name looks like a person's name");
    if (needsReview(r.name, r.address)) return review(r, "no make and no business word in the name, with a street address");
    if ((r.source === "ct-dmv" || r.source === "ny-dmv") && notClearlyCar(r.name)) return review(r, "no make and no car word in the name: not clearly a car dealer");
    if (!r.makes.length) { const m = makesFromName(r.name); if (m.length) { r.makes = m; r.makes_source = "name"; } }
    if (WEBSITE_WRONG[r.name] && hostOf(r.website ?? "")?.endsWith(WEBSITE_WRONG[r.name])) { drop("website: checked by hand, another business's site (removed, row kept)"); r.website = null; }
    r.website = cleanWebsite(r.website, drop, [...r.makes, ...makesFromName(r.name)]);
    if (optedOut(r)) { drop("opted out"); return false; }
    return true;
  };

  const rows = [];
  for (const k of ["ct-dmv", "ny-dmv"]) {
    let raw = JSON.parse(fs.readFileSync(path.join(CACHE, SRC[k].file), "utf8"));
    const rawRows = raw.length;
    // Only licenses that are current on the build date (the NY file also lists licenses expired up to 6 years ago)
    const expField = k === "ct-dmv" ? "license_expiration" : "expiration_date";
    // A row with no expiry counts as not current. A file with none at all is an old cache: refuse rather than drop everything.
    if (!raw.some((r) => expField in r)) throw new Error(`${k}: cached file has no ${expField}; rebuild with --refresh`);
    const current = raw.filter((r) => (expiryDate(r[expField]) ?? "0000-00-00") >= today);
    const expired = raw.length - current.length;
    if (expired) dropped[`${k}: license expired before ${today}`] = expired;
    raw = k === "ct-dmv" ? collapseCt(current) : current;
    let n = 0;
    for (const r of raw) { const x = fromState(k, r, dates[k]); if (keep(x)) { rows.push(x); n++; } }
    counts[k] = { downloaded: rawRows, expired_licenses_removed: expired, licenses_current_on: today,
      ...(k === "ct-dmv" ? { locations_after_merging_legal_and_trade_names: raw.length } : {}), kept: n };
  }
  // Wikidata: enrich a matching state row (same name + ZIP), else add its own row
  const wd = JSON.parse(fs.readFileSync(path.join(CACHE, SRC.wikidata.file), "utf8")).results.bindings;
  const byKey = new Map(rows.map((r) => [normName(r.name) + "|" + r.zip, r]));
  const seenWd = new Set();
  let wdKept = 0, wdMerged = 0;
  for (const b of wd) {
    const x = fromWikidata(b, dates.wikidata);
    if (seenWd.has(x.id)) continue;
    seenWd.add(x.id);
    const hit = byKey.get(normName(x.name) + "|" + x.zip);
    if (hit) { hit.website ??= cleanWebsite(x.website, drop, hit.makes); if (!hit.also_in.includes(x.source_url)) hit.also_in.push(x.source_url); wdMerged++; continue; }
    if (keep(x)) { rows.push(x); wdKept++; }
  }
  counts.wikidata = { downloaded: seenWd.size, kept: wdKept, merged_into_state_rows: wdMerged };

  rows.sort((a, b) => a.state.localeCompare(b.state) || (a.zip ?? "").localeCompare(b.zip ?? "") || a.name.localeCompare(b.name));
  const meta = { schema_version: SCHEMA_VERSION, generated: today,
    scope: "Licensed motor-vehicle dealers and car dealerships from public open data (v1: current CT and NY new-vehicle dealer licenses, plus Wikidata)",
    license: "CC0 1.0 for this compilation (see directory/LICENSE.md); facts from the sources listed in directory/SOURCES.md",
    notice: "Names are used only to identify each business. No affiliation or endorsement. Facts only: no prices, ratings or ad text.",
    makes: MAKES_NOTE,
    sources: Object.fromEntries(["ct-dmv", "ny-dmv", "wikidata"].map((k) => [k, { page: SRC[k].page, license: SRC[k].license, retrieved: dates[k], ...counts[k] }])) };
  writeRows(path.join(DIR, "dealers.json"), meta, rows);

  // OSM: its own file, ODbL, never merged into dealers.json (the engine merges at run time on the user's machine)
  if (osmOk) {
    const e = JSON.parse(fs.readFileSync(path.join(CACHE, SRC.osm.file), "utf8")).elements;
    const osmRows = [];
    for (const x of e) {
      const t = x.tags ?? {};
      if (t.second_hand === "only") { drop("osm: used-only"); continue; }
      if (t.disused === "yes" || /^(closed|off)$/i.test(t.opening_hours ?? "") || /permanently closed|out of business|no longer/i.test(`${t.description ?? ""} ${t.note ?? ""}`)) {
        drop("closed or former (OSM tags)"); continue;
      }
      const r = fromOsm(x, dates.osm);
      if (!r.makes.length && !makesFromName(r.name ?? "").length) { drop("osm: no make (brand tag or name)"); continue; }
      if (r.name && notCarDealer(t.brand ?? "")) { drop("not a car dealer (non-car vehicles, equipment, commercial trucks, or a maker/supplier licensee)"); continue; }
      if (keep(r)) osmRows.push(r);
    }
    osmRows.sort((a, b) => (a.state ?? "ZZ").localeCompare(b.state ?? "ZZ") || a.name.localeCompare(b.name));
    fs.mkdirSync(path.join(DIR, "osm"), { recursive: true });
    writeRows(path.join(DIR, "osm", "dealers-osm.json"), { schema_version: SCHEMA_VERSION, generated: meta.generated,
      license: "ODbL 1.0 (see directory/osm/LICENSE.md). (c) OpenStreetMap contributors, https://www.openstreetmap.org/copyright",
      notice: meta.notice, makes: MAKES_NOTE, source: { page: SRC.osm.page, api: SRC.osm.url, query: SRC.osm.query, retrieved: dates.osm, elements: e.length, kept: osmRows.length } }, osmRows);
    counts.osm = { downloaded: e.length, kept: osmRows.length };
  }

  // ZIP centroids (Census ZCTA, public domain) for radius filtering, nested by 3-digit prefix:
  // { "941": { "03": [lat, lng] } }. Every ZIP is kept (a gap would point at the missing ZIPs).
  execFileSync("unzip", ["-o", "-q", path.join(CACHE, SRC.census.file), "-d", CACHE]);
  const gaz = fs.readdirSync(CACHE).find((f) => /Gaz_zcta_national\.txt$/.test(f));
  const zc = {};
  for (const line of fs.readFileSync(path.join(CACHE, gaz), "utf8").split(/\r?\n/).slice(1)) {
    const c = line.split("\t").map((x) => x.trim());
    if (/^\d{5}$/.test(c[0])) (zc[c[0].slice(0, 3)] ??= {})[c[0].slice(3)] = [Math.round(+c[5] * 1e4) / 1e4, Math.round(+c[6] * 1e4) / 1e4];
  }
  fs.writeFileSync(path.join(DIR, "zcta.json"), JSON.stringify({ meta: { source: SRC.census.url, license: SRC.census.license, retrieved: dates.census, zips: Object.values(zc).reduce((n, x) => n + Object.keys(x).length, 0), format: "zcta[first 3 digits][last 2 digits] = [lat, lng]" }, zcta: zc }) + "\n");

  fs.writeFileSync(path.join(CACHE, "review-flagged.json"), JSON.stringify(flagged, null, 1));
  console.log(JSON.stringify({ counts, dropped, flagged_for_review: flagged.length, review_file: path.join(CACHE, "review-flagged.json"), zcta: Object.values(zc).reduce((n, x) => n + Object.keys(x).length, 0) }, null, 1));
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, "/").replace(/^\//, "")}` || process.argv[1].endsWith("build.mjs")) main().catch((e) => { console.error(e); process.exit(1); });
