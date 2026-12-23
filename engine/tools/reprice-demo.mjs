#!/usr/bin/env node
// Make the engine the single source of truth for the demo's money math.
//   py demo-data/generate.py && node engine/tools/reprice-demo.mjs        (python3 instead of py off Windows)
// 1. For every demo search: recompute each offer's true_cost (monthly_all_in, total, breakdown), the cost figures
//    inside catches, the derived loan payment, rank and rank_in_trim with rank/rank.mjs; rewrite the file in place.
// 2. Rebuild demo-data/chat-examples.json from the repriced numbers (generate.py --chat) and re-run its checks.
// 3. Verify: every offer, sent through the engine's scanner-row path (schema validation -> rankRows), must
//    reproduce the file's true_cost exactly. Exits non-zero on any difference.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { ENGINE } from "../lib/store.mjs";
import { repriceSearch, demoOfferToRow } from "../lib/demo.mjs";
import { validateRows } from "../lib/schema.mjs";
import { rankRows } from "../rank/rank.mjs";

const DEMO = path.resolve(ENGINE, "..", "demo-data");
const read = (f) => JSON.parse(fs.readFileSync(path.join(DEMO, f), "utf8"));
const write = (f, data) => fs.writeFileSync(path.join(DEMO, f), JSON.stringify(data, null, 1) + "\n");
const searches = read("searches.json");
const TODAY = "2026-12-22";   // the demo world's date (generate.py TODAY)

// 1. reprice
for (const s of searches) {
  // never price with silent defaults: every search must carry its own assumptions
  if (!s.assumptions || typeof s.assumptions.tax_rate !== "number") { console.error(`${s.id}: searches.json entry has no assumptions.tax_rate; refusing to reprice`); process.exit(1); }
  const offers = read(s.offers_file);
  const before = new Map(offers.map((o) => [o.id, o.true_cost.monthly_all_in]));
  const ranked = repriceSearch(offers, { ...s.assumptions, today: TODAY });
  write(s.offers_file, ranked);
  const moved = ranked.filter((o) => Math.abs(o.true_cost.monthly_all_in - before.get(o.id)) >= 0.005).length;
  console.log(`${s.offers_file}: ${ranked.length} offers repriced (${moved} changed), ${ranked.filter((o) => o.rank).length} ranked`);
}

// 2. chat answers from the final numbers + generate.py's own shape checks
const py = process.env.PYTHON || (process.platform === "win32" ? "py" : "python3");
const r = spawnSync(py, ["-I", path.join(DEMO, "generate.py"), "--chat"], { encoding: "utf8" });
process.stdout.write(r.stdout || "");
if (r.status !== 0 || !/CHAT REBUILT/.test(r.stdout || "")) {
  console.error("generate.py --chat failed (or is an old version that would regenerate everything):\n" + (r.stderr || r.error?.message || ""));
  process.exit(1);
}

// 3. verify through the scanner-row path
let n = 0, bad = 0;
for (const s of searches) {
  for (const o of read(s.offers_file)) {
    const { rows, errors } = validateRows([demoOfferToRow(o)]);
    if (errors.length) { bad++; console.log(o.id, "row invalid:", errors.join("; ")); continue; }
    const e = rankRows(rows, { ...s.assumptions, today: TODAY })[0];
    const same = e.true_cost.monthly_all_in === o.true_cost.monthly_all_in && e.true_cost.total === o.true_cost.total
      && JSON.stringify(e.true_cost.breakdown) === JSON.stringify(o.true_cost.breakdown)
      && (o.mode === "lease" || e.price.monthly === o.price.monthly);
    n++;
    if (!same) { bad++; if (bad <= 5) console.log("MISMATCH", o.id, JSON.stringify(o.true_cost), JSON.stringify(e.true_cost)); }
  }
}
console.log(`verify: ${n - bad}/${n} offers identical between the engine row path and demo-data${bad ? ` (${bad} differ)` : ""}`);
process.exit(bad ? 1 : 0);
