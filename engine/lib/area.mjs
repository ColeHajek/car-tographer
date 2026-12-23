import { MAKES } from "./parse-rules.mjs";
// Search areas (browser-safe: no Node APIs; the geography data is passed in).
//
// area = { include: [AreaPart, ...], exclude: [AreaPart, ...], text }
// AreaPart is ONE of:
//   { zip: "94103", radius_miles?: 50 }                 distance from the ZIP's centroid
//   { city: "Fresno", state?: "CA", radius_miles?: 25 } distance from the city (Census place)
//   { county: "San Diego", state: "CA" }                membership (by the dealer's ZIP or nearest ZIP centroid)
//   { state: "CA" }                                     membership
//   { region: "socal" }                                 membership in a named county list (engine/geo/regions.json)
//   { polygon: [[lat, lng], ...] }                      point in polygon (3+ points; several parts = multi-polygon)
// A point is in the area if it matches ANY include part and NO exclude part.
//
// makeGeo({ places, counties, zipCounty, zcta, regions }) builds the lookup object every function here takes.

export const DEFAULT_CITY_RADIUS = 25;
export const DEFAULT_ZIP_RADIUS = 50;
const STATES = { AL: "alabama", AK: "alaska", AZ: "arizona", AR: "arkansas", CA: "california", CO: "colorado", CT: "connecticut", DE: "delaware",
  DC: "district of columbia", FL: "florida", GA: "georgia", HI: "hawaii", ID: "idaho", IL: "illinois", IN: "indiana", IA: "iowa", KS: "kansas",
  KY: "kentucky", LA: "louisiana", ME: "maine", MD: "maryland", MA: "massachusetts", MI: "michigan", MN: "minnesota", MS: "mississippi",
  MO: "missouri", MT: "montana", NE: "nebraska", NV: "nevada", NH: "new hampshire", NJ: "new jersey", NM: "new mexico", NY: "new york",
  NC: "north carolina", ND: "north dakota", OH: "ohio", OK: "oklahoma", OR: "oregon", PA: "pennsylvania", RI: "rhode island", SC: "south carolina",
  SD: "south dakota", TN: "tennessee", TX: "texas", UT: "utah", VT: "vermont", VA: "virginia", WA: "washington", WV: "west virginia",
  WI: "wisconsin", WY: "wyoming", PR: "puerto rico" };
const STATE_BY_NAME = Object.fromEntries(Object.entries(STATES).map(([k, v]) => [v, k]));
const norm = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();

/** Build lookups from the raw data files (places.json, counties.json, zip-county.json, zcta.json, regions.json; all in engine/geo). */
export function makeGeo({ places = {}, counties = {}, zipCounty = {}, zcta = {}, regions = {} } = {}) {
  const placeByName = new Map();
  for (const [st, list] of Object.entries(places)) for (const [name, lat, lng, aland, pop = null] of list) {
    const k = norm(name);
    (placeByName.get(k) ?? placeByName.set(k, []).get(k)).push({ state: st, name, lat, lng, aland, pop });
  }
  const countyByName = new Map(), countyFips = {};
  for (const [fips, [st, name, lat, lng]] of Object.entries(counties)) {
    countyFips[fips] = { fips, state: st, name, lat, lng };
    const bare = norm(name.replace(/ (County|Parish|Borough|Census Area|Municipality|City and Borough|city)$/i, ""));
    for (const k of new Set([norm(name), bare])) (countyByName.get(k) ?? countyByName.set(k, []).get(k)).push(countyFips[fips]);
  }
  // regions -> set of county FIPS
  const regionSets = {}, regionByName = new Map();
  for (const [key, r] of Object.entries(regions)) {
    for (const n of [key.replace(/_/g, " "), ...(r.names ?? [])]) regionByName.set(norm(n), key);
  }
  for (const [key, r] of Object.entries(regions)) {
    const inState = Object.values(countyFips).filter((c) => c.state === r.state);
    let set;
    if (r.all_state_except) {
      const ex = new Set((regions[r.all_state_except]?.counties ?? []).map(norm));
      set = inState.filter((c) => !ex.has(norm(c.name.replace(/ County$/i, ""))));
    } else set = inState.filter((c) => (r.counties ?? []).map(norm).includes(norm(c.name.replace(/ County$/i, ""))));
    regionSets[key] = new Set(set.map((c) => c.fips));
  }
  // ZIP centroids (flatten the nested file) and a coarse grid for "nearest ZIP" lookups
  const zipPt = {}, grid = new Map();
  for (const [p, sub] of Object.entries(zcta)) for (const [q, [lat, lng]] of Object.entries(sub)) {
    const z = p + q; zipPt[z] = { lat, lng };
    const g = `${Math.floor(lat)}|${Math.floor(lng)}`; (grid.get(g) ?? grid.set(g, []).get(g)).push(z);
  }
  const zipFips = {};
  for (const [p, sub] of Object.entries(zipCounty)) for (const [q, f] of Object.entries(sub)) zipFips[p + q] = f;
  return { placeByName, countyByName, countyFips, regions, regionSets, regionByName, zipPt, zipFips, grid };
}

