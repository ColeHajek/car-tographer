// Unit tests for the UI's pure logic (web/src/logic.js). Run: npm test (node --test; no browser needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { repriceOffer, dealersInArea, scoreDemos, withinLimits, rankIfAdded } from '../src/logic.js';
import { makeGeo, validateArea } from '../../engine/lib/area.mjs';
import { estimateTaxRate } from '../../engine/lib/intake-rules.mjs';

const demo = (f) => JSON.parse(readFileSync(new URL(`../../demo-data/${f}`, import.meta.url), 'utf8'));
const searches = demo('searches.json');
const zipState = (z) => (z ? (estimateTaxRate(String(z))?.state ?? null) : null);

test('re-pricing adds the mileage overage for a 12,000 mi/yr driver on a 10,000 mi lease', () => {
  const sf = searches.find((s) => s.id === 'lease-civic-accord-sf');
  const o = structuredClone(demo('offers-lease-civic-accord-sf.json').find((x) => x.id === 'o-0137'));
  const before = o.true_cost.monthly_all_in;
  repriceOffer(o, sf.assumptions, { ...sf.assumptions, miles_per_year: 12000 });
  const fee = o.price.excess_mile_fee ?? 0.25,
    years = o.price.term_months / 12;
  assert.equal(o.true_cost.breakdown.mileage_penalty, Math.round(2000 * years * fee)); // 2,000 extra miles a year at the lease's rate
  assert.ok(o.true_cost.monthly_all_in > before);
});

test('re-pricing with the same assumptions changes nothing', () => {
  const sf = searches.find((s) => s.id === 'lease-civic-accord-sf');
  const o = structuredClone(demo('offers-lease-civic-accord-sf.json')[0]);
  const before = structuredClone(o.true_cost);
  repriceOffer(o, sf.assumptions, { ...sf.assumptions });
  assert.deepEqual(o.true_cost, before);
});

test('the area filter keeps only dealers inside a drawn polygon', () => {
  const geo = makeGeo({});
  const area = validateArea(
    {
      include: [
        {
          polygon: [
            [37.9, -122.6],
            [37.9, -122.2],
            [37.6, -122.2],
            [37.6, -122.6],
          ],
        },
      ],
      exclude: [],
    },
    geo,
  ).area;
  const ids = dealersInArea(
    [
      { id: 'in', lat: 37.77, lng: -122.42 },
      { id: 'out', lat: 37.33, lng: -121.89 },
      { id: 'nopos', lat: null, lng: null },
    ],
    area,
    geo,
  );
  assert.deepEqual([...ids], ['in']);
});

test('demo choice ranks shared models first, then the same state', () => {
  const rav4 = scoreDemos(
    { deal: 'lease', vehicles: [{ make: 'Toyota', model: 'RAV4' }] },
    searches,
    { state: 'AZ', zip: null, bay: false },
    zipState,
  );
  assert.equal(rav4[0].x.id, 'new-rav4-camry-austin');
  assert.equal(rav4[0].match, false); // models match, the state doesn't
  const socal = scoreDemos(
    { deal: 'lease', vehicles: [{ make: 'Honda', model: 'Accord' }] },
    searches,
    { state: 'CA', zip: null, bay: false },
    zipState,
  );
  assert.equal(socal[0].x.id, 'lease-civic-accord-sf'); // the only California example (same models, same state)
  assert.equal(socal[0].match, true);
});

test('limits: purchases are capped by out the door, leases are not; odometer and year apply', () => {
  const buy = { mode: 'new', price: { sale_price: 19500, due_at_signing: 0 }, vehicle: {} };
  assert.equal(withinLimits(buy, { maxPrice: 20000 }, 400, 22102), false); // sale price fits, out the door doesn't
  assert.equal(withinLimits(buy, { maxPrice: 23000 }, 400, 22102), true);
  const lease = { mode: 'lease', price: { due_at_signing: 1999 }, vehicle: {} };
  assert.equal(withinLimits(lease, { maxPrice: 1000 }, 330, null), true);
  assert.equal(withinLimits(lease, { maxDue: 1000 }, 330, null), false);
  assert.equal(withinLimits(lease, { maxMonthly: 300 }, 330, null), false);
  const used = { mode: 'used', price: { sale_price: 18000 }, vehicle: { mileage: 63030, year: 2020 } };
  assert.equal(withinLimits(used, { maxMiles: 60000 }, 400, 19800), false);
  assert.equal(withinLimits(used, { minYear: 2021 }, 400, 19800), false);
  assert.equal(withinLimits(used, { maxMiles: 70000, minYear: 2019 }, 400, 19800), true);
});

test('an added quote is placed by its true monthly cost, not behind cheaper loyalty-only offers', () => {
  const o = (rank, m) => ({ rank, true_cost: { monthly_all_in: m } });
  // #1-#10 anyone can get (up to $354), #11-#14 at $356, then loyalty-only offers that are cheaper
  const list = [
    ...Array.from({ length: 10 }, (_, i) => o(i + 1, 300 + i * 6)),
    o(11, 356),
    o(12, 356),
    o(13, 356),
    o(14, 356),
    o(15, 290),
    o(16, 320),
  ];
  assert.equal(rankIfAdded(list, 354), 11); // the live-test repro: $354 belongs before the $356 rows
  assert.equal(rankIfAdded(list, 100), 1);
  assert.equal(rankIfAdded(list, 999), 15); // after every unconditional offer, before the conditional group
  assert.equal(rankIfAdded([...list, o(null, 1)], 354), 11); // unranked (gone) offers don't count
  assert.equal(rankIfAdded([], 354), 1);
});
