// 390px no-overflow check on every route, as a desktop window and as a touch phone. Exits 1 on any overflow.
// Needs a running build (npm run preview) and the engine's playwright-core (engine/node_modules). Usage:
//   npm run check:390 [-- http://localhost:4302/]
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../engine/package.json', import.meta.url));
const { chromium } = require('playwright-core');
const BASE = process.argv[2] || 'http://localhost:4302/';
const routes = [
  '#/',
  '#/search',
  '#/run/lease-civic-accord-sf',
  '#/results/lease-civic-accord-sf',
  '#/results/new-rav4-camry-austin',
  '#/results/used-model3-modely-seattle',
  '#/results/lease-civic-accord-ca',
  '#/offer/lease-civic-accord-sf/o-0137',
  '#/compare/lease-civic-accord-sf',
  '#/how',
  '#/how/install',
  '#/disclaimer',
];
const b = await chromium.launch({ channel: 'chrome', headless: true });
let bad = 0;
for (const mobile of [false, true]) {
  const ctx = await b.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: mobile,
    hasTouch: mobile,
    deviceScaleFactor: mobile ? 2 : 1,
  });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(String(e)));
  for (const r of routes) {
    await p.goto(BASE + r);
    await p.waitForTimeout(1300);
    const o = await p.evaluate(() => {
      const W = document.documentElement.clientWidth;
      const wide = [...document.querySelectorAll('body *')]
        .filter((e) => {
          const r = e.getBoundingClientRect();
          return (
            r.width &&
            r.right > W + 1 &&
            getComputedStyle(e).position !== 'fixed' &&
            !e.closest('.nav, .leaflet-container, .trims, .tbl-wrap pre, .install-steps pre, #chat, .tray')
          );
        })
        .slice(0, 4)
        .map((e) => `${e.tagName.toLowerCase()}.${String(e.className).split(' ')[0]} →${Math.round(e.getBoundingClientRect().right)}`);
      return { sw: document.documentElement.scrollWidth, W, wide };
    });
    const ok = o.sw <= o.W && !o.wide.length;
    if (!ok) bad++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mobile ? 'touch' : 'desk '} ${r} ${o.sw}/${o.W} ${o.wide.join(' ')}`);
  }
  if (errs.length) {
    bad++;
    console.log('errors', errs);
  }
  await ctx.close();
}
await b.close();
process.exit(bad ? 1 : 0);
