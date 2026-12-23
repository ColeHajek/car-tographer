// Hardening tests: cost model never returns null/NaN, request validation, static-file containment, HTTP error codes,
// and the Claude Code launcher never using a shell.   node engine/test/hardening-tests.mjs   (no network, no model)
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { validateRows } from "../lib/schema.mjs";
import { purchaseCost, leaseCost, rankRows, rankOffers, trueCost, offerFromRow, programMatches, UnpricedOfferError,
  DEFAULT_ASSUMPTIONS as D } from "../rank/rank.mjs";
import { validateLlmParams, validateModel, validateProvider, getProvider } from "../providers/index.mjs";
import { findClaude, resolveShim } from "../providers/claude-code/index.mjs";
import { compactResults, buildSystem } from "../server/chat.mjs";
import { importQuote, cleanAssumptions } from "../server/import.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENGINE = path.resolve(HERE, "..");
let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log("ok -", name); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ct-hardening-"));

// ---------- B3: cost model ----------
const base = { dealer_id: "d-1", status: "OFFER", make: "Toyota", model: "Camry", trim: "LE", year: 2026, source_url: "https://e.example/x" };

await t("validator: a new offer with only a monthly payment is rejected (no sale_price, no apr/term)", () => {
  const { errors } = validateRows([{ ...base, mode: "new", monthly: 399 }]);
  assert.ok(errors.some((e) => /sale_price, or monthly together with apr/.test(e)), JSON.stringify(errors));
  assert.ok(validateRows([{ ...base, mode: "new", monthly: 399, apr: 4.9 }]).errors.length, "apr without a term is not enough");
  assert.ok(validateRows([{ ...base, mode: "new", monthly: 399, finance_term_months: 60 }]).errors.length, "term without apr is not enough");
  assert.deepEqual(validateRows([{ ...base, mode: "new", monthly: 399, apr: 4.9, finance_term_months: 60 }]).errors, []);
  assert.deepEqual(validateRows([{ ...base, mode: "new", sale_price: 29000 }]).errors, []);
  assert.ok(validateRows([{ ...base, mode: "new", sale_price: 29000, apr: 3, finance_term_months: 6 }]).errors.some((e) => /finance_term_months looks wrong/.test(e)));
  // user-added rows (the "Add a quote" form) get the same rule
  assert.ok(validateRows([{ ...base, mode: "new", monthly: 399, source_url: undefined }], { userAdded: true }).errors.length);
});

await t("cost model: an unpriceable purchase throws UnpricedOfferError, never returns null or NaN", () => {
  assert.throws(() => purchaseCost({ mode: "new", monthly: 399 }, D), UnpricedOfferError);
  assert.throws(() => trueCost({ mode: "new", monthly: 399 }, { tax_rate: 0.08 }), UnpricedOfferError);
  assert.throws(() => leaseCost({ mode: "lease", monthly: 300 }, D), UnpricedOfferError, "lease without a term");
  assert.throws(() => purchaseCost({ mode: "new", sale_price: 30000 }, { ...D, tax_rate: NaN }), UnpricedOfferError, "NaN assumption");
  assert.throws(() => offerFromRow({ mode: "new", make: "Toyota", model: "Camry", monthly: 399 }, { tax_rate: 0.08 }), UnpricedOfferError);
  const ok = trueCost({ mode: "new", monthly: 399, apr: 4.9, finance_term_months: 60 }, { tax_rate: 0.08 });
  assert.ok(Number.isFinite(ok.monthly_all_in) && Number.isFinite(ok.total));
  for (const v of Object.values(ok.breakdown)) assert.ok(Number.isFinite(v));
});

await t("rankRows: an unpriceable row (e.g. from an old run file) is skipped and reported, the rest rank normally", () => {
  const good = validateRows([{ ...base, mode: "new", sale_price: 29000 }, { ...base, mode: "new", trim: "XSE", sale_price: 33000 }]).rows;
  const skipped = [];
  const r = rankRows([...good, { ...base, mode: "new", trim: "SE", monthly: 399 }], { tax_rate: 0.08, today: "2026-12-22" },
    { onSkip: (row, msg) => skipped.push([row.trim, msg]) });
  assert.equal(r.length, 2);
  assert.deepEqual(r.map((o) => o.rank), [1, 2]);
  assert.equal(skipped.length, 1); assert.equal(skipped[0][0], "SE"); assert.match(skipped[0][1], /sale_price/);
  assert.ok(!JSON.stringify(r).includes("null,\"total\":null"));
});

