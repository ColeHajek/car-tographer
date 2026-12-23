// Dealer discovery from a locally installed dealer directory (dealers.json, osm/dealers-osm.json under directory/): no maker
// locator, no model call. This release ships NO dealer directory: directory/ holds only the opt-out list, every
// function here works with the files missing (no rows), and hasDirectory() is false, so searches need dealer_urls.
// If directory files are present, they are merged HERE, at run time, on the user's machine (nothing is published).
// Filters: a search area (lib/area.mjs), makes, or exact directory ids.
import fs from "node:fs";
import path from "node:path";
import { ENGINE } from "./store.mjs";
import { isBlocklisted, isProxyHost, isOptedOut, hostMatches } from "../browser/policy.mjs";
import { makeGeo, validateArea, areaCenter, miles } from "./area.mjs";
import { prepareRows, filterRows, NO_DIRECTORY_MSG } from "./directory-filter.mjs";

export { miles, NO_DIRECTORY_MSG };
const DIR = path.join(ENGINE, "..", "directory");
const GEO = path.join(ENGINE, "geo");
let cache = null, geoCache = null;

const readJson = (p) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : null);

/** Geography lookups (Census places, counties, ZIP->county, ZIP centroids, region presets) from engine/geo. Cached. */
export function loadGeo(dir = DIR) {
  if (geoCache && geoCache.dir === dir) return geoCache.geo;
  const g = (f) => readJson(path.join(GEO, f));
  const geo = makeGeo({ places: g("places.json")?.places, counties: g("counties.json")?.counties, zipCounty: g("zip-county.json")?.zip_county,
    zcta: (g("zcta.json") ?? readJson(path.join(dir, "zcta.json")))?.zcta, regions: g("regions.json")?.regions });
  geoCache = { dir, geo };
  return geo;
}

export function loadDirectory(dir = DIR) {
  if (cache && cache.dir === dir) return cache;
  const read = (f) => readJson(path.join(dir, f));
  const main = read("dealers.json"), osm = read("osm/dealers-osm.json"), opt = read("optout.json");
  const removed = (opt?.entries ?? []).map((e) => e.domain.toLowerCase());
  const geo = loadGeo(dir);
  const rows = prepareRows([...(main?.dealers ?? []), ...(osm?.dealers ?? [])], geo);
  const zcta = {};
  for (const [z, p] of Object.entries(geo.zipPt)) zcta[z] = [p.lat, p.lng];
  cache = { dir, rows, zcta, removed, geo, has: { main: !!main, osm: !!osm } };
  return cache;
}

/** True only when a dealer directory file is installed. This release ships none, so this is false by default. */
export const hasDirectory = (dir = DIR) => { const d = loadDirectory(dir); return d.has.main || d.has.osm; };

const hostKey = (u) => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ""); } catch { return null; } };
const visitable = (d, r) => {
  const h = hostKey(r.website);
  return h && !(d.removed.some((x) => hostMatches(h, x)) || isBlocklisted(r.website) || isProxyHost(r.website) || isOptedOut(r.website)) ? h : null;
};
const out = (r, dist) => ({ id: r.id, name: r.name, city: r.city, state: r.state ?? r._pt?.state ?? null, zip: r.zip ?? r._pt?.zip ?? null, lat: r.lat, lng: r.lng, website: r.website, makes: r.makes,
  distance_miles: dist, source: r.source });

/**
 * Dealers in a search area that sell the given makes and have a website Car-tographer may visit.
 *   findDealers({ area: {include, exclude, text}, makes, max, dealer_ids, exclude_dealer_ids })
 *   findDealers({ zip, radius_miles, makes, max })                       (older form, still accepted)
 * With dealer_ids: exactly those directory dealers (that have a visitable website), area ignored.
 * exclude_dealer_ids are always removed.
 * Returns { dealers: [{id, name, city, state, zip, lat, lng, website, makes, distance_miles, source}], nearby_without_website,
 *           center, total_with_website, unknown_ids?, area_errors? }.
 */
export function findDealers({ zip, radius_miles = 50, area = null, makes = [], max = 40, dealer_ids = null, exclude_dealer_ids = null }, dir) {
  const d = loadDirectory(dir);
  const geo = d.geo;
  const none = d.has.main || d.has.osm ? {} : { no_directory: true, message: NO_DIRECTORY_MSG };
  if (!area && zip) area = { include: [{ zip, radius_miles }], exclude: [] };
  let resolved = null, center = null;
  if (dealer_ids?.length) {
    const known = new Set(d.rows.map((r) => r.id));
    const unknown = dealer_ids.filter((id) => !known.has(id));
    const rows = filterRows(d.rows, { ids: dealer_ids, exclude_ids: exclude_dealer_ids }, geo);
    const ok = [], seen = new Set();
    let noSite = 0;
    for (const r of rows) {
      if (!r.website) { noSite++; continue; }
      const h = visitable(d, r);
      if (!h || seen.has(h)) continue;
      seen.add(h); ok.push(out(r, null));
    }
    const pts = ok.filter((r) => r.lat != null);
    center = pts.length ? { lat: pts.reduce((a, r) => a + r.lat, 0) / pts.length, lng: pts.reduce((a, r) => a + r.lng, 0) / pts.length } : null;
    return { dealers: ok.slice(0, max), nearby_without_website: noSite, center, total_with_website: ok.length, ...(unknown.length ? { unknown_ids: unknown } : {}), ...none };
  }
  const v = validateArea(area, geo);
  resolved = v.area;
  if (!resolved?.include.length) return { dealers: [], nearby_without_website: 0, center: null, error: v.errors[0] ?? (zip ? `ZIP ${zip} not in the Census ZIP list` : "no search area"), area_errors: v.errors, ...none };
  const c = areaCenter(resolved, geo);
  center = c ? { lat: c.lat, lng: c.lng } : null;
  const rows = filterRows(d.rows, { area: resolved, makes, exclude_ids: exclude_dealer_ids }, geo);
  const near = rows.map((r) => ({ r, dist: center && r._pt.lat != null ? Math.round(miles(center, r._pt) * 10) / 10 : null }))
    .sort((a, b) => (a.dist ?? 1e9) - (b.dist ?? 1e9));
  const ok = [], seen = new Set();
  let noSite = 0;
  for (const { r, dist } of near) {
    if (!r.website) { noSite++; continue; }
    const h = visitable(d, r);
    if (!h || seen.has(h)) continue;
    seen.add(h); ok.push(out(r, dist));
  }
  return { dealers: ok.slice(0, max), nearby_without_website: noSite, center, total_with_website: ok.length, ...(v.errors.length ? { area_errors: v.errors } : {}), ...none };
}

export const _resetDirectoryCache = () => { cache = null; geoCache = null; };
