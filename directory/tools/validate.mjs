#!/usr/bin/env node
// Validate the dealer directory files (CI-safe: reads local files only, touches no website).
//   node directory/tools/validate.mjs            exit 1 on any problem
// Checks: schema and keys, no person-name / price / rating columns, every row has a source + source_url + date,
// ids unique, OSM rows only in osm/ (ODbL kept separate), no opted-out domain, no denylisted or vehicle-maker website,
// no person-like names, no "no make + no business word + street address" rows, no non-car or maker-licensee rows,
// no closed rows, state lists filtered to current licenses, no "franchised" claim, licenses present.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FIELDS, SOURCES, FORBIDDEN_KEY, SCHEMA_VERSION, looksLikePerson, needsReview, notClearlyCar, notCarDealer, CLOSED, isMakerSite,
  hostOf, MAKES } from "../lib/rules.mjs";
import { isBlocklisted, isProxyHost } from "../../engine/browser/policy.mjs";

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function validateFile(doc, { file, osm = false, optout = { entries: [] } } = {}) {
  const errs = [];
  const E = (m) => { if (errs.length < 50) errs.push(`${file}: ${m}`); };
  if (!doc?.meta || doc.meta.schema_version !== SCHEMA_VERSION) E("meta.schema_version missing or wrong");
  if (!doc?.meta?.license || (osm && !/ODbL/.test(doc.meta.license)) || (!osm && !/CC0/.test(doc.meta.license))) E("meta.license missing or wrong for this file");
  if (osm && !/OpenStreetMap contributors/.test(doc.meta?.license ?? "")) E("OSM attribution missing");
  if (/franchis/i.test(JSON.stringify({ scope: doc?.meta?.scope ?? "", notice: doc?.meta?.notice ?? "" }))) E("meta must not call the rows franchised dealers");
  if (!/not a statement of franchise/i.test(doc?.meta?.makes ?? "")) E("meta.makes must say makes are not a statement of franchise status");
  for (const k of ["ct-dmv", "ny-dmv"]) {
    const m = doc?.meta?.sources?.[k];
    if (m && !/^\d{4}-\d{2}-\d{2}$/.test(m.licenses_current_on ?? "")) E(`meta.sources.${k}.licenses_current_on missing: state rows must be filtered to current licenses`);
  }
  if (!Array.isArray(doc?.dealers)) { E("dealers must be an array"); return errs; }
  const ids = new Set();
  const opt = optout.entries.map((x) => x.domain.toLowerCase());
  doc.dealers.forEach((r, i) => {
    const tag = `row ${i} (${r?.id ?? "?"})`;
    const keys = Object.keys(r ?? {});
    for (const k of keys) { if (!FIELDS.includes(k)) E(`${tag}: unknown field ${k}`); if (FORBIDDEN_KEY.test(k)) E(`${tag}: forbidden field ${k}`); }
    for (const k of FIELDS) if (!(k in r)) E(`${tag}: missing field ${k}`);
    if (ids.has(r.id)) E(`${tag}: duplicate id`); ids.add(r.id);
    if (!SOURCES.includes(r.source)) E(`${tag}: source must be one of ${SOURCES.join(", ")}`);
    if (osm !== (r.source === "osm")) E(`${tag}: OSM rows belong only in directory/osm/ (ODbL), and only OSM rows there`);
    if (!/^https:\/\/\S+$/.test(r.source_url ?? "")) E(`${tag}: source_url required`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.retrieved ?? "")) E(`${tag}: retrieved date required`);
    if (!r.source_id) E(`${tag}: source_id required`);
    if (typeof r.name !== "string" || !r.name.trim()) E(`${tag}: name required`);
    else {
      if (looksLikePerson(r.name)) E(`${tag}: name looks like a person's name`);
      if (needsReview(r.name, r.address)) E(`${tag}: no make and no business word in the name, with a street address (human review, never published)`);
      if (notCarDealer(r.name)) E(`${tag}: not a car dealer (non-car vehicles, equipment, commercial trucks or a maker/supplier licensee)`);
      if ((r.source === "ct-dmv" || r.source === "ny-dmv") && notClearlyCar(r.name)) E(`${tag}: no make and no car word in the name (human review)`);
      if (r.source !== "ct-dmv" && r.source !== "ny-dmv" && CLOSED.test(r.name)) E(`${tag}: name says closed or former`);
    }
    if (!osm && !/^[A-Z]{2}$/.test(r.state ?? "")) E(`${tag}: state required`);
    if (r.state !== null && !/^[A-Z]{2}$/.test(r.state)) E(`${tag}: state must be 2 letters`);
    if (r.zip !== null && !/^\d{5}$/.test(r.zip)) E(`${tag}: zip must be 5 digits`);
    for (const k of ["lat", "lng"]) if (r[k] !== null && !(typeof r[k] === "number" && Math.abs(r[k]) <= 180)) E(`${tag}: ${k} must be a number`);
    if (!Array.isArray(r.makes) || r.makes.some((m) => !MAKES.includes(m))) E(`${tag}: makes must be known make names`);
    if (r.makes.length && !["name", "source"].includes(r.makes_source)) E(`${tag}: makes_source must say where makes came from`);
    if (r.website !== null) {
      if (!/^https?:\/\/\S+$/.test(r.website)) E(`${tag}: website must be an http(s) URL`);
      else {
        if (isBlocklisted(r.website) || isProxyHost(r.website)) E(`${tag}: website is on the denylist`);
        if (isMakerSite(r.website)) E(`${tag}: website is a vehicle maker's own site`);
        const h = hostOf(r.website);
        if (opt.some((d) => h === d || h?.endsWith("." + d))) E(`${tag}: opted-out domain ${h} is listed`);
      }
    }
    if (r.phone !== null) E(`${tag}: phone must be null in v1 (no phone numbers are published)`);
    if (!Array.isArray(r.also_in)) E(`${tag}: also_in must be an array`);
  });
  return errs;
}

