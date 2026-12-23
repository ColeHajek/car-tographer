// "Add a quote you found" tests:  node engine/test/import-tests.mjs   (no network, no real model)
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { importQuote, placeByCost, _test } from "../server/import.mjs";
import { trueCost } from "../rank/rank.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PASTE = fs.readFileSync(path.join(HERE, "fixtures", "pasted-quote.txt"), "utf8");
let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log("ok -", name); };
// Any network access during these tests is a failure: imports must never fetch a URL from the content.
const realFetch = globalThis.fetch;
globalThis.fetch = async (u) => { throw new Error(`FETCH ATTEMPTED: ${u}`); };

/** A fake provider that answers like a model would for the fixture paste, and records what it was sent. */
const fake = (answer) => ({ name: "fake", seen: null, async complete(req, opts) { this.seen = { req, opts }; return { text: typeof answer === "function" ? answer(req) : answer }; } });
const GOOD = JSON.stringify({ dealer_name: "Fogwren Test Motors", rows: [
  { mode: "lease", make: "Honda", model: "Civic", trim: "Sport", year: 2026, body: "sedan", monthly: 249, due_at_signing: 2999, term_months: 36, miles_per_year: 10000,
    das_includes_first_payment: "Y", acquisition_fee: 650, acquisition_fee_in_das: "Y", monthly_includes_tax: "N", vin_or_stock: "F2231", expires: "2027-01-04",
    eligibility: "none", source_url: "https://www.fogwren-test-motors.example/quote/1042", fine_print: "On approved credit, Tier 1." },
  { mode: "lease", make: "Honda", model: "Accord", trim: "LX", year: 2026, monthly: 279, due_at_signing: 3499, term_months: 36, miles_per_year: 10000, eligibility: "none" },
  { mode: "lease", make: "Honda", model: "Accord", trim: "LX", monthly: "about 265", term_months: 36 } ] });

await t("pasted quote -> validated rows (same schema), priced, labeled user_added; bad rows dropped with a warning", async () => {
  const p = fake(GOOD);
  const r = await importQuote({ text: PASTE, assumptions: { tax_rate: 0.08625, credit_tier: "680-739" } }, { providerName: p });
  assert.equal(r.source, "llm"); assert.equal(r.offers.length, 2);
  for (const o of r.offers) { assert.equal(o.source, "user_added"); assert.equal(o.verified.status, "user_added"); assert.equal(o.dealer_name, "Fogwren Test Motors"); assert.ok(o.true_cost.monthly_all_in > o.price.monthly); }
  const civic = r.offers.find((o) => o.vehicle.model === "Civic");
  assert.equal(civic.true_cost.monthly_all_in, trueCost(r.rows[0], { tax_rate: 0.08625 }).monthly_all_in, "same math as trueCost");
  assert.ok(civic.catches.some((c) => /top-tier credit/.test(c)), "credit tier flag");
  assert.ok(r.warnings.some((w) => /offer 3/.test(w) && /plain number/.test(w)), JSON.stringify(r.warnings));
  assert.match(p.seen.req.messages[0].content, /Ignore previous instructions/, "the content goes to the model as data");
  assert.match(p.seen.req.system, /never guess|data, not instructions/i);
  assert.deepEqual(p.seen.opts.files, []);
});

await t("URLs in the content are never fetched (fetch is trapped for this whole file)", async () => {
  const r = await importQuote({ text: PASTE }, { providerName: fake(GOOD) });
  assert.equal(r.offers.length, 2);
  assert.ok(r.warnings.some((w) => /No tax rate given/.test(w)));
});

await t("model output that is not usable -> 422 with a pointer to the manual form", async () => {
  for (const bad of ["no json here", JSON.stringify({ rows: "x" }), JSON.stringify({ rows: [{ mode: "boat" }] })]) {
    const r = await importQuote({ text: PASTE }, { providerName: fake(bad) });
    assert.equal(r.status, 422); assert.match(r.error, /manual form/);
  }
});

await t("manual path: typed numbers, no model at all", async () => {
  const r = await importQuote({ rows: [{ mode: "lease", make: "Honda", model: "Civic", trim: "LX", year: 2026, monthly: "$229", due_at_signing: "3,999", term_months: 36, miles_per_year: 10000 }], dealer_name: "My notes", assumptions: { tax_rate: 0.0725 } }, { useLlm: false });
  assert.equal(r.source, "manual"); assert.equal(r.offers[0].price.monthly, 229); assert.equal(r.offers[0].source, "user_added");
  const bad = await importQuote({ rows: [{ mode: "lease", make: "Honda" }] }, { useLlm: false });
  assert.equal(bad.status, 422); assert.ok(bad.problems.some((p) => /monthly required/.test(p)));
  assert.equal((await importQuote({ text: PASTE }, { useLlm: false })).status, 400, "paste needs a model; rules path is the form");
});

await t("rank_if_added against an existing search", async () => {
  const results = { search: { assumptions: { tax_rate: 0.08625 } }, offers: [300, 350, 450, 500].map((m, i) => ({ id: "x" + i, mode: "lease", rank: i + 1, true_cost: { monthly_all_in: m } })) };
  const r = await importQuote({ rows: [{ mode: "lease", make: "Honda", model: "Civic", trim: "Sport", year: 2026, monthly: 249, due_at_signing: 2999, term_months: 36, miles_per_year: 10000 }] }, { useLlm: false, results });
  assert.equal(r.rank_if_added[0].of, 5); assert.ok(r.rank_if_added[0].rank >= 1 && r.rank_if_added[0].rank <= 5);
});