await t("rankOffers: NaN / null costs are never ranked, and the order of the rest is deterministic", () => {
  const mk = (id, cost) => ({ id, mode: "new", vehicle: { make: "A", model: "B", trim: "C" }, true_cost: { monthly_all_in: cost },
    flags: { stale: false, loyalty_required: false }, verified: { status: "new" } });
  const a = rankOffers([mk("n-3", 500), mk("n-1", NaN), mk("n-2", 400), mk("n-4", null), mk("n-5", 450)]);
  assert.deepEqual(a.map((o) => [o.id, o.rank]), [["n-2", 1], ["n-5", 2], ["n-3", 3], ["n-1", null], ["n-4", null]]);
  const b = rankOffers([mk("n-4", null), mk("n-5", 450), mk("n-1", NaN), mk("n-2", 400), mk("n-3", 500)]);
  assert.deepEqual(b.map((o) => o.id), a.map((o) => o.id), "same order whatever the input order");
});

await t("program matching is by whole word (ems/systems, fire/Firestone, grad/upgrade)", () => {
  assert.equal(programMatches("Firestone employees", "first_responder"), false);
  assert.equal(programMatches("Ameri systems staff", "first_responder"), false);
  assert.equal(programMatches("free upgrade", "college_grad"), false);
  assert.equal(programMatches("EMS and fire personnel", "first_responder"), true);
  assert.equal(programMatches("recent college grads", "college_grad"), true);
  assert.equal(programMatches("Honda loyalty", "loyalty"), true);
  assert.equal(programMatches("residency: Utah", "residency"), true);
  assert.equal(programMatches("anything", "constructor"), false, "no prototype lookups");
});

await t("cost catches print dollar amounts with a $ sign", () => {
  const c = purchaseCost({ mode: "new", sale_price: 30000, addons_required: "Y", addons_amount: 1500 }, { ...D, subtract_resale: true });
  assert.ok(c.catches.includes("$1,500 of required dealer add-ons"), JSON.stringify(c.catches));
  assert.ok(c.notes.some((x) => /estimated at \$[\d,]+/.test(x)), JSON.stringify(c.notes));
});

// ---------- import: assumptions and the B3 repro through the public function ----------
await t("import: the review's repro (new, monthly only) is a 422 with a reason, never a 200 with null costs", async () => {
  const r = await importQuote({ rows: [{ mode: "new", make: "Toyota", model: "Camry", monthly: 399 }], assumptions: { tax_rate: 0.08 } }, { useLlm: false });
  assert.equal(r.status, 422);
  assert.ok(r.problems.some((p) => /sale_price, or monthly together with apr/.test(p)), JSON.stringify(r.problems));
  const ok = await importQuote({ rows: [{ mode: "new", make: "Toyota", model: "Camry", monthly: 399, apr: 4.9, finance_term_months: 60 }], assumptions: { tax_rate: 0.08 } }, { useLlm: false });
  assert.equal(ok.offers.length, 1); assert.ok(Number.isFinite(ok.offers[0].true_cost.monthly_all_in));
});

await t("import: assumptions are range-checked (a bad tax rate would make every cost NaN)", async () => {
  assert.equal((await importQuote({ rows: [{ mode: "new", make: "T", model: "C", sale_price: 1 }], assumptions: { tax_rate: "abc" } }, { useLlm: false })).status, 400);
  assert.equal((await importQuote({ rows: [{ mode: "new", make: "T", model: "C", sale_price: 1 }], assumptions: [] }, { useLlm: false })).status, 400);
  assert.deepEqual(cleanAssumptions({ tax_rate: "0.08", junk: 1, credit_tier: "800+" }), { out: { tax_rate: 0.08, credit_tier: "800+" }, errors: [] });
  assert.ok(cleanAssumptions({ discount_rate: 5 }).errors.length);
  assert.ok(cleanAssumptions({ credit_tier: "great" }).errors.length);
});

// ---------- chat formatting ----------
await t("chat: a missing price prints as ?, and $ amounts survive the template replacement", () => {
  const results = { search: { title: "Deals $& more $1", mode: "lease", area: { zip: "00000", radius_miles: 10 }, assumptions: { tax_rate: 0.08 },
    run: { dealers_read: 1, dealers_blocked: 0 } }, dealers: [{ id: "d", name: "Shop", city: "X" }],
    offers: [{ rank: 1, dealer_id: "d", mode: "lease", vehicle: { year: 2026, make: "A", model: "B" }, price: { monthly: null, due_at_signing: 1999, term_months: 36 },
      true_cost: { monthly_all_in: 321.5, total: 12000 }, catches: [] }] };
  const c = compactResults(results);
  assert.ok(!c.includes("null"), c); assert.match(c, /\?\/mo, \$1,999 due/); assert.match(c, /true \$321\.5\/mo, total \$12,000/);
  const sys = buildSystem(results);
  assert.ok(sys.includes("Deals $& more $1"), "title inserted literally");
  assert.ok(!sys.includes("{{RESULTS}}"));
});