/** How a never_visit request was shown to come from the dealer (docs/DEALERS.md). Methods only: no names or addresses. */
export const VERIFY = ["domain_email", "site_token"];

export function validateOptout(o) {
  const errs = [];
  if (o?.schema_version !== 1 || !Array.isArray(o?.entries)) return ["optout.json: schema_version 1 and entries[] required"];
  o.entries.forEach((e, i) => {
    const keys = Object.keys(e);
    if (keys.some((k) => !["domain", "level", "date", "verified_by"].includes(k))) errs.push(`optout.json entry ${i}: only domain, level, date and verified_by are stored`);
    if (e.verified_by !== undefined && !VERIFY.includes(e.verified_by)) errs.push(`optout.json entry ${i}: verified_by must be one of ${VERIFY.join(", ")}`);
    if (e.level === "never_visit" && !VERIFY.includes(e.verified_by)) errs.push(`optout.json entry ${i}: never_visit needs verified_by (${VERIFY.join(" or ")}): proof the request came from the dealer`);
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(e.domain ?? "")) errs.push(`optout.json entry ${i}: domain must be a bare domain like example.com`);
    if (!["remove_listing", "never_visit"].includes(e.level)) errs.push(`optout.json entry ${i}: level must be remove_listing or never_visit`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(e.date ?? "")) errs.push(`optout.json entry ${i}: date YYYY-MM-DD`);
  });
  return errs;
}

function main() {
  const optout = JSON.parse(fs.readFileSync(path.join(DIR, "optout.json"), "utf8"));
  const errs = [...validateOptout(optout)];
  const files = [["dealers.json", false], ["osm/dealers-osm.json", true]];
  const counts = {};
  for (const [f, osm] of files) {
    const p = path.join(DIR, f);
    if (!fs.existsSync(p)) { if (!osm) errs.push(`${f} missing`); continue; }
    const doc = JSON.parse(fs.readFileSync(p, "utf8"));
    errs.push(...validateFile(doc, { file: f, osm, optout }));
    for (const r of doc.dealers) counts[r.source] = (counts[r.source] ?? 0) + 1;
  }
  for (const f of ["SOURCES.md", "LICENSE.md", "osm/LICENSE.md"]) if (!fs.existsSync(path.join(DIR, f))) errs.push(`${f} missing`);
  console.log("rows per source:", JSON.stringify(counts));
  if (errs.length) { console.log(errs.join("\n")); console.log(`\n${errs.length} problem(s)`); process.exit(1); }
  console.log("directory valid");
}
if (process.argv[1]?.endsWith("validate.mjs")) main();