export function miles(a, b) {
  const t = (d) => (d * Math.PI) / 180, R = 3958.8;
  const dLat = t(b.lat - a.lat), dLng = t(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(t(a.lat)) * Math.cos(t(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Nearest ZIP centroid to a point (searches the 3x3 grid cells around it). */
export function nearestZip(geo, lat, lng) {
  let best = null, bd = Infinity;
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
    for (const z of geo.grid.get(`${Math.floor(lat) + i}|${Math.floor(lng) + j}`) ?? []) {
      const d = miles({ lat, lng }, geo.zipPt[z]);
      if (d < bd) { bd = d; best = z; }
    }
  }
  return best;
}

/** Facts about a point (a dealer): { lat, lng, zip?, state?, fips? }, completed from the data where possible. */
export function locate(geo, { lat = null, lng = null, zip = null, state = null } = {}) {
  let p = { lat, lng, zip, state, fips: null };
  if ((p.lat == null || p.lng == null) && zip && geo.zipPt[zip]) ({ lat: p.lat, lng: p.lng } = geo.zipPt[zip]);
  const z = zip && geo.zipFips[zip] ? zip : p.lat != null ? nearestZip(geo, p.lat, p.lng) : null;
  if (z) { p.fips = geo.zipFips[z] ?? null; p.zip ??= z; }
  if (!p.state && p.fips) p.state = geo.countyFips[p.fips]?.state ?? null;
  return p;
}

export function pointInPolygon(pt, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [yi, xi] = poly[i], [yj, xj] = poly[j];
    if ((yi > pt.lat) !== (yj > pt.lat) && pt.lng < ((xj - xi) * (pt.lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function edits(a, b, max = 2) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (Math.min(...cur) > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}
/** The closest Census place to a misspelled name (in a state when given): unique best within 2 edits, else null. */
export function suggestPlace(geo, name, state = null) {
  const k = norm(name);
  if (k.length < 4) return null;
  let best = null, bestD = 3, tie = false;
  for (const [key, list] of geo.placeByName) {
    if (key[0] !== k[0] && key[1] !== k[1]) continue;
    const d = edits(k, key);
    if (d > 2 || d > bestD) continue;
    const c = (state ? list.filter((x) => x.state === state) : list).sort((a, b) => b.aland - a.aland)[0];
    if (!c) continue;
    if (d < bestD) { best = c; bestD = d; tie = false; } else if (d === bestD && best && c.aland > best.aland * 4) best = c; else if (d === bestD) tie = true;
  }
  return best && !tie ? best : null;
}
/** Find a city: in the given state, else the largest place with that name. */
export function findCity(geo, name, state = null) {
  const c = cityCandidates(geo, name, state);
  return c[0] ?? null;
}
/** Places with this name (in the state when given), most populous first (land area when there is no population). */
export function cityCandidates(geo, name, state = null) {
  const c = geo.placeByName.get(norm(name)) ?? [];
  const size = (x) => x.pop ?? x.aland * 50;          // a CDP has no population estimate: about 50 people per sq mi of land
  return (state ? c.filter((x) => x.state === state) : c).slice().sort((a, b) => size(b) - size(a));
}
/**
 * A city name with no state: the clearly dominant place (3x the population of the next), or null with the options
 * to ask about ("Pasadena, CA or Pasadena, TX?"). -> { place } | { options: [{city, state, pop}] }
 */
export function pickCity(geo, name, hintState = null) {
  if (hintState) { const inHint = cityCandidates(geo, name, hintState); if (inHint.length) return { place: inHint[0] }; }
  const c = cityCandidates(geo, name).filter((x) => (x.pop ?? 0) >= 1000 || x.aland >= 5);
  const all = c.length ? c : cityCandidates(geo, name);
  if (all.length <= 1) return { place: all[0] ?? null };
  const size = (x) => x.pop ?? x.aland * 50;
  if (size(all[0]) >= 3 * size(all[1])) return { place: all[0] };
  // only the real contenders: within 3x of the biggest (Pasadena CA and TX, not a small Pasadena CDP in MD)
  return { options: all.filter((x) => size(x) * 3 >= size(all[0])).slice(0, 3).map((x) => ({ city: x.name, state: x.state, pop: x.pop })) };
}
// County names shared by several states: the one people usually mean when they give no state
const FAMOUS_COUNTY = { orange: "CA", cook: "IL", king: "WA", harris: "TX", dallas: "TX", wayne: "MI", fulton: "GA", travis: "TX", bexar: "TX",
  "san diego": "CA", "santa clara": "CA", "san bernardino": "CA", riverside: "CA", "los angeles": "CA", suffolk: "NY", nassau: "NY", westchester: "NY",
  "miami dade": "FL", broward: "FL", "palm beach": "FL", hillsborough: "FL", maricopa: "AZ", clark: "NV", hennepin: "MN", "prince georges": "MD",
  montgomery: "MD", fairfax: "VA", middlesex: "MA", allegheny: "PA", cuyahoga: "OH", franklin: "OH", "salt lake": "UT", multnomah: "OR", denver: "CO", tarrant: "TX" };
export function findCounty(geo, name, state = null) {
  if (!state) state = FAMOUS_COUNTY[norm(String(name).replace(/ county$/i, ""))] ?? null;
  const c = geo.countyByName.get(norm(String(name).replace(/ county$/i, ""))) ?? geo.countyByName.get(norm(name)) ?? [];
  const inSt = state ? c.filter((x) => x.state === state) : c;
  return inSt.length === 1 || (inSt.length && state) ? inSt[0] : inSt.length > 1 ? null : null;
}
export const stateCode = (s) => { const t = String(s ?? "").trim(); return STATES[t.toUpperCase()] ? t.toUpperCase() : STATE_BY_NAME[norm(t)] ?? null; };

/**
 * Validate and resolve an area. Unknown parts are reported and left out. Returns { area, errors } where the area's
 * parts carry their resolved data (_lat/_lng for distance parts, _fips for counties) for fast matching.
 */
export function validateArea(area, geo) {
  const errors = [];
  if (!area || typeof area !== "object" || Array.isArray(area)) return { area: null, errors: ["area must be an object"] };
  const out = { include: [], exclude: [], text: typeof area.text === "string" ? area.text.slice(0, 120) : null };
  for (const side of ["include", "exclude"]) {
    const list = Array.isArray(area[side]) ? area[side] : [];
    if (list.length > 25) errors.push(`area.${side}: at most 25 parts`);
    for (const [i, part] of list.slice(0, 25).entries()) {
      const r = resolvePart(part, geo);
      if (r.error) errors.push(`area.${side}[${i}]: ${r.error}`); else out[side].push(r.part);
    }
  }
  return { area: out, errors };
}

const radius = (v, d) => { const n = v == null ? d : Number(v); return Number.isFinite(n) && n >= 1 && n <= 300 ? n : null; };
export function resolvePart(part, geo) {
  if (!part || typeof part !== "object" || Array.isArray(part)) return { error: "must be an object" };
  const keys = Object.keys(part).filter((k) => !k.startsWith("_"));
  if (part.polygon !== undefined) {
    const poly = part.polygon;
    if (!Array.isArray(poly) || poly.length < 3 || poly.length > 500 || !poly.every((p) => Array.isArray(p) && p.length === 2 && p.every((x) => Number.isFinite(x)) && Math.abs(p[0]) <= 90 && Math.abs(p[1]) <= 180))
      return { error: "polygon must be 3-500 [lat, lng] points" };
    return { part: { polygon: poly.map(([a, b]) => [Number(a), Number(b)]) } };
  }
  if (part.zip !== undefined) {
    const z = String(part.zip);
    if (!/^\d{5}$/.test(z) || !geo.zipPt[z]) return { error: `unknown ZIP ${z}` };
    const r = radius(part.radius_miles, DEFAULT_ZIP_RADIUS);
    if (r === null) return { error: "radius_miles must be 1-300" };
    return { part: { zip: z, radius_miles: r, _lat: geo.zipPt[z].lat, _lng: geo.zipPt[z].lng } };
  }
  if (part.city !== undefined) {
    const st = part.state ? stateCode(part.state) : null;
    if (part.state && !st) return { error: `unknown state ${part.state}` };
    const b = COUNTY_ALIASES[norm(part.city)];
    if (b && (!st || st === b[1])) return resolvePart({ county: b[0], state: b[1] }, geo);
    const pk = st ? null : pickCity(geo, part.city);
    if (pk?.options) return { error: `ambiguous city ${part.city}: ${pk.options.map((o) => `${o.city}, ${o.state}`).join(" or ")}? Add the state`, ambiguous: pk.options };
    const c = st ? findCity(geo, part.city, st) : pk?.place;
    if (!c) { const s2 = suggestPlace(geo, part.city, st); return { error: `unknown city ${part.city}${st ? ", " + st : ""}${s2 ? ` (did you mean ${s2.name}, ${s2.state}?)` : ""}` }; }
    const r = radius(part.radius_miles, DEFAULT_CITY_RADIUS);
    if (r === null) return { error: "radius_miles must be 1-300" };
    return { part: { city: c.name, state: c.state, radius_miles: r, _lat: c.lat, _lng: c.lng } };
  }
  if (part.county !== undefined) {
    const st = part.state ? stateCode(part.state) : null;
    const c = findCounty(geo, part.county, st);
    if (!c) return { error: `unknown or ambiguous county ${part.county}${st ? ", " + st : " (add the state)"}` };
    return { part: { county: c.name.replace(/ County$/i, ""), state: c.state, _fips: c.fips } };
  }
  if (part.region !== undefined) {
    const key = geo.regions[part.region] ? part.region : geo.regionByName.get(norm(part.region));
    if (!key) return { error: `unknown region ${part.region} (known: ${Object.keys(geo.regions).join(", ")})` };
    return { part: { region: key } };
  }
  if (part.state !== undefined && keys.length === 1) {
    const st = stateCode(part.state);
    if (!st) return { error: `unknown state ${part.state}` };
    return { part: { state: st } };
  }
  return { error: `unknown area part ${JSON.stringify(part).slice(0, 80)}` };
}

/** Does a located point match one resolved part? */
export function partContains(part, pt, geo) {
  if (part.polygon) return pt.lat != null && pointInPolygon(pt, part.polygon);
  if (part._lat != null) return pt.lat != null && miles({ lat: part._lat, lng: part._lng }, pt) <= part.radius_miles;
  if (part._fips) return pt.fips === part._fips;
  if (part.region) {
    const poly = geo.regions[part.region]?.polygon;
    if (poly) return pt.lat != null && pointInPolygon(pt, poly);
    return !!pt.fips && geo.regionSets[part.region]?.has(pt.fips);
  }
  if (part.state) return pt.state === part.state;
  return false;
}
/** include minus exclude. `area` must come from validateArea. */
export function areaContains(area, pt, geo) {
  return area.include.some((p) => partContains(p, pt, geo)) && !area.exclude.some((p) => partContains(p, pt, geo));
}

/** A representative point, state and ZIP for an area (map hub, tax estimate, locator fallback). */
export function areaCenter(area, geo) {
  const p = area?.include?.[0];
  if (!p) return null;
  let lat, lng, state = p.state ?? null;
  if (p._lat != null) ({ _lat: lat, _lng: lng } = p);
  else if (p.polygon || geo.regions[p.region]?.polygon) { const poly = p.polygon ?? geo.regions[p.region].polygon; lat = poly.reduce((a, x) => a + x[0], 0) / poly.length; lng = poly.reduce((a, x) => a + x[1], 0) / poly.length; state ??= geo.regions[p.region]?.state ?? null; }
  else if (false) { lat = p.polygon.reduce((a, x) => a + x[0], 0) / p.polygon.length; lng = p.polygon.reduce((a, x) => a + x[1], 0) / p.polygon.length; }
  else if (p._fips) ({ lat, lng } = geo.countyFips[p._fips]);
  else {
    const fips = p.region ? [...(geo.regionSets[p.region] ?? [])] : Object.values(geo.countyFips).filter((c) => c.state === p.state).map((c) => c.fips);
    const cs = fips.map((f) => geo.countyFips[f]).filter(Boolean);
    if (!cs.length) return null;
    lat = cs.reduce((a, c) => a + c.lat, 0) / cs.length; lng = cs.reduce((a, c) => a + c.lng, 0) / cs.length;
    state ??= geo.regions[p.region]?.state ?? cs[0].state;
  }
  const zip = p.zip ?? nearestZip(geo, lat, lng);
  state ??= zip && geo.zipFips[zip] ? geo.countyFips[geo.zipFips[zip]]?.state : null;
  return { lat, lng, zip, state };
}

/** "in" for regions, counties, states and drawn areas; "near" for a city or ZIP with a radius (titles). */
export const areaPreposition = (area) => (area?.include?.length && area.include.every((p) => p.zip || p.city) ? "near" : "in");

/** Plain-language text for an area (summary card, results header). */
export function describeArea(area, geo) {
  if (area?.text) return area.text;
  const boro = (p) => Object.entries(COUNTY_ALIASES).find(([k, [c, st]]) => c === p.county && st === p.state && BOROUGHS.has(k));
  const title = (k) => k.replace(/\b\w/g, (c) => c.toUpperCase());
  const d = (p) => p.polygon ? "a drawn area" : p.zip ? `${p.zip} (${p.radius_miles} mi)` : p.city ? `${p.city}, ${p.state} (${p.radius_miles} mi)`
    : p.county ? (boro(p) ? `${title(boro(p)[0])}, ${p.state} (${p.county} County)` : `${p.county} County, ${p.state}`) : p.region ? (geo?.regions[p.region]?.label ?? p.region) : p.state;
  const inc = (area?.include ?? []).map(d).join(" + "), exc = (area?.exclude ?? []).map(d).join(", ");
  return exc ? `${inc}, excluding ${exc}` : inc;
}

/**
 * Rules parser for typed areas: "94103", "Oakland", "Fresno, CA", "Los Angeles County", "within 30 miles of Fresno",
 * "Southern California excluding San Diego", "Bay Area and Sacramento", "California". Returns an area or null.
 */
export function parseAreaText(text, geo, { hintState = null } = {}) {
  const raw = String(text ?? "").trim();
  if (!raw) return null;
  const [incText, ...excTexts] = raw.split(/\b(?:excluding|except(?: for)?|but not|not including|minus|without|other than)\b/i);
  const ctx = { state: null, hint: hintState, ambiguous: [] };
  const include = parseSide(incText, geo, ctx, false);
  const exclude = excTexts.flatMap((t) => parseSide(t, geo, ctx, true));
  // a city name in several states with no clear favorite: returned for the caller to ask about, never guessed
  if (!include.length) return ctx.ambiguous.length ? { include: [], exclude: [], text: raw.slice(0, 120), ambiguous: ctx.ambiguous } : null;
  return { include, exclude, text: raw.slice(0, 120), ...(ctx.ambiguous.length ? { ambiguous: ctx.ambiguous } : {}) };
}

// Common short names people type for a city (checked before state codes: "LA" means Los Angeles, not Louisiana)
const CITY_ALIASES = { sf: "San Francisco, CA", "san fran": "San Francisco, CA", sd: "San Diego, CA",
  dc: "Washington, DC", philly: "Philadelphia, PA", vegas: "Las Vegas, NV", nola: "New Orleans, LA", atl: "Atlanta, GA", chi: "Chicago, IL" };

const BOROUGHS = new Set(["brooklyn", "manhattan", "queens", "bronx", "staten island"]);
// car words are never places ("honda in LA" is not Houma, LA)
const CAR_WORDS = new RegExp("\\b(" + [...Object.keys(MAKES), ...Object.values(MAKES).flat(), "chevy", "vw", "car", "cars", "truck", "trucks", "suv", "suvs", "sedan", "lease", "leasing", "used", "new", "deal", "deals"]
  .map((x) => x.toLowerCase().replace(/[.*+?^${}()|[\]\\-]/g, "\\// Places people name that are counties, not Census places (NYC boroughs)")).join("|") + ")\\b", "gi");
// Places people name that are counties, not Census places (NYC boroughs)
const COUNTY_ALIASES = { la: ["Los Angeles", "CA"], "l a": ["Los Angeles", "CA"], "los angeles county": ["Los Angeles", "CA"],
  oc: ["Orange", "CA"], "o c": ["Orange", "CA"], "orange county": ["Orange", "CA"], "the oc": ["Orange", "CA"], brooklyn: ["Kings", "NY"], manhattan: ["New York", "NY"], queens: ["Queens", "NY"], bronx: ["Bronx", "NY"], "the bronx": ["Bronx", "NY"], "staten island": ["Richmond", "NY"] };

function parseSide(text, geo, ctx, isExclude) {
  const parts = [];
  // a radius phrase anywhere ("within 30 miles of X", "30 mi from X")
  const rad = /\b(?:within|in a|up to)?\s*(\d{1,3})\s*(?:mi|miles?)\b\s*(?:radius\s*)?(?:of|from|around)?/i.exec(text);
  const r = rad ? Number(rad[1]) : null;
  const chunks = text.replace(/\b(?:within|in a|up to)?\s*\d{1,3}\s*(?:mi|miles?)\b\s*(?:radius\s*)?(?:of|from|around)?/gi, " ")
    .split(/\s*(?:,|;|&|\band\b|\bor\b|\bplus\b|\/)\s*/i).map((c) => c.replace(/\b(actually|instead|wait|make it|change (it|that) to|switch to|move (it )?to|as (the )?(center|centre|middle)|centered (on|at)|or so|i guess|i think|like|about|roughly|maybe|max|tops|ish|please|thanks|radius|within|i live in|i'?m in|im in|live in|near|around|in|the|area of|close to|search|dealers?|only|anywhere in)\b/gi, " ").replace(/\s+/g, " ").trim()).filter(Boolean);
  // first pass: explicit states and regions set the context state
  for (const c of chunks) {
    const reg = geo.regionByName.get(norm(c));
    if (reg) ctx.state ??= geo.regions[reg].state;
    const al = CITY_ALIASES[norm(c)], ca = COUNTY_ALIASES[norm(c)];
    const st = al ? al.split(", ")[1] : ca ? ca[1] : stateCode(c);
    if (st) ctx.state ??= st;
  }
  for (let i = 0; i < chunks.length; i++) {
    chunks[i] = chunks[i].replace(CAR_WORDS, " ").replace(/\s+/g, " ").trim();
    if (!chunks[i]) continue;
    let c = CITY_ALIASES[norm(chunks[i])] ?? chunks[i];
    const next = chunks[i + 1];
    // "Fresno, CA" split by the comma: glue a following state code
    let st = null;
    if (c !== chunks[i]) { [c, st] = c.split(", "); }
    if (next && stateCode(next) && next.length <= 14 && !geo.regionByName.get(norm(c))) { st = stateCode(next); i++; }
    // "Austin TX" / "Reno Nevada": a trailing state after a place name
    if (!st && !stateCode(c) && !geo.regionByName.get(norm(c))) {
      const w = c.split(" ");
      for (const k of [3, 2, 1]) if (w.length > k && stateCode(w.slice(-k).join(" ")) && !COUNTY_ALIASES[norm(w.slice(-k).join(" "))] && !(k === 1 && /^(of)$/i.test(w[w.length - 2] ?? ""))) { st = stateCode(w.slice(-k).join(" ")); c = w.slice(0, -k).join(" "); break; }
    }
    if (st && typeof CITY_ALIASES[norm(c)] === "string") c = CITY_ALIASES[norm(c)];
    const boro = COUNTY_ALIASES[norm(c)];
    if (boro && (!st || st === boro[1])) { const p = resolvePart({ county: boro[0], state: boro[1] }, geo).part; if (p) { ctx.state ??= p.state; parts.push(p); continue; } }
    const zip = /\b(\d{5})\b/.exec(c);
    if (zip && geo.zipPt[zip[1]]) { parts.push(resolvePart({ zip: zip[1], radius_miles: r ?? DEFAULT_ZIP_RADIUS }, geo).part); continue; }
    const reg = geo.regionByName.get(norm(c));
    if (reg) { parts.push({ region: reg }); continue; }
    const cm = /^(.+?)\s+county$/i.exec(c);
    if (cm) { const p = resolvePart({ county: cm[1], state: st ?? ctx.state }, geo).part; if (p) { parts.push(p); continue; } }
    const sc = stateCode(c);
    if (sc && !st) { parts.push({ state: sc }); continue; }
    // in an exclusion next to a region/state, a bare name that is also a county means the county ("excluding San Diego")
    if (isExclude && !r) { const p = resolvePart({ county: c, state: st ?? ctx.state }, geo).part; if (p && (st ?? ctx.state)) { parts.push(p); continue; } }
    let city = (st ?? ctx.state) ? resolvePart({ city: c, state: st ?? ctx.state, radius_miles: r ?? DEFAULT_CITY_RADIUS }, geo).part : null;
    if (!city && !st) {
      const pick = pickCity(geo, c, ctx.hint);
      if (pick.options) { ctx.ambiguous.push({ name: c.replace(/\b\w/g, (x) => x.toUpperCase()), radius_miles: r ?? DEFAULT_CITY_RADIUS, options: pick.options }); continue; }
      if (pick.place) city = resolvePart({ city: pick.place.name, state: pick.place.state, radius_miles: r ?? DEFAULT_CITY_RADIUS }, geo).part;
    }
    if (city) { ctx.state ??= city.state; parts.push(city); continue; }
    // a typo with a known state ("Torrence, CA"): the one close Census place name (edit distance <= 2)
    const fix = (st ?? ctx.state) ? suggestPlace(geo, c, st ?? ctx.state) : null;
    if (fix) { const p = resolvePart({ city: fix.name, state: fix.state, radius_miles: r ?? DEFAULT_CITY_RADIUS }, geo).part; if (p) { ctx.state ??= p.state; parts.push(p); continue; } }
    // a consolidated city-county ("Carson City, NV") or a county named without the word "county"
    const cty = resolvePart({ county: c, state: st ?? ctx.state ?? undefined }, geo).part;
    if (cty) { ctx.state ??= cty.state; parts.push(cty); continue; }
  }
  return parts.filter(Boolean);
}

/** Strip the resolved helper fields before sending an area over the wire or storing it. */
export const plainArea = (area) => area && ({ include: area.include.map(strip), exclude: area.exclude.map(strip), text: area.text ?? null });
const strip = (p) => Object.fromEntries(Object.entries(p).filter(([k]) => !k.startsWith("_")));
