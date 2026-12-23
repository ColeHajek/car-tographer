// Copies ../demo-data/*.json into public/data (minified).
import { readdirSync, mkdirSync, copyFileSync, existsSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const real = join(root, '..', 'demo-data');
const out = join(root, 'public', 'data');
if (!existsSync(join(real, 'searches.json'))) throw new Error('demo-data/searches.json is missing: the demo needs ../demo-data');
const src = real;
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
let n = 0;
// Minify while copying: the source files are pretty-printed for humans; the site only needs the data.
let bytesIn = 0,
  bytesOut = 0;
for (const f of readdirSync(src))
  if (f.endsWith('.json')) {
    const raw = readFileSync(join(src, f), 'utf8'),
      min = JSON.stringify(JSON.parse(raw));
    writeFileSync(join(out, f), min);
    bytesIn += Buffer.byteLength(raw);
    bytesOut += Buffer.byteLength(min);
    n++;
  }
console.log(`[copy-data] minified ${(bytesIn / 1024).toFixed(0)} KB -> ${(bytesOut / 1024).toFixed(0)} KB`);
console.log(`[copy-data] ${n} json files from demo-data/`);
// The in-app Disclaimer page (#/disclaimer) renders ./DISCLAIMER.md when the repo has the clean public text
// (docs/DISCLAIMER.md or a root DISCLAIMER.md). Internal drafts are never shipped;
// without a clean file the page shows its built-in text.
const pubDisc = join(root, 'public', 'DISCLAIMER.md');
const clean = [join(root, '..', 'docs', 'DISCLAIMER.md'), join(root, '..', 'DISCLAIMER.md')].find((p) => existsSync(p));
if (clean) {
  copyFileSync(clean, pubDisc);
  console.log('[copy-data] DISCLAIMER.md from', clean);
} else {
  rmSync(pubDisc, { force: true });
  console.log('[copy-data] no clean DISCLAIMER.md yet; the page uses its built-in text');
}
// The browser geography pack (Census data from engine/geo). This release ships no dealer directory.
const { buildGeo } = await import('./build-geo.mjs');
buildGeo();
// Outline basemap for pages where street tiles are blocked.
const { buildBasemap } = await import('./build-basemap.mjs');
buildBasemap();
