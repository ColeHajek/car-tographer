// Real-model smoke test (spends a little usage): one scan worker, through the provider interface, against the
// local fictional dealer site from browser-test.mjs. No external sites are visited.
//   node engine/test/agent-smoke.mjs [provider] [model]      default: claude-code haiku
import fs from "node:fs";
import path from "node:path";
import { fixtureSite } from "./browser-test.mjs";
import { Run } from "../server/pipeline.mjs";
import { readJsonl } from "../lib/store.mjs";
import { rankRows } from "../rank/rank.mjs";
import { makeToolset } from "../tools/registry.mjs";

const [provider = "claude-code", model = "haiku"] = process.argv.slice(2);
process.env.CAR_TOGRAPHER_TEST_ALLOW_LOCAL = "1";   // the fixture dealer runs on 127.0.0.1 (test only; inherited by the MCP tool server)
const site = await fixtureSite();
const run = new Run({ mode: "lease", zip: "94103", radius_miles: 10, vehicles: ["Honda Civic"], tax_rate: 0.08625, provider, model });
run.dealers = [{ id: "d-001", name: "Fogwren Test Motors", website: `http://127.0.0.1:${site.port}/` }];
fs.writeFileSync(path.join(run.dir, "dealers_A.json"), JSON.stringify(run.dealers));
const spec = { runId: run.id, role: "scan", batch: "A", headless: true, browser: "neutral" };
const t0 = Date.now();
const res = await run.provider.runAgent({
  brief: run.workerBrief("A"), toolset: { spec, create: () => makeToolset(spec) },
  opts: { model, logFile: path.join(run.dir, "agent.log.jsonl") },
  onEvent: (ev) => { if (ev.type !== "text") console.log(JSON.stringify(ev)); },
});
site.close();
const rows = readJsonl(path.join(run.dir, "rows_A.jsonl"));
console.log(`\nfinal: ${res.text.slice(-200)}\nseconds: ${Math.round((Date.now() - t0) / 1000)}\nrows: ${rows.length}`);
for (const r of rows) console.log(JSON.stringify(r).slice(0, 400));
const ranked = rankRows(rows, run.assumptions);
for (const o of ranked) console.log(`#${o.rank} ${o.vehicle.model} ${o.vehicle.trim} $${o.price.monthly} -> true $${o.true_cost.monthly_all_in}/mo | ${o.catches.join("; ")}`);
console.log("requests the site saw:\n" + site.hits.join("\n"));
console.log("run folder: runs/" + run.id);
