// Browser-safe directory filtering (no Node APIs). The UI can import this file directly:
//   import { makeGeo } from "./area.mjs";
//   import { filterRows, prepareRows } from "./directory-filter.mjs";
//   const geo = makeGeo({ zcta: (await fetch("engine/geo/zcta.json").then(r => r.json())).zcta,
//                         zipCounty: (await fetch("engine/geo/zip-county.json").then(r => r.json())).zip_county, ... });
//   const rows = prepareRows(directoryRows, geo);
// This release ships no dealer directory (directory/ holds only the opt-out list); the code works on any rows given.
//   filterRows(rows, { bbox: [south, west, north, east], states: ["CA"], makes: ["Honda"], area, has_website: true }, geo)
// Every row keeps its stable directory `id`; send chosen ids to POST /api/search as dealer_ids / exclude_dealer_ids.
import { locate, areaContains, miles } from "./area.mjs";

/** What intake, estimate and search say when no dealer directory is installed (this release ships none). */
export const NO_DIRECTORY_MSG = "No built-in dealer directory in this version: add the dealer websites you want searched";

/** Add _pt = {lat, lng, zip, state, fips} to each row once (position from the row, else its ZIP centroid). */
export function prepareRows(rows, geo) {
  return rows.map((r) => (r._pt ? r : { ...r, _pt: locate(geo, { lat: r.lat, lng: r.lng, zip: r.zip, state: r.state }) }));
}

/**
 * Filter prepared rows. All given filters must match:
 *   bbox [south, west, north, east]; states ["CA"]; makes ["Honda"] (any); area (from validateArea); ids [..];
 *   exclude_ids [..]; has_website true|false.
 * Rows with no known position fail bbox/area filters.
 */
export function filterRows(rows, { bbox = null, states = null, makes = null, area = null, ids = null, exclude_ids = null, has_website = null } = {}, geo = null) {
  const want = makes?.length ? makes.map((m) => m.toLowerCase()) : null;
  const st = states?.length ? new Set(states.map((s) => s.toUpperCase())) : null;
  const idSet = ids ? new Set(ids) : null, exSet = exclude_ids ? new Set(exclude_ids) : null;
  return rows.filter((r) => {
    const p = r._pt ?? { lat: r.lat, lng: r.lng, state: r.state };
    if (idSet && !idSet.has(r.id)) return false;
    if (exSet && exSet.has(r.id)) return false;
    if (has_website === true && !r.website) return false;
    if (has_website === false && r.website) return false;
    if (st && !st.has(String(r.state ?? p.state ?? "").toUpperCase())) return false;
    if (want && !(r.makes ?? []).some((m) => want.includes(m.toLowerCase()))) return false;
    if (bbox) {
      if (p.lat == null) return false;
      const [s, w, n, e] = bbox;
      if (p.lat < s || p.lat > n || (w <= e ? p.lng < w || p.lng > e : p.lng < w && p.lng > e)) return false;
    }
    if (area && (p.lat == null || !areaContains(area, p, geo))) return false;
    return true;
  });
}

/** Distance in miles from a point to a row (null without a position). */
export const rowMiles = (row, pt) => (row._pt?.lat != null && pt ? Math.round(miles(pt, row._pt) * 10) / 10 : null);