// ---------- provider / model allowlist ----------
await t("provider and model names are allowlisted for every endpoint", () => {
  for (const ok of [{}, { provider: "claude-code" }, { model: "sonnet" }, { model: "haiku" }, { model: "claude-sonnet-5-6" }, { provider: "openai-compatible", model: "llama3.1:8b" }])
    assert.deepEqual(validateLlmParams(ok), [], JSON.stringify(ok));
  for (const bad of [{ provider: "nope" }, { provider: "constructor" }, { provider: "__proto__" }, { provider: 7 }, { model: "sonnet\" & calc & \"" },
    { model: "x & calc" }, { model: "%COMSPEC%" }, { model: "--dangerously-skip-permissions" }, { model: "-p" }, { model: "a|b" }, { model: "a^b" },
    { model: "gpt-4" }, { model: ["sonnet"] }, { provider: "openai-compatible", model: "a b" }, { model: "claude-x\nrm" }])
    assert.ok(validateLlmParams(bad).length, `should reject ${JSON.stringify(bad)}`);
  assert.equal(validateProvider(undefined), null); assert.equal(validateModel("", "claude-code"), null);
  assert.throws(() => getProvider("constructor"), /unknown provider/);
  assert.throws(() => getProvider("toString"), /unknown provider/);
});

await t("claude-code provider: never starts the CLI through a shell; .cmd shims are resolved to their target", async () => {
  const src = fs.readFileSync(path.join(ENGINE, "providers", "claude-code", "index.mjs"), "utf8");
  const code = src.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  assert.ok([...code.matchAll(/shell:\s*([^,}\s]+)/g)].every((m) => m[1] === "false"), "every spawn/execFile passes shell: false");
  assert.ok((code.match(/shell:\s*false/g) ?? []).length >= 2, "both launch paths say shell: false explicitly");
  assert.ok(!/quote\(/.test(src), "no hand-rolled cmd.exe quoting");
  // a typical npm cmd-shim for a JS entry point
  const binDir = path.join(tmp, "npm bin");
  const cli = path.join(binDir, "node_modules", "@anthropic-ai", "claude-code", "cli.js");
  fs.mkdirSync(path.dirname(cli), { recursive: true }); fs.writeFileSync(cli, "// fake\n");
  fs.writeFileSync(path.join(binDir, "claude.cmd"), `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n` +
    `IF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n)\r\n` +
    `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n`);
  const r = findClaude({ env: { PATH: binDir }, isWin: true });
  if (process.platform === "win32") {
    assert.equal(r.file, process.execPath); assert.deepEqual(r.pre, [cli]); assert.equal(r.error, undefined);
  }
  assert.deepEqual(resolveShim(path.join(binDir, "claude.cmd")), { file: process.execPath, pre: [cli] });
  // a shim pointing outside its own folder, or one we cannot read, is refused (no shell fallback)
  const evil = path.join(tmp, "evil"); fs.mkdirSync(evil);
  fs.writeFileSync(path.join(evil, "claude.cmd"), `"%dp0%\\..\\npm bin\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n`);
  assert.equal(resolveShim(path.join(evil, "claude.cmd")), null);
  fs.writeFileSync(path.join(evil, "claude.bat"), "@echo off\r\nnode something %*\r\n");
  if (process.platform === "win32") assert.match(findClaude({ env: { CAR_TOGRAPHER_CLAUDE: path.join(evil, "claude.bat") }, isWin: true }).error, /could not resolve/);
  assert.deepEqual(findClaude({ env: { CAR_TOGRAPHER_CLAUDE: cli }, isWin: true }), { file: process.execPath, pre: [cli] });
  // the provider itself refuses a bad model even if a caller skipped the server's check
  await assert.rejects(getProvider("claude-code").complete({ system: "s", messages: [] }, { model: "sonnet & calc" }), /model:/);
});

