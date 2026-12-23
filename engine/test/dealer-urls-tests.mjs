// dealer_urls ("Search these dealer sites"): node engine/test/dealer-urls-tests.mjs   (no browser, no network, fake model)
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Run, checkDealerUrls, dealerUrlsToDealers } from "../server/pipeline.mjs";
import { Policy, siteOf } from "../browser/policy.mjs";
import { readJsonl } from "../lib/store.mjs";

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log("ok -", name); };

await t("validation: 1-40 http(s) URLs; denylisted and proxy hosts refused up front", () => {
  assert.deepEqual(checkDealerUrls(["https://www.fogwren.example/", "http://bramble.example/specials"]), []);
  assert.match(checkDealerUrls([])[0], /1-40/);
  assert.match(checkDealerUrls(Array.from({ length: 41 }, (_, i) => `https://d${i}.example/`))[0], /1-40/);
  assert.match(checkDealerUrls(["fogwren.example"])[0], /not a URL/);
  assert.match(checkDealerUrls(["ftp://fogwren.example/"])[0], /only http/);
  assert.match(checkDealerUrls(["https://www.cars.com/dealers/1"])[0], /never visits/);
  assert.match(checkDealerUrls(["https://web.archive.org/web/x/https://fogwren.example"])[0], /never visits/);
});

await t("URLs -> dealers: one per host+path, home page as website, the given page as specials_url", () => {
  const d = dealerUrlsToDealers(["https://www.fogwren.example/new-specials/", "https://fogwren.example/new-specials", "https://bramble.example/"]);
  assert.equal(d.length, 2);
  assert.deepEqual(d[0], { name: "fogwren.example", website: "https://www.fogwren.example/", specials_url: "https://www.fogwren.example/new-specials/", notes: "given by the user" });
  assert.equal(d[1].specials_url, undefined);
});

await t("a run with dealer_urls skips discovery, scans only those dealers, ranks, and names them from the rows", async () => {
  const calls = [];
  const fake = { name: "fake", capabilities: {}, async runAgent({ toolset }) {
    calls.push(toolset.spec);
    if (toolset.spec.role === "discover") throw new Error("discovery must not run");
    const ts = toolset.create();
    const byName = Object.fromEntries(ts.tools.map((x) => [x.name, x]));
    const dealers = JSON.parse((await byName.get_dealers.handler({})).text);
    for (const d of dealers) {
      const r = await byName.add_rows.handler({ rows: [{ dealer_id: d.id, dealer_name: `Dealer at ${d.name}`, status: "OFFER", mode: "lease", make: "Honda", model: "Civic",
        trim: "LX", year: 2026, monthly: 229, due_at_signing: 3999, term_months: 36, miles_per_year: 10000, source_url: d.specials_url ?? d.website, checked_at: "2026-12-22 15:00" }] });
      assert.equal(r.ok, true, r.text);
    }
    await ts.close();
    return { text: "BATCH DONE" };
  } };
  const run = new Run({ mode: "lease", zip: "90012", radius_miles: 50, vehicles: ["Honda Civic"], tax_rate: 0.0975, agents: 2,
    dealer_urls: ["https://www.fogwren.example/specials", "https://bramble.example/", "https://quill.example/offers"], scan_mode: "thorough" }, { provider: fake });
  await run.start();
  assert.equal(run.state, "done", JSON.stringify(run.events.at(-1)));
  assert.ok(!calls.some((c) => c.role === "discover"));
  assert.equal(calls.filter((c) => c.role === "scan").length, 2, "2 workers");
  assert.ok(run.events.some((e) => e.type === "stage" && e.stage === "discover" && e.skipped));
  const stored = readJsonl(path.join(run.dir, "dealers.jsonl"));
  assert.deepEqual(stored.map((d) => d.name), ["fogwren.example", "bramble.example", "quill.example"]);
  assert.equal(run.results.offers.length, 3);
  assert.deepEqual(run.results.dealers.map((d) => d.name).sort(), ["Dealer at bramble.example", "Dealer at fogwren.example", "Dealer at quill.example"]);
  // the browser for a batch gets exactly its dealers' hosts as allowed sites (same rule as tools/registry.mjs)
  const batchA = JSON.parse(fs.readFileSync(path.join(run.dir, "dealers_A.json"), "utf8"));
  const p = new Policy({ userAgent: "t", blocklist: [], allowedSites: new Set(batchA.flatMap((d) => [d.website, d.specials_url].filter(Boolean).map(siteOf))) });
  for (const d of batchA) assert.equal(p.verdict(d.specials_url ?? d.website), null);
  assert.equal(p.verdict("https://www.other-dealer.example/")?.kind, "offsite");
  fs.rmSync(run.dir, { recursive: true, force: true });   // this test's own run folder
});

await t("no dealer_urls: discovery comes from the dealer directory (no model, no locator); never_visit opt-outs are refused", async () => {
  const calls = [];
  const fake = { name: "fake", capabilities: {}, async runAgent({ toolset }) {
    calls.push(toolset.spec.role);
    if (toolset.spec.role === "discover") throw new Error("the locator agent must not run");
    const ts = toolset.create(); const by = Object.fromEntries(ts.tools.map((x) => [x.name, x]));
    for (const d of JSON.parse((await by.get_dealers.handler({})).text))
      await by.add_rows.handler({ rows: [{ dealer_id: d.id, dealer_name: d.name, status: "NO_OFFERS", checked_at: "2026-12-22 15:00" }] });
    await ts.close(); return { text: "" };
  } };
  const run = new Run({ mode: "lease", zip: "10001", radius_miles: 20, vehicles: ["Toyota Camry"], tax_rate: 0.08875, agents: 2, scan_mode: "thorough" }, { provider: fake });
  await run.start();
  assert.equal(run.state, "done", JSON.stringify(run.events.at(-1)));
  const st = run.events.find((e) => e.type === "stage" && e.stage === "discover");
  assert.equal(st.reason, "dealer directory"); assert.ok(st.found >= 1);
  assert.ok(!calls.includes("discover"));
  const stored = readJsonl(path.join(run.dir, "dealers.jsonl"));
  assert.ok(stored.every((d) => /^https?:/.test(d.website) && /dealer directory/.test(d.notes)));
  fs.rmSync(run.dir, { recursive: true, force: true });
  const { setNeverVisitForTests, isOptedOut, Policy } = await import("../browser/policy.mjs");
  setNeverVisitForTests(["optedout-dealer.example"]);
  assert.ok(isOptedOut("https://www.optedout-dealer.example/specials"));
  assert.equal(new Policy({ userAgent: "t", blocklist: [] }).verdict("https://shop.optedout-dealer.example/")?.kind, "optout");
  assert.match(checkDealerUrls(["https://optedout-dealer.example/"])[0] ?? "", /never visits/);
  setNeverVisitForTests([]);
});

console.log(`\n${n} dealer_urls tests passed`);
