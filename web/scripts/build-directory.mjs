// Builds the map picker's pin files from the public dealer directory (../directory) and the engine's geography.
// Output (public/data/dir/):
//   index.json        states (bbox, counts), makes list, opted-out domains, region presets, source dates
//   cc0/<ST>.json     rows from directory/dealers.json (CC0 1.0)
//   osm/<ST>.json     rows from directory/osm/dealers-osm.json (ODbL 1.0, © OpenStreetMap contributors) + LICENSE.md
// and public/data/geo-core.json (counties, region presets) + geo-places.json (Census places, ZIP centroids) so areas work in the browser.
// The two sources stay in separate files: nothing merged is published (see engine/lib/directory.mjs).
// Row: [id, lat, lng, name, city, [makeIdx...], websiteHost|null, countyFips|null, zip|null]
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeGeo, locate } from '../../engine/lib/area.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..');
const out = join(here, '..', 'public', 'data');
const dirOut = join(out, 'dir');
const read = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null);

export function buildDirectory() {
  const main = read(join(repo, 'directory', 'dealers.json'));
  const osm = read(join(repo, 'directory', 'osm', 'dealers-osm.json'));
  const opt = read(join(repo, 'directory', 'optout.json'));
  const zcta = read(join(repo, 'directory', 'zcta.json'))?.zcta;
  // the engine's geography folder (engine/geo; engine/data/geo in older checkouts)
  const G = (f) => read(join(repo, 'engine', 'geo', f)) ?? read(join(repo, 'engine', 'data', 'geo', f));
  const places = G('places.json')?.places,
    counties = G('counties.json')?.counties,
    zipCounty = G('zip-county.json')?.zip_county,
    regions = G('regions.json')?.regions;
  rmSync(dirOut, { recursive: true, force: true });
  if (!main && !osm) {
    console.log('[directory] no directory files; the map picker will say so');
    return;
  }
  const geo = makeGeo({ places, counties, zipCounty, zcta, regions });
  const makes = [],
    makeIdx = new Map();
  const mk = (m) => {
    if (!makeIdx.has(m)) {
      makeIdx.set(m, makes.length);
      makes.push(m);
    }
    return makeIdx.get(m);
  };
  const host = (u) => {
    try {
      return new URL(u).hostname.toLowerCase().replace(/^www\./, '');
    } catch {
      return null;
    }
  };
  const removed = (opt?.entries ?? []).filter((e) => e.level === 'remove_listing').map((e) => e.domain.toLowerCase());
  const states = {};
  let bytes = 0,
    rowsOut = 0;
  for (const [lic, file] of [
    ['cc0', main],
    ['osm', osm],
  ]) {
    if (!file) continue;
    const byState = {};
    for (const r of file.dealers) {
      const h = r.website ? host(r.website) : null;
      if (h && removed.some((d) => h === d || h.endsWith('.' + d))) continue;
      const p = locate(geo, { lat: r.lat, lng: r.lng, zip: r.zip, state: r.state });
      if (p.lat == null || p.lng == null) continue;
      const st =
        (r.state || p.state || 'XX')
          .toUpperCase()
          .replace(/[^A-Z]/g, '')
          .slice(0, 2) || 'XX';
      (byState[st] ??= []).push([
        r.id,
        +p.lat.toFixed(5),
        +p.lng.toFixed(5),
        r.name,
        r.city ?? null,
        (r.makes ?? []).map(mk),
        h,
        p.fips ?? null,
        r.zip ?? p.zip ?? null,
      ]);
    }
    mkdirSync(join(dirOut, lic), { recursive: true });
    for (const [st, rows] of Object.entries(byState)) {
      const s = (states[st] ??= { bbox: [90, 180, -90, -180], cc0: 0, osm: 0, web: 0 });
      for (const r of rows) {
        s.bbox = [Math.min(s.bbox[0], r[1]), Math.min(s.bbox[1], r[2]), Math.max(s.bbox[2], r[1]), Math.max(s.bbox[3], r[2])];
        if (r[6]) s.web++;
      }
      s[lic] += rows.length;
      rowsOut += rows.length;
      const json = JSON.stringify({ state: st, license: lic === 'osm' ? 'ODbL-1.0 (c) OpenStreetMap contributors' : 'CC0-1.0', rows });
      writeFileSync(join(dirOut, lic, `${st}.json`), json);
      bytes += json.length;
    }
  }
  if (osm && existsSync(join(repo, 'directory', 'osm', 'LICENSE.md')))
    copyFileSync(join(repo, 'directory', 'osm', 'LICENSE.md'), join(dirOut, 'osm', 'LICENSE.md'));
  const neverVisit = (opt?.entries ?? []).map((e) => e.domain.toLowerCase());
  const regionList = Object.fromEntries(Object.entries(regions ?? {}).map(([k, r]) => [k, { label: r.label, state: r.state }]));
  writeFileSync(
    join(dirOut, 'index.json'),
    JSON.stringify({
      makes,
      states,
      never_visit: neverVisit,
      regions: regionList,
      retrieved: main?.meta?.retrieved ?? osm?.meta?.retrieved ?? null,
    }),
  );
  // Geography for areas in the browser: counties + regions (region/county membership), and Census places + ZIP
  // centroids (only needed to place a typed city or ZIP; loaded on demand).
  if (counties && regions) writeFileSync(join(out, 'geo-core.json'), JSON.stringify({ counties, regions }));
  if (places && zcta) {
    const g = JSON.stringify({ places, zcta, zipCounty });
    writeFileSync(join(out, 'geo-places.json'), g);
    console.log(`[directory] geo-places.json ${(g.length / 1024).toFixed(0)} KB`);
  }
  console.log(`[directory] ${rowsOut} pins in ${Object.keys(states).length} states, ${(bytes / 1024).toFixed(0)} KB`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) buildDirectory();