// ---------- HTTP layer (a dry-run server on a free port, with a scratch web root) ----------
const web = path.join(tmp, "dist");
fs.mkdirSync(path.join(web, "assets"), { recursive: true });
fs.writeFileSync(path.join(web, "index.html"), "<!doctype html><script>window.x=1</script><script type=module src=./assets/a.js></script>");
fs.writeFileSync(path.join(web, "assets", "a.js"), "console.log(1)");
fs.mkdirSync(path.join(tmp, "dist-x")); fs.writeFileSync(path.join(tmp, "dist-x", "a.txt"), "SIBLING SECRET");
fs.writeFileSync(path.join(tmp, "secret.txt"), "PARENT SECRET");

const port = await new Promise((res) => { const s = http.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });
const srv = spawn(process.execPath, [path.join(ENGINE, "server"), "--dry-run", "--port", String(port), "--web", web],
  { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CAR_TOGRAPHER_EXPERIMENTAL: "" } });
let srvErr = ""; srv.stderr.on("data", (d) => { srvErr += d; });
await new Promise((res, rej) => { srv.stdout.once("data", res); srv.once("exit", (c) => rej(new Error(`server exited ${c}: ${srvErr}`))); });

/** Raw request (no URL normalization by a client library). body: string/Buffer, or { chunks, size } to stream. */
function req(method, rawPath, { body, headers = {}, chunked } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: "127.0.0.1", port, method, path: rawPath, headers: { ...(body && !chunked ? { "content-length": Buffer.byteLength(body) } : {}), ...headers } }, (res) => {
      let d = ""; res.on("data", (c) => { d += c; }); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text: d }));
    });
    r.on("error", reject);
    if (chunked) { let i = 0; const push = () => { if (i++ >= chunked.count) return r.end(); r.write(chunked.chunk, push); }; push(); }
    else r.end(body);
  });
}
const post = (p, obj, raw) => req("POST", p, { body: raw ?? JSON.stringify(obj), headers: { "content-type": "application/json" } });