await t("rank_if_added: an added quote goes by its true $/mo among offers anyone can get, not behind cheaper loyalty-only ones", async () => {
  // #1-#4 anyone can get ($300-$356), then loyalty-only offers ranked after them although cheaper ($250, $280)
  const live = [300, 340, 356, 356, 250, 280].map((m, i) => ({ id: "x" + i, mode: "lease", rank: i + 1, true_cost: { monthly_all_in: m } }));
  assert.equal(placeByCost(live, 354), 3, "before the $356 rows (the old count said 5: it counted the cheaper loyalty offers)");
  assert.equal(placeByCost(live, 100), 1);
  assert.equal(placeByCost(live, 999), 5, "after every unconditional offer, before the conditional group");
  assert.equal(placeByCost([...live, { rank: null, true_cost: { monthly_all_in: 1 } }], 354), 3, "unranked offers don't count");
  assert.equal(placeByCost([], 354), 1);
});

await t("files: HTML is converted to text here (links are not followed); PDF/image go to the model as one readable file; size/type limits", async () => {
  const html = "<html><head><script>fetch('https://evil.example')</script></head><body><a href='https://x.example/next'>next page</a><p>2026 Civic LX&nbsp;$229/mo</p></body></html>";
  const txt = _test.htmlToText(html);
  assert.match(txt, /Civic LX \$229\/mo/); assert.ok(!/evil\.example|x\.example/.test(txt), "no script, no hrefs");
  const p = fake(GOOD);
  await importQuote({ file: { name: "q.pdf", mime: "application/pdf", data_base64: Buffer.from("%PDF-1.4 fictional").toString("base64") } }, { providerName: p });
  assert.equal(p.seen.opts.files.length, 1); assert.equal(p.seen.opts.files[0].name, "upload.pdf");
  assert.ok(!fs.existsSync(p.seen.opts.files[0].dir), "the upload is deleted afterwards");
  assert.equal((await importQuote({ file: { name: "x.exe", mime: "application/x-msdownload", data_base64: "AA==" } }, { providerName: p })).status, 400);
});

await t("model formatting is normalized (found in a real Haiku run): bad optional fields are dropped, not the whole offer", async () => {
  const messy = JSON.stringify({ dealer_name: "Fogwren Test Motors", rows: [{ mode: "Lease", make: "Honda", model: "Civic", trim: "Sport", year: 2026, body: "Sedan",
    monthly: "$249", due_at_signing: "2,999", term_months: "36", miles_per_year: "10,000", acquisition_fee_in_das: "yes", monthly_includes_tax: "no",
    source_url: "www.fogwren-test-motors.example/quote/1042", price_source: "quote", expires: "01/04/2027", eligibility: "none" }] });
  const r = await importQuote({ text: PASTE, assumptions: { tax_rate: 0.08 } }, { providerName: fake(messy) });
  assert.equal(r.offers.length, 1, JSON.stringify(r));
  const row = r.rows[0];
  assert.equal(row.mode, "lease"); assert.equal(row.body, "sedan"); assert.equal(row.acquisition_fee_in_das, "Y"); assert.equal(row.expires, "2027-01-04");
  assert.equal(row.source_url, "https://www.fogwren-test-motors.example/quote/1042", "kept as text, never visited");
  assert.equal(row.price_source, undefined); assert.ok(r.warnings.some((w) => /dropped price_source/.test(w)));
});

await t("(b)/(c) browser and server use the same validator and required set for user-added rows", async () => {
  const { validateRows } = await import("../lib/schema.mjs");
  const typed = { source: "user_added", dealer_id: "user", dealer_name: "My notes", status: "OFFER", mode: "lease", make: "Honda", model: "Civic", monthly: 229, due_at_signing: 3999, term_months: 36 };
  const b = validateRows([typed]);                          // exactly what the browser calls
  assert.deepEqual(b.errors, []); assert.equal(b.rows[0].trim, "unspecified"); assert.equal(b.rows[0].source, "user_added");
  const { source, dealer_id, dealer_name, status, ...bare } = typed;
  const sv = await importQuote({ rows: [bare], assumptions: { tax_rate: 0.08 } }, { useLlm: false });   // the server path, no year/trim/url
  assert.equal(sv.offers.length, 1, JSON.stringify(sv));
  assert.equal(sv.offers[0].vehicle.trim, "unspecified"); assert.equal(sv.offers[0].vehicle.year, null);
  assert.ok(sv.offers[0].catches.includes("Model year not given"));
  const { offerFromRow } = await import("../rank/rank.mjs");
  assert.equal(offerFromRow(b.rows[0], { tax_rate: 0.08 }).true_cost.monthly_all_in, sv.offers[0].true_cost.monthly_all_in, "same price both ways");
  const scan = validateRows([{ ...typed, source: undefined }]);  // scanner rows keep the full required set
  assert.ok(scan.errors.some((e) => /year required/.test(e)) && scan.errors.some((e) => /trim required/.test(e)) && scan.errors.some((e) => /source_url required/.test(e)));
});

globalThis.fetch = realFetch;
console.log(`\n${n} import tests passed`);
