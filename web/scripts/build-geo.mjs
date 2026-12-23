// Builds the browser geography pack from the engine's Census geography (engine/geo), so search areas work in the browser:
//   public/data/geo-core.json    counties + region presets (region and county membership)
//   public/data/geo-places.json  Census places + ZIP centroids + ZIP->county (only needed to place a typed city or ZIP)
// This release ships no dealer directory, so no dealer pins are built.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..');
const out = join(here, '..', 'public', 'data');
const read = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null);

export function buildGeo() {
  const G = (f) => read(join(repo, 'engine', 'geo', f));
  const places = G('places.json')?.places,
    counties = G('counties.json')?.counties,
    zipCounty = G('zip-county.json')?.zip_county,
    regions = G('regions.json')?.regions,
    zcta = G('zcta.json')?.zcta;
  mkdirSync(out, { recursive: true });
  if (counties && regions) writeFileSync(join(out, 'geo-core.json'), JSON.stringify({ counties, regions }));
  if (places && zcta) {
    const g = JSON.stringify({ places, zcta, zipCounty });
    writeFileSync(join(out, 'geo-places.json'), g);
    console.log(`[geo] geo-places.json ${(g.length / 1024).toFixed(0)} KB`);
  } else console.log('[geo] engine/geo is incomplete; typed cities and ZIPs are checked by the engine instead');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) buildGeo();
