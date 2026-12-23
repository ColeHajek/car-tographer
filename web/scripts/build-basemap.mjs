// Offline outline basemap, used when street tiles can't load (for example a host whose CSP blocks remote images).
// Writes public/data/basemap/: states.json + counties.json (us-atlas TopoJSON, US Census Bureau cartographic
// boundaries, 1:10m) and places.json (larger Census places for map labels, from the geography pack).
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const out = join(root, 'public', 'data', 'basemap');

export function buildBasemap() {
  mkdirSync(out, { recursive: true });
  const atlas = join(root, 'node_modules', 'us-atlas');
  if (!existsSync(join(atlas, 'states-10m.json'))) throw new Error('us-atlas is missing: run npm install in web/');
  copyFileSync(join(atlas, 'states-10m.json'), join(out, 'states.json'));
  copyFileSync(join(atlas, 'counties-10m.json'), join(out, 'counties.json'));
  // Labels: places with at least 15k people, biggest first, as [name, lat, lng, pop].
  const placesFile = join(root, 'public', 'data', 'geo-places.json');
  let labels = [];
  if (existsSync(placesFile)) {
    const { places } = JSON.parse(readFileSync(placesFile, 'utf8'));
    for (const [, list] of Array.isArray(places) ? places : Object.entries(places || {}))
      for (const p of list) if (p[4] >= 15000 && isFinite(p[1]) && isFinite(p[2])) labels.push([p[0], p[1], p[2], p[4]]);
    labels.sort((a, b) => b[3] - a[3]);
  }
  writeFileSync(join(out, 'places.json'), JSON.stringify(labels));
  console.log(`[basemap] state + county outlines, ${labels.length} place labels`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) buildBasemap();
