#!/usr/bin/env node
// Build the small geography files in engine/geo/ from public-domain US Census Bureau files (run rarely, by hand):
//   node engine/tools/build-geo.mjs <folder with the unzipped Census files>
// Inputs (US Government works, public domain):
//   2024_Gaz_place_national.txt     https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2024_Gazetteer/2024_Gaz_place_national.zip
//   2024_Gaz_counties_national.txt  https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2024_Gazetteer/2024_Gaz_counties_national.zip
//   tab20_zcta520_county20_natl.txt https://www2.census.gov/geo/docs/maps-data/data/rel2020/zcta520/tab20_zcta520_county20_natl.txt
//   sub-est2023.csv                 https://www2.census.gov/programs-surveys/popest/datasets/2020-2023/cities/totals/sub-est2023.csv (population, optional)
// Outputs: places.json (state -> [[name, lat, lng, land sq mi, population 2023 or null]]), counties.json (FIPS -> [state, name, lat, lng]),
// zip-county.json (ZIP -> county FIPS, nested by 3-digit prefix; the county holding most of the ZIP's land).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = process.argv[2];
if (!SRC) { console.log("usage: node engine/tools/build-geo.mjs <folder with the Census files>"); process.exit(2); }
const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "geo");
fs.mkdirSync(OUT, { recursive: true });
const rows = (f, sep = "\t") => fs.readFileSync(path.join(SRC, f), "utf8").replace(/^\uFEFF/, "").split(/\r?\n/).filter(Boolean).map((l) => l.split(sep).map((x) => x.trim()));
const r4 = (x) => Math.round(Number(x) * 1e3) / 1e3;   // ~100 m: plenty for a search radius

// places: drop the legal suffix ("Fresno city" -> "Fresno"; "East Los Angeles CDP" -> "East Los Angeles")
const SUFFIX = / (city and borough|city and county|consolidated government \(balance\)|metropolitan government \(balance\)|unified government \(balance\)|urban county|metro government \(balance\)|city|town|village|borough|CDP|municipality|comunidad|zona urbana|corporation|plantation|government \(balance\))$/i;
// 2023 population of incorporated places (SUMLEV 162/170), keyed by the 7-digit place GEOID; CDPs have none
const pop = new Map();
if (fs.existsSync(path.join(SRC, "sub-est2023.csv")))
  for (const c of rows("sub-est2023.csv", ",").slice(1)) if (c[0] === "162" || c[0] === "170") pop.set(c[1] + c[3], Number(c[14]));
const places = {};
for (const c of rows("2024_Gaz_place_national.txt").slice(1)) {
  const [st, geoid, , name, lsad, , , , aland, , lat, lng] = c;
  if (!/^[A-Z]{2}$/.test(st) || !lat) continue;
  if (lsad === "57" && Number(aland) < 2) continue;     // tiny unincorporated places (CDPs under 2 sq mi): not where people say they shop
  (places[st] ??= []).push([name.replace(SUFFIX, "").trim(), r4(lat), r4(lng), Math.round(Number(aland)), pop.get(geoid) ?? null]);
}
const counties = {};
for (const c of rows("2024_Gaz_counties_national.txt").slice(1)) {
  const [st, fips, , name, , , , , lat, lng] = c;
  if (/^\d{5}$/.test(fips)) counties[fips] = [st, name, r4(lat), r4(lng)];
}
const best = {};
for (const c of rows("tab20_zcta520_county20_natl.txt", "|").slice(1)) {
  const zip = c[1], fips = c[9], part = Number(c[16]);
  if (!/^\d{5}$/.test(zip) || !/^\d{5}$/.test(fips)) continue;
  if (!best[zip] || part > best[zip][1]) best[zip] = [fips, part];
}
const zipCounty = {};
for (const [zip, [fips]] of Object.entries(best)) (zipCounty[zip.slice(0, 3)] ??= {})[zip.slice(3)] = fips;

const meta = (what, url) => ({ source: url, license: "Public domain (US Census Bureau, US Government work)", built: new Date().toISOString().slice(0, 10), what });
fs.writeFileSync(path.join(OUT, "places.json"), JSON.stringify({ meta: meta("places by state: [name, lat, lng, land sq mi, 2023 population or null]; population: https://www2.census.gov/programs-surveys/popest/datasets/2020-2023/cities/totals/sub-est2023.csv", "https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2024_Gazetteer/2024_Gaz_place_national.zip"), places }));
fs.writeFileSync(path.join(OUT, "counties.json"), JSON.stringify({ meta: meta("county FIPS -> [state, name, lat, lng]", "https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2024_Gazetteer/2024_Gaz_counties_national.zip"), counties }));
fs.writeFileSync(path.join(OUT, "zip-county.json"), JSON.stringify({ meta: meta("zip_county[first 3 digits][last 2 digits] = county FIPS (the county with most of the ZIP's land)", "https://www2.census.gov/geo/docs/maps-data/data/rel2020/zcta520/tab20_zcta520_county20_natl.txt"), zip_county: zipCounty }));
const n = (o) => Object.values(o).reduce((a, x) => a + (Array.isArray(x) ? x.length : Object.keys(x).length), 0);
console.log(`places ${n(places)}, counties ${Object.keys(counties).length}, zip->county ${n(zipCounty)}`);
for (const f of ["places.json", "counties.json", "zip-county.json"]) console.log(f, fs.statSync(path.join(OUT, f)).size, "bytes");
