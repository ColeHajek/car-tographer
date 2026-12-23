// Real-model recall check on the local fictional dealer fixture (test/fixtures/dtw-site.mjs). Spends a little usage.
//   node engine/test/fixture-recall.mjs [scan_model]          default haiku
// Writes a reference run (the 16 known offers) and a real efficient-scan run, then prints compare-runs.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dtwSite, EXPECTED } from "./fixtures/dtw-site.mjs";
import { Run } from "../server/pipeline.mjs";
import { RUNS } from "../lib/store.mjs";

process.env.CAR_TOGRAPHER_TEST_ALLOW_LOCAL = "1";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const scanModel = process.argv[2] ?? "haiku";
const D = await dtwSite();
const site = `http://dtw.test:${D.port}/`;

// reference run: the known offers
const refId = "fixture-dtw-reference";
fs.mkdirSync(path.join(RUNS, refId), { recursive: true });
fs.writeFileSync(path.join(RUNS, refId, "dealers.jsonl"), JSON.stringify({ id: "d-001", name: "Ashgrove Motors", website: site }) + "\n");
fs.writeFileSync(path.join(RUNS, refId, "rows_A.jsonl"), EXPECTED.map(([model, trim, mo, das, loy]) => JSON.stringify({ dealer_id: "d-001", status: "OFFER",
  mode: "lease", make: "Honda", model, trim, monthly: mo, due_at_signing: das, term_months: 36, eligibility: loy ? "loyalty" : "none" })).join("\n") + "\n");

const dfetch = async (u, o) => { const x = new URL(u); return fetch(`http://127.0.0.1:${D.port}${x.pathname}`, { ...o, headers: { ...(o?.headers ?? {}), "x-host": x.host } }); };
const run = new Run({ mode: "lease", zip: "90012", radius_miles: 50, vehicles: ["Honda Civic", "Honda Accord"], tax_rate: 0.0975, agents: 1,
  model: "haiku", scan_mode: "fast", scan_model: scanModel, dealer_urls: [site] },
  { browserOptions: { headless: true, launchArgs: ["--host-resolver-rules=MAP * 127.0.0.1"], policyOptions: { minDelayMs: 300, fetchImpl: dfetch } } });
const t0 = Date.now();
await run.start();
D.close();
console.log(`efficient run ${run.id}: ${run.state}, ${Math.round((Date.now() - t0) / 1000)} s, fallback: ${run.events.some((e) => /agent fallback/.test(e.message ?? ""))}`);
for (const e of run.events.filter((e) => e.type === "log" && /fallback|not ranked/.test(e.message))) console.log("  log:", e.message.slice(0, 200));
console.log(execFileSync(process.execPath, [path.join(HERE, "..", "tools", "compare-runs.mjs"), refId, run.id], { encoding: "utf8" }));
const r = run.allRows().filter((x) => x.status === "OFFER");
console.log("customer_cash_due set on", r.filter((x) => x.customer_cash_due != null).length, "rows; due_at_signing values:", [...new Set(r.map((x) => x.due_at_signing))].join(", "));