try {
  await t("static files: traversal (encoded .., %2f, backslashes, sibling prefix) never escapes the web root", async () => {
    assert.equal((await req("GET", "/")).status, 200);
    assert.equal((await req("GET", "/assets/a.js")).text, "console.log(1)");
    for (const p of ["/..%2fdist-x/a.txt", "/..%2f..%2fsecret.txt", "/%2e%2e/secret.txt", "/%2e%2e%2fsecret.txt", "/..%5csecret.txt",
      "/assets/..%5c..%5csecret.txt", "/..%5cdist-x%5ca.txt", "/%2e%2e%5c%2e%2e%5csecret.txt", "/demo-data/..%2f..%2fengine%2fpackage.json"]) {
      const r = await req("GET", p);
      assert.ok(r.status === 403 || r.status === 404, `${p} -> ${r.status}`);
      assert.ok(!/SECRET|car-tographer-engine/.test(r.text), `${p} leaked: ${r.text.slice(0, 60)}`);
    }
    assert.equal((await req("GET", "/..%2fdist-x/a.txt")).status, 403, "the sibling-prefix case from the review is now a 403");
  });

  await t("static files: a malformed escape or NUL is a 400 (not a 500); security headers and a hashed-inline CSP are sent", async () => {
    assert.equal((await req("GET", "/%E0%A4%A")).status, 400);
    assert.equal((await req("GET", "/a%00.html")).status, 400);
    const r = await req("GET", "/");
    assert.equal(r.headers["x-content-type-options"], "nosniff");
    const csp = r.headers["content-security-policy"];
    assert.match(csp, /script-src 'self' 'sha256-[A-Za-z0-9+/=]+'/); assert.match(csp, /object-src 'none'/); assert.match(csp, /frame-ancestors 'none'/);
    assert.ok(!/script-src[^;]*unsafe-inline/.test(csp));
    assert.equal((await req("POST", "/index.html", { body: "x" })).status, 405);
  });

  await t("bad JSON -> 400, non-object JSON -> 400, with a plain error", async () => {
    for (const p of ["/api/parse", "/api/intake", "/api/import", "/api/chat", "/api/search"]) {
      const r = await post(p, null, "{not json");
      assert.equal(r.status, 400, `${p}: ${r.text}`); assert.match(JSON.parse(r.text).error, /not valid JSON/);
      assert.equal((await post(p, null, "[1,2]")).status, 400, p);
      assert.equal((await post(p, null, "\"str\"")).status, 400, p);
    }
  });

  await t("bodies over the per-endpoint limit -> 413 (declared length and chunked), not a reset or a 500", async () => {
    const big = JSON.stringify({ text: "x".repeat(20 * 1024) });
    const r1 = await post("/api/parse", null, big);
    assert.equal(r1.status, 413); assert.match(JSON.parse(r1.text).error, /too large/);
    const r2 = await req("POST", "/api/chat", { headers: { "content-type": "application/json" }, chunked: { chunk: "a".repeat(64 * 1024), count: 4 } });
    assert.equal(r2.status, 413);
    // multi-byte text counts in bytes: 6000 x 3-byte chars = 18 KB > the 16 KB parse limit
    assert.equal((await post("/api/parse", { text: "\u20ac".repeat(6000) })).status, 413);
    // import allows a few MB (a PDF as base64)
    const pdf = { file: { mime: "application/pdf", data_base64: Buffer.alloc(3 * 1024 * 1024, 1).toString("base64") }, use_llm: false };
    assert.equal((await post("/api/import", pdf)).status, 400, "under the import limit: reaches the handler (which wants a model for a file)");
  });

  await t("model and provider are validated on every endpoint (400 before any model or process is reached)", async () => {
    const evil = { model: "sonnet\" & calc & \"" };
    assert.equal((await post("/api/parse", { text: "lease a civic", ...evil })).status, 400);
    assert.equal((await post("/api/intake", { search: null, message: "hi", ...evil })).status, 400);
    assert.equal((await post("/api/import", { rows: [{ mode: "new", make: "T", model: "C", sale_price: 1 }], ...evil })).status, 400);
    assert.equal((await post("/api/chat", { question: "hi", search_id: "lease-civic-accord-sf", ...evil })).status, 400);
    assert.equal((await post("/api/chat", { question: "hi", search_id: "lease-civic-accord-sf", provider: "nope" })).status, 400);
    assert.equal((await post("/api/parse", { text: "x", provider: "constructor" })).status, 400);
    assert.equal((await req("GET", "/api/health?provider=nope")).status, 400);
    assert.equal((await req("GET", "/api/health?provider=constructor")).status, 400);
    assert.equal((await post("/api/parse", { text: "lease a civic", model: "haiku" })).status, 200, "a good alias still works");
    // untested paths are off unless the engine is started with CAR_TOGRAPHER_EXPERIMENTAL=1
    const ex = await post("/api/parse", { text: "lease a civic", provider: "openai-compatible" });
    assert.equal(ex.status, 400); assert.match(JSON.parse(ex.text).error, /experimental/);
    // FINAL-ENG I6: cost assumptions are range-checked like /api/import (NaN or 1e9 never reach the cost model)
    const base = { mode: "lease", vehicles: ["Honda Civic"], zip: "94103", tax_rate: 0.08 };
    for (const [k, v] of [["miles_per_year", "lots"], ["miles_per_year", 1e9], ["registration_first_year", -5], ["registration_renewal", 1e9], ["discount_rate", 3], ["credit_tier", "gold"], ["max_monthly", -1]]) {
      const r = await post("/api/search", { ...base, [k]: v });
      assert.equal(r.status, 400, k + " " + v); assert.match(JSON.parse(r.text).error, new RegExp(k));
    }
    assert.notEqual((await post("/api/search", { ...base, credit_tier: "no_history", money_down: "some" })).status, 400, "the intake's credit tiers are accepted");
    // the Claude in Chrome browser option is gone from the release: refused outright
    const cc = await post("/api/search", { mode: "lease", vehicles: ["Honda Civic"], zip: "94103", tax_rate: 0.08, browser: "claude-in-chrome" });
    assert.equal(cc.status, 400); assert.match(JSON.parse(cc.text).error, /only the engine's own browser/);
    const prov = fs.readFileSync(new URL("../providers/claude-code/index.mjs", import.meta.url), "utf8");
    assert.ok(!/claude-in-chrome|--chrome"/.test(prov) && /"--no-chrome"/.test(prov) && /const MCP_NAME = "car-tographer"/.test(prov));
  });

  await t("import over HTTP: the B3 repro returns 422 with a reason instead of 200 with null costs", async () => {
    const r = await post("/api/import", { rows: [{ mode: "new", make: "Toyota", model: "Camry", monthly: 399 }], assumptions: { tax_rate: 0.08 } });
    assert.equal(r.status, 422, r.text); assert.ok(!r.text.includes("\"total\":null"));
    assert.equal((await post("/api/import", { rows: [{ mode: "new", make: "T", model: "C", sale_price: 100 }], assumptions: { tax_rate: "abc" } })).status, 400);
  });
} finally {
  srv.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`\n${n} hardening tests passed`);
