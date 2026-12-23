// A search run: discover dealers -> split into batches -> scan with N parallel workers -> rank.
// Provider-neutral: the LLM is reached only through providers/<name> (runAgent / complete); parallelism is this
// file's own worker pool, not a provider feature. Dry runs replay the fictional demo data through the same tool
// transport (MCP server -> tool registry -> validation -> storage) and ranking code, without any LLM.
import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { ENGINE, RUNS, runDir, readJsonl, writeDealers, makeBatches } from "../lib/store.mjs";
import { rankRows, DEFAULT_ASSUMPTIONS } from "../rank/rank.mjs";
import { makeToolset } from "../tools/registry.mjs";
import { demoOfferToRow } from "../lib/demo.mjs";
import { getProvider } from "../providers/index.mjs";
import { isBlocklisted, isProxyHost, isOptedOut, isPrivateHost } from "../browser/policy.mjs";
import { findDealers, hasDirectory, NO_DIRECTORY_MSG } from "../lib/directory.mjs";
import { areaPreposition } from "../lib/area.mjs";
import { recordCalibration } from "./estimate.mjs";

export const AGENT_MODEL = "sonnet";   // default for agent sessions; the user may pick another with `model`
import { scanBatchEfficient } from "../scan/efficient.mjs";
import { createPlaywrightBrowser } from "../browser/playwright.mjs";
import { siteOf } from "../browser/policy.mjs";

const REPO = path.resolve(ENGINE, "..");
const DEMO = path.join(REPO, "demo-data");
const runs = new Map();

export function getRun(id) { return runs.get(id); }
export function activeRealRun() { return [...runs.values()].find((r) => !r.dryRun && r.state === "running"); }

const tpl = (name) => fs.readFileSync(path.join(ENGINE, "prompts", name), "utf8");
const fill = (s, vars) => s.replace(/\{\{(\w+)\}\}/g, (m, k) => (k in vars ? String(vars[k]) : m));

export class Run extends EventEmitter {
  constructor(params, { provider, browserOptions } = {}) {
    super();
    this.setMaxListeners(50);
    this.id = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14) + "-" + Math.random().toString(36).slice(2, 6);
    this.dir = runDir(this.id);
    fs.mkdirSync(this.dir, { recursive: true });
    this.params = params;
    this.dryRun = !!params.dry_run;
    this.state = "running";
    this.events = [];
    this.abort = new AbortController();
    this.provider = provider ?? getProvider(params.provider);
    this.browserOptions = browserOptions ?? null;   // tests only (e.g. a shorter per-site delay against a local fixture)   // an injected provider object is for tests
    this.usage = { five_hour: null, seven_day: null, at_scan_start: null };
    this.started = new Date();
    this.assumptions = {
      ...DEFAULT_ASSUMPTIONS,
      ...pick(params, ["tax_rate", "miles_per_year", "registration_first_year", "registration_renewal", "registration_label", "registration_state", "discount_rate"]),
      eligible_for: params.eligible_for ?? [],
      credit_tier: params.credit_tier ?? null, money_down: params.money_down ?? null,
      max_due: params.max_due != null ? Number(params.max_due) : null,
      ...(params.own_apr ? { own_apr: Number(params.own_apr) } : {}),
      ...(params.tax_note ? { tax_note: String(params.tax_note) } : {}),
    };
    fs.writeFileSync(path.join(this.dir, "params.json"), JSON.stringify(params, null, 2));
    this.writeStatus("running");
    runs.set(this.id, this);
  }

  /** status.json: the run's state on disk, so a run cut off by a restart can be told apart from a finished one. */
  writeStatus(state, extra = {}) {
    try { fs.writeFileSync(path.join(this.dir, "status.json"), JSON.stringify({ state, at: new Date().toISOString(), started: this.started.toISOString(), pid: process.pid, instance: INSTANCE, ...extra })); } catch { /* best effort */ }
  }

  emitEvent(type, data) {
    const ev = { type, at: new Date().toISOString(), ...data };
    this.events.push(ev);
    this.emit("event", ev);
  }

  stop(reason) {
    if (this.state !== "running") return;
    this.stopReason = reason;
    this.abort.abort();
    this.emitEvent("log", { message: `stopping: ${reason}` });
  }

  /** Normalized provider event (see providers/index.mjs). */
  onAgent(ev, who) {
    if (ev.type === "usage") {
      if (ev.tokens) { this.usage.tokens_in = (this.usage.tokens_in ?? 0) + (ev.tokens.input ?? 0); this.usage.tokens_out = (this.usage.tokens_out ?? 0) + (ev.tokens.output ?? 0); }
      if (ev.five_hour != null) {
        // calibration: the first plan reading and the tokens spent up to it, so later readings can be paired with tokens
        if (this.usage.first_five_hour == null) { this.usage.first_five_hour = ev.five_hour; this.usage.tokens_at_first = (this.usage.tokens_in ?? 0) + (this.usage.tokens_out ?? 0); }
        this.usage.five_hour = ev.five_hour;
        if (ev.resets_at) this.usage.resets_at = ev.resets_at;
      }
      if (ev.seven_day != null) this.usage.seven_day = ev.seven_day;
      if (this.stage === "scan" && this.usage.at_scan_start === null && this.usage.five_hour !== null) this.usage.at_scan_start = this.usage.five_hour;
      this.emitEvent("usage", { ...this.usage, status: ev.status, resets_at: ev.resets_at });
      const stopAt = this.params.stop_at_usage ?? 0.9;
      if (this.usage.five_hour !== null && this.usage.five_hour >= stopAt) this.stop(`5-hour usage reached ${Math.round(this.usage.five_hour * 100)}%`);
    } else if (ev.type === "tool") this.emitEvent("tool", { who, tool: ev.tool, url: ev.args?.url });
    else if (ev.type === "text") this.emitEvent("log", { who, message: ev.text });
    else if (ev.type === "done") this.emitEvent("log", { who, message: `${who} finished${ev.ok ? "" : ": " + (ev.detail || "error")}` });
  }

  progress() {
    const rows = this.allRows();
    const byDealer = new Map();
    for (const r of rows) {
      const s = byDealer.get(r.dealer_id) ?? new Set();
      s.add(r.status); byDealer.set(r.dealer_id, s);
    }
    const p = {
      dealers_total: this.dealers?.length ?? 0,
      dealers_done: byDealer.size,
      dealers_blocked: [...byDealer.values()].filter((s) => s.has("BLOCKED") && !s.has("OFFER")).length,
      offers_found: rows.filter((r) => r.status === "OFFER").length,
      done_ids: [...byDealer].filter(([, s]) => !(s.has("BLOCKED") && !s.has("OFFER"))).map(([id]) => id),
      blocked_ids: [...byDealer].filter(([, s]) => s.has("BLOCKED") && !s.has("OFFER")).map(([id]) => id),
    };
    // projections after the first 2 dealers: the plan share at the end, and the run's total tokens
    if (this.usage.at_scan_start !== null && this.usage.five_hour !== null && p.dealers_done >= 2) {
      const used = this.usage.five_hour - this.usage.at_scan_start;
      p.usage_projected_5h = Math.min(9.99, this.usage.at_scan_start + (used * p.dealers_total) / p.dealers_done);
    }
    const tok = (this.usage.tokens_in ?? 0) + (this.usage.tokens_out ?? 0);
    if (p.dealers_done >= 2 && tok > 0 && p.dealers_total) p.tokens_projected = Math.round((tok * p.dealers_total) / p.dealers_done);
    return p;
  }

  dealerSummary() {
    return (this.dealers ?? []).map((d) => ({ id: d.id, name: d.name, city: d.city ?? null, lat: d.lat ?? null, lng: d.lng ?? null, website: d.website }));
  }

  allRows() {
    return fs.readdirSync(this.dir).filter((f) => /^rows_[A-Z]\.jsonl$/.test(f)).flatMap((f) => readJsonl(path.join(this.dir, f)));
  }

  async start() {
    try {
      this.emitEvent("start", { id: this.id, dry_run: this.dryRun, params: this.params });
      if (this.dryRun) await this.dry(); else await this.real();
      this.finish();
    } catch (e) {
      this.state = "error";
      this.writeStatus("error", { error: String(e.message).slice(0, 300) });
      this.emitEvent("error", { message: e.message });
    }
  }

  setStage(stage, extra = {}) {
    this.stage = stage;
    this.emitEvent("stage", { stage, ...extra });
  }

  // ---------------------------------------------------------------- real run
  async real() {
    const p = this.params;
    const makes = [...new Set(p.vehicles.map((v) => v.split(" ")[0]))];
    let dir = null;
    // agent sessions (discovery, thorough scan, fast-mode fallback) default to sonnet, never the CLI default (which may be opus)
    const opts = { model: p.model ?? (this.provider.name === "claude-code" ? AGENT_MODEL : undefined), browser: p.browser, auth: p.auth, logFile: path.join(this.dir, "agent.log.jsonl") };
    const agent = (brief, spec, who) => this.provider.runAgent({
      brief, signal: this.abort.signal, opts, onEvent: (ev) => this.onAgent(ev, who),
      toolset: { spec: { runId: this.id, headless: !!p.headless, ...spec }, create: () => makeToolset({ runId: this.id, headless: !!p.headless, browser: "neutral", ...spec }) },
    });

    // This release ships no dealer directory: a search needs dealer_urls (or an explicit discovery: "locator").
    if (!p.dealer_urls?.length && (p.discovery ?? "auto") !== "locator" && !hasDirectory()) throw new Error(NO_DIRECTORY_MSG);
    if (p.dealer_urls?.length) {
      // "Search these dealer sites": no discovery. Each URL is one dealer (website = its origin + path, name = host;
      // the scanner reports the real name in its rows). Workers may open only these hosts; every policy rule applies.
      this.setStage("discover", { skipped: true, reason: "dealer_urls given" });
      const res = writeDealers(this.dir, dealerUrlsToDealers(p.dealer_urls));
      if (!res.ok) throw new Error(res.message);
      this.emitEvent("log", { who: "discovery", message: `using ${p.dealer_urls.length} dealer site(s) you gave; discovery skipped` });
    } else if (p.dealer_ids?.length || ((p.discovery ?? "auto") !== "locator" && (dir = findDealers({ area: p.area ?? undefined, zip: p.area ? undefined : p.zip,
        radius_miles: p.radius_miles ?? 50, exclude_dealer_ids: p.exclude_dealer_ids, makes, max: p.max_dealers ?? 40 })).dealers.length)) {
      // dealer_ids (picked on the map): exactly those directory dealers that have a website; no makes filter, no locator
      if (p.dealer_ids?.length) {
        dir = findDealers({ dealer_ids: p.dealer_ids, exclude_dealer_ids: p.exclude_dealer_ids, max: p.max_dealers ?? 150 });
        if (!dir.dealers.length) throw new Error("None of the dealers you picked has a website on file. Pick others, or paste their website addresses (\"Search these dealer sites\").");
      }
      // Discovery from the public dealer directory (directory/): plain code, no model, no maker locator.
      const res = writeDealers(this.dir, dir.dealers.map((d) => ({ name: d.name, city: d.city ?? undefined, state: d.state ?? undefined, zip: d.zip ?? undefined,
        lat: d.lat ?? undefined, lng: d.lng ?? undefined, distance_miles: d.distance_miles, website: d.website, notes: `from the dealer directory (${d.source})` }))
        .map((d) => Object.fromEntries(Object.entries(d).filter(([, v]) => v !== undefined))));
      if (!res.ok) throw new Error(res.message);
      this.setStage("discover", { skipped: true, reason: "dealer directory", found: dir.dealers.length, nearby_without_website: dir.nearby_without_website });
      this.nearbyWithoutWebsite = dir.nearby_without_website ?? 0;
      this.emitEvent("log", { who: "discovery", message: `${dir.dealers.length} dealer(s) from the dealer directory${dir.nearby_without_website ? `; ${dir.nearby_without_website} more ${p.area && areaPreposition(p.area) === "in" ? "in the area" : "nearby"} have no website on file (paste their addresses to include them)` : ""}` });
    } else {
      this.setStage("discover");
      await agent(fill(tpl("discover.md"), {
        MAKES: makes.join(" and "), RADIUS: p.radius_miles, ZIP: p.zip, AREA_LABEL: p.area_label ?? p.zip,
        VEHICLES: p.vehicles.join(", "), MAX_DEALERS: p.max_dealers ?? 40,
      }), { role: "discover" }, "discovery");
    }
    this.dealers = readJsonl(path.join(this.dir, "dealers.jsonl"));
    if (!this.dealers.length) throw new Error(hasDirectory() ? "No dealers found nearby in the dealer directory or through the maker's locator. Paste the dealers' website addresses (\"Search these dealer sites\") and search again." : `${NO_DIRECTORY_MSG}. The maker's locator found none either.`);
    if (this.stopReason) return;

    // Our own orchestrator: N workers, one batch each, all in parallel (default 4, the responsible-use limit).
    const batches = this.writeBatches(p.agents ?? 4);
    this.setStage("scan", { batches: batches.map((b) => ({ letter: b.letter, dealer_ids: b.dealers.map((d) => d.id), dealer_count: b.dealers.length })), dealers: this.dealerSummary(), ...this.progress() });
    const timer = setInterval(() => this.emitEvent("progress", this.progress()), 2000);
    try {
      // fast (beta) = code reads the pages, one small-model call per dealer (scan/efficient.mjs); thorough (default) = agent sessions
      const efficient = p.scan_mode === "fast";
      if (!efficient) {
        await Promise.all(batches.map((b) => agent(this.workerBrief(b.letter), { role: "scan", batch: b.letter }, `batch ${b.letter}`)
          .catch((e) => this.emitEvent("log", { who: `batch ${b.letter}`, message: `failed: ${e.message}` }))));
      } else {
        // Efficient scan: code reads the pages, one short model call per dealer; the agent only for fallbacks.
        const fallback = [];
        await Promise.all(batches.map(async (b) => {
          const who = `batch ${b.letter}`;
          let browser = null;
          try {
            const bo = this.browserOptions ?? {};
            browser = await createPlaywrightBrowser({ headless: !!p.headless, ...bo, policyOptions: { ...(bo.policyOptions ?? {}), signal: this.abort.signal },
              allowedSites: new Set(b.dealers.flatMap((d) => [d.website, d.specials_url].filter(Boolean).map(siteOf))),
              shotsDir: path.join(this.dir, "screenshots", b.letter) });
            const r = await scanBatchEfficient({ dir: this.dir, letter: b.letter, dealers: b.dealers, params: p, provider: this.provider,
              browser, signal: this.abort.signal, onEvent: (ev) => this.onAgent(ev, who) });
            fallback.push(...r.fallback);
          } catch (e) {
            this.emitEvent("log", { who, message: `efficient scan failed (${e.message.slice(0, 120)}); the agent reads this batch` });
            fallback.push(...b.dealers.filter((d) => !this.allRows().some((r) => r.dealer_id === d.id)).map((d) => ({ ...d, fallback_reason: "efficient scan error" })));
          } finally { await browser?.close().catch(() => {}); }
        }));
        if (fallback.length && !this.stopReason) {
          // the old path, for just these dealers: extra batches with letters after the scan batches
          const per = Math.ceil(fallback.length / Math.min(p.agents ?? 4, fallback.length));
          const fbBatches = [];
          for (let i = 0; i < fallback.length && fbBatches.length < 26 - batches.length; i += per) {
            const letter = String.fromCharCode(65 + batches.length + fbBatches.length);
            const ds = fallback.slice(i, i + per).map(({ fallback_reason, ...d }) => d);
            fs.writeFileSync(path.join(this.dir, `dealers_${letter}.json`), JSON.stringify(ds, null, 2));
            fbBatches.push(letter);
          }
          this.emitEvent("log", { who: "scan", message: `agent fallback for ${fallback.length} dealer(s): ${fallback.map((d) => `${d.name} (${d.fallback_reason})`).join("; ").slice(0, 400)}` });
          await Promise.all(fbBatches.map((letter) => agent(this.workerBrief(letter), { role: "scan", batch: letter }, `fallback ${letter}`)
            .catch((e) => this.emitEvent("log", { who: `fallback ${letter}`, message: `failed: ${e.message}` }))));
        }
      }
    } finally { clearInterval(timer); }
  }

  writeBatches(n) {
    const batches = makeBatches(this.dealers, n);
    for (const b of batches) fs.writeFileSync(path.join(this.dir, `dealers_${b.letter}.json`), JSON.stringify(b.dealers, null, 2));
    return batches;
  }

  workerBrief(letter) {
    const p = this.params;
    const modeText = { lease: "Lease", new: "New-car purchase and finance", used: "Used-car", any: "Lease, new-car purchase and used-car" }[p.mode];
    const modePages = {
      lease: "Lease specials are the target; skip purchase-only offers.",
      new: "Target new-vehicle specials: advertised sale prices, discounts off MSRP and APR / finance offers. Skip leases.",
      used: "Target pre-owned / certified pre-owned specials with an advertised price. Record each advertised car (with VIN or stock and odometer); do not crawl the whole used inventory.",
      any: "The shopper is open to leasing or buying, new or used. Record lease specials, new-car sale and finance offers, and advertised pre-owned specials; set each row's mode (lease, new or used) to what that offer is. Do not crawl the whole used inventory.",
    }[p.mode];
    const example = {
      lease: { dealer_id: "d-001", dealer_name: "Example Motors", status: "OFFER", mode: "lease", make: "Honda", model: "Civic", trim: "Sport", year: 2026, body: "sedan", hybrid: "N", msrp: 28000, monthly: 229, due_at_signing: 3999, customer_cash_due: 3999, term_months: 36, miles_per_year: 10000, das_includes_first_payment: "Y", acquisition_fee: 650, acquisition_fee_in_das: "unknown", monthly_includes_tax: "N", eligibility: "none", single_vin: "N", expires: "2027-01-04", source_url: "https://www.example.com/specials", price_source: "text", fine_print: "up to 600 chars of the key disclaimer", checked_at: "2027-01-02 10:15" },
      new: { dealer_id: "d-001", dealer_name: "Example Motors", status: "OFFER", mode: "new", make: "Toyota", model: "Camry", trim: "LE", year: 2026, body: "sedan", msrp: 30195, sale_price: 29250, apr: 2.99, finance_term_months: 60, finance_down: 3000, doc_fee: 150, eligibility: "none", expires: "2027-01-31", source_url: "https://www.example.com/specials", price_source: "text", fine_print: "...", checked_at: "2027-01-02 10:15" },
      used: { dealer_id: "d-001", dealer_name: "Example Motors", status: "OFFER", mode: "used", make: "Tesla", model: "Model 3", trim: "Long Range", year: 2022, body: "sedan", mileage: 31000, sale_price: 26990, vin_or_stock: "stock P1234", doc_fee: 200, single_vin: "Y", source_url: "https://www.example.com/used/p1234", price_source: "text", fine_print: "...", checked_at: "2027-01-02 10:15" },
    }[p.mode === "any" ? "lease" : p.mode];
    return fill(tpl("scan-worker.md"), {
      BATCH: letter, NOW: new Date().toLocaleString("sv-SE").slice(0, 16), MODE_TEXT: modeText, VEHICLES: p.vehicles.join(", "), ZIP: p.zip || "(none given)",
      MILES: p.miles_per_year ?? 10000, MODE_PAGES: modePages, MODES: p.mode === "any" ? "lease, new or used: per offer" : p.mode, PAGES_PER_DEALER: "5-10",
      EXAMPLE_ROWS: JSON.stringify({ rows: [example, { dealer_id: "d-002", dealer_name: "Other Motors", status: "BLOCKED", notes: "Access Denied page twice", checked_at: "2027-01-02 10:20" }] }, null, 1),
    });
  }

  // ---------------------------------------------------------------- dry run (fictional demo data)
  async dry() {
    const searches = JSON.parse(fs.readFileSync(path.join(DEMO, "searches.json"), "utf8"));
    const s = searches.find((x) => x.id === this.params.demo_id) ?? searches.find((x) => x.mode === this.params.mode) ?? searches[0];
    this.demo = s;
    this.params = { ...this.params, mode: s.mode, vehicles: s.vehicles, zip: s.area.zip, radius_miles: s.area.radius_miles, area_label: s.area.label };
    this.assumptions = { ...this.assumptions, ...s.assumptions, ...pick(this.params, ["tax_rate"]) };
    const demoDealers = JSON.parse(fs.readFileSync(path.join(DEMO, s.dealers_file), "utf8"));
    const demoOffers = JSON.parse(fs.readFileSync(path.join(DEMO, s.offers_file), "utf8"));
    const tick = Math.max(5, Number(this.params.dry_run_ms_per_dealer ?? 250));
    const mcp = startMcp(this.id, { role: "discover", browser: "none" });
    const workers = [];
    try {
      this.setStage("discover");
      const idMap = new Map();
      for (let i = 0; i < demoDealers.length; i += 10) {
        const chunk = demoDealers.slice(i, i + 10);
        const res = await mcp.call("add_dealers", { dealers: chunk.map((d) => ({
          name: d.name, city: d.city, lat: d.lat, lng: d.lng, website: d.website, phone: d.phone, platform: d.platform })) });
        if (res.isError) throw new Error(res.text);
        await sleep(tick);
        this.emitEvent("log", { who: "discovery", message: res.text });
      }
      this.dealers = readJsonl(path.join(this.dir, "dealers.jsonl"));
      demoDealers.forEach((d, i) => idMap.set(d.id, this.dealers[i].id));
      this.dealers.forEach((d, i) => { d.expected_offers = demoOffers.filter((o) => o.dealer_id === demoDealers[i].id).length; });

      const batches = this.writeBatches(this.params.agents ?? 8);
      this.setStage("scan", { batches: batches.map((b) => ({ letter: b.letter, dealer_ids: b.dealers.map((d) => d.id) })), dealers: this.dealerSummary(), ...this.progress() });
      this.usage.at_scan_start = 0.05;
      const demoById = new Map(demoDealers.map((d) => [idMap.get(d.id), d]));
      let done = 0;
      for (const b of batches) { b.mcp = startMcp(this.id, { role: "scan", batch: b.letter, browser: "none" }); workers.push(b.mcp); }
      await Promise.all(batches.map(async (b) => {
        for (const d of b.dealers) {
          if (this.stopReason) return;
          await sleep(tick * (0.5 + Math.random()));
          const dd = demoById.get(d.id);
          const offers = demoOffers.filter((o) => idMap.get(o.dealer_id) === d.id);
          const rows = dd.access === "blocked"
            ? [{ dealer_id: d.id, dealer_name: d.name, status: "BLOCKED", notes: "dry run: blocked in demo data", checked_at: stamp() }]
            : offers.length ? offers.map((o) => demoOfferToRow(o, d, stamp())) : [{ dealer_id: d.id, dealer_name: d.name, status: "NO_OFFERS", checked_at: stamp() }];
          const res = await b.mcp.call("add_rows", { rows });
          if (res.isError) this.emitEvent("log", { who: `batch ${b.letter}`, message: res.text.slice(0, 500) });
          this.emitEvent("tool", { who: `batch ${b.letter}`, tool: "add_rows", dealer_id: d.id, dealer: d.name, result: res.text.split("\n")[0] });
          done++;
          this.onAgent({ type: "usage", five_hour: 0.05 + (0.5 * done) / this.dealers.length, seven_day: 0.3, status: "allowed" }, "dry-run");
          this.emitEvent("progress", this.progress());
        }
      }));
    } finally { mcp.close(); workers.forEach((w) => w.close()); }
  }

  // ---------------------------------------------------------------- rank and save
  finish() {
    this.setStage("rank");
    const rows = this.allRows();
    // rows the cost model can't price are left out of the ranking and reported (never ranked with null/NaN)
    const offers = rankRows(rows, this.assumptions, { onSkip: (row, message) => this.emitEvent("log", { who: "rank", message: `not ranked: ${row.dealer_name ?? row.dealer_id} ${row.model ?? ""} ${row.trim ?? ""}: ${message}`.slice(0, 300) }) });
    const prog = this.progress();
    const p = this.params;
    const dealers = (this.dealers ?? []).map((d) => {
      const rs = rows.filter((r) => r.dealer_id === d.id);
      const blocked = rs.some((r) => r.status === "BLOCKED") && !rs.some((r) => r.status === "OFFER");
      const named = d.notes === "given by the user" ? rs.find((r) => r.dealer_name && r.dealer_name !== d.name)?.dealer_name : null;
      return { id: d.id, name: named ?? d.name, city: d.city ?? null, lat: d.lat ?? null, lng: d.lng ?? null, website: d.website,
        phone: d.phone ?? null, platform: d.platform ?? null,
        access: blocked ? "blocked" : rs.some((r) => r.price_source === "image") ? "images" : "text",
        offers_found: rs.filter((r) => r.status === "OFFER").length,
        status: !rs.length ? "Not read" : blocked ? "Blocked" : rs.some((r) => r.status === "OFFER") ? "Read" : "No offers" };
    });
    const results = {
      search: {
        id: this.id, title: `${p.vehicles.join(" & ")} ${p.mode === "any" ? "lease and purchase" : p.mode} offers ${p.area_label || p.zip ? (p.area ? areaPreposition(p.area) : "near") + " " + (p.area_label ?? p.zip) : "at the dealers you chose"}`, mode: p.mode,
        area: { label: p.area_label ?? p.zip ?? null, text: p.area_label ?? null, zip: p.zip || null, radius_miles: p.radius_miles,
          ...(p.area_plain ? { include: p.area_plain.include, exclude: p.area_plain.exclude } : {}), ...(p.dealer_ids?.length ? { dealer_ids: p.dealer_ids } : {}) }, vehicles: p.vehicles,
        assumptions: pick(this.assumptions, ["tax_rate", "miles_per_year", "registration_first_year", "registration_renewal", "registration_label", "registration_state", "discount_rate"]),
        run: { started: this.started.toISOString(), minutes: Math.round((Date.now() - this.started) / 60000), agents: p.agents ?? 4, provider: this.provider.name,
          dealers_found: prog.dealers_total, dealers_read: prog.dealers_done - prog.dealers_blocked, dealers_blocked: prog.dealers_blocked,
          offers_found: offers.length, dry_run: this.dryRun, stopped: this.stopReason ?? null,
          scan_mode: p.scan_mode === "fast" ? "fast" : "thorough", tokens: { in: this.usage.tokens_in ?? 0, out: this.usage.tokens_out ?? 0 } },
      },
      dealers, offers,
    };
    results.search.run.outcome = outcome({ rows, offers, dealers, params: p, stopped: this.stopReason, nearbyWithoutWebsite: this.nearbyWithoutWebsite ?? 0 });
    if (this.dryRun && this.demo) results.search.run.demo_source = this.demo.id;
    fs.writeFileSync(path.join(this.dir, "results.json"), JSON.stringify(results, null, 2));
    this.results = results;
    // calibration for /api/estimate: tokens vs. the plan's 5-hour utilization change, real runs only (local file)
    const u = this.usage;
    if (!this.dryRun && u.first_five_hour != null && u.five_hour > u.first_five_hour) {
      const spent = (u.tokens_in ?? 0) + (u.tokens_out ?? 0) - (u.tokens_at_first ?? 0);
      const share = spent / Math.max(1, (u.tokens_in ?? 0) + (u.tokens_out ?? 0));
      if (spent > 0) recordCalibration({ scan_mode: results.search.run.scan_mode, dealers: dealers.length, tokens_in: Math.round((u.tokens_in ?? 0) * share),
        tokens_out: Math.round((u.tokens_out ?? 0) * share), five_hour_first: u.first_five_hour, five_hour_last: u.five_hour, resets_at: u.resets_at ?? null });
    }
    this.state = "done";
    this.writeStatus("done", { stopped: this.stopReason ?? null });
    this.emitEvent("done", { id: this.id, offers: offers.length, dealers: dealers.length, stopped: this.stopReason ?? null });
  }
}

/**
 * Why a run shows few or no offers, for the UI to explain (results.search.run.outcome):
 *   { reason: null | "all_blocked" | "no_matching_offers" | "not_priceable" | "over_budget" | "stopped" | "no_dealers",
 *     message, dealers_total, dealers_blocked, dealers_no_offers, offers_total, over_budget: { max_monthly, count, cheapest_all_in } | null,
 *     nearby_without_website }
 * over_budget counts offers whose all-in monthly cost is over max_monthly (the default results filter), whether or not all are.
 */
export function outcome({ rows, offers, dealers, params: p, stopped = null, nearbyWithoutWebsite = 0 }) {
  const blocked = dealers.filter((d) => d.status === "Blocked").length, noOffers = dealers.filter((d) => d.status === "No offers").length;
  const priced = offers.filter((o) => o.true_cost?.monthly_all_in != null);
  const max = p.max_monthly != null ? Number(p.max_monthly) : null;
  const over = max != null ? priced.filter((o) => o.true_cost.monthly_all_in > max) : [];
  const cheapest = priced.length ? Math.round(Math.min(...priced.map((o) => o.true_cost.monthly_all_in))) : null;
  const offerRows = rows.filter((r) => r.status === "OFFER").length;
  let reason = null, message = null;
  const more = nearbyWithoutWebsite ? ` ${nearbyWithoutWebsite} more dealer(s) in the area have no website on file; paste their sites to include them.` : "";
  if (!dealers.length) { reason = "no_dealers"; message = "No dealers with a website were found in this area." + more; }
  else if (!offers.length && stopped) { reason = "stopped"; message = `The search stopped early (${stopped}) before any offer was recorded.`; }
  else if (!offers.length && blocked === dealers.length) { reason = "all_blocked"; message = `All ${blocked} dealer site(s) blocked automated reading (robots.txt, a CAPTCHA or an access check), so nothing could be read. Try a wider area, paste other dealers' sites, or add a quote you found.${more}`; }
  else if (!offers.length && offerRows) { reason = "not_priceable"; message = `${offerRows} offer(s) were found but none had enough numbers to compute a true cost.`; }
  else if (!offers.length) { reason = "no_matching_offers"; message = `No advertised ${p.mode} offers for ${p.vehicles.join(" or ")} at the ${dealers.length - blocked} dealer(s) read${blocked ? ` (${blocked} blocked)` : ""}.${more}`; }
  else if (max != null && over.length === priced.length) { reason = "over_budget"; message = `All ${priced.length} offer(s) are over your $${max}/mo budget once taxes and fees are included (cheapest: $${cheapest}/mo all-in).`; }
  return { reason, message, dealers_total: dealers.length, dealers_blocked: blocked, dealers_no_offers: noOffers, offers_total: offers.length,
    over_budget: max != null ? { max_monthly: max, count: over.length, cheapest_all_in: cheapest } : null, nearby_without_website: nearbyWithoutWebsite };
}

/** Load a finished run from disk (survives a server restart). */
export function loadResults(id) {
  const r = runs.get(id);
  if (r?.results) return r.results;
  const f = path.join(runDir(id), "results.json");
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, "utf8"));
  return loadDemoResults(id);
}

/** A recorded demo search (demo-data/) in the same { search, dealers, offers } shape as a run's results. */
export function loadDemoResults(id) {
  const sf = path.join(DEMO, "searches.json");
  if (!fs.existsSync(sf)) return null;
  const s = JSON.parse(fs.readFileSync(sf, "utf8")).find((x) => x.id === id);
  if (!s) return null;
  const read = (f) => JSON.parse(fs.readFileSync(path.join(DEMO, f), "utf8"));
  return { search: { ...s, run: { ...s.run, demo: true } }, dealers: read(s.dealers_file), offers: read(s.offers_file) };
}

export function listRuns() {
  if (!fs.existsSync(RUNS)) return [];
  return fs.readdirSync(RUNS).filter((d) => fs.existsSync(path.join(RUNS, d, "results.json"))).sort().reverse();
}
/** Finished runs with their titles, newest first: [{ id, title, started }] (cached per results.json mtime). */
const runMeta = new Map();
export function listRunSummaries() {
  return listRuns().map((id) => {
    const f = path.join(RUNS, id, "results.json");
    const m = fs.statSync(f).mtimeMs, c = runMeta.get(id);
    if (c && c.m === m) return c.v;
    let v = { id, title: null, started: null };
    try { const r = JSON.parse(fs.readFileSync(f, "utf8")); v = { id, title: r.search?.title ?? null, started: r.search?.run?.started ?? null }; } catch { /* unreadable: id only */ }
    runMeta.set(id, { m, v });
    return v;
  });
}

/**
 * Runs that will never finish: a run folder with params.json, no results.json, not running in this process, and not
 * recorded as an error. That happens when the engine stopped (restart, crash) mid-run. Newest first:
 * [{ id, state: "interrupted" | "error", started, error?, title }]
 */
// This engine process. A run folder whose status names a live process other than this one belongs to another engine
// (another port, a test server): it is never listed or marked as interrupted here.
export const INSTANCE = `${process.pid}-${Date.now().toString(36)}`;
export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}
export function unfinishedRuns() {
  if (!fs.existsSync(RUNS)) return [];
  const out = [];
  for (const id of fs.readdirSync(RUNS)) {
    const dir = path.join(RUNS, id);
    if (!fs.existsSync(path.join(dir, "params.json")) || fs.existsSync(path.join(dir, "results.json")) || runs.get(id)?.state === "running") continue;
    let st = {}, p = {};
    try { st = JSON.parse(fs.readFileSync(path.join(dir, "status.json"), "utf8")); } catch { /* older run: no status file */ }
    try { p = JSON.parse(fs.readFileSync(path.join(dir, "params.json"), "utf8")); } catch { /* unreadable */ }
    if (st.state === "running" && st.instance !== INSTANCE && pidAlive(st.pid)) continue;   // another live engine's run
    if (st.state === "running" && st.instance === INSTANCE) continue;                        // ours, still in this process
    const state = st.state === "error" || runs.get(id)?.state === "error" ? "error" : "interrupted";
    out.push({ id, state, started: st.started ?? null, ...(st.error ? { error: st.error } : {}),
      title: `${(p.vehicles ?? []).join(" & ") || "Search"} ${p.mode ?? ""}${p.area_label || p.zip ? " near " + (p.area_label ?? p.zip) : ""}`.trim() });
  }
  return out.sort((a, b) => (a.id < b.id ? 1 : -1));
}

/** On engine start: record every run cut off by the previous stop as interrupted (status.json), so it stays visible. */
export function markInterrupted() {
  const list = unfinishedRuns().filter((r) => r.state === "interrupted");
  for (const r of list) {
    try { fs.writeFileSync(path.join(RUNS, r.id, "status.json"), JSON.stringify({ state: "interrupted", at: new Date().toISOString(), started: r.started, note: "the engine stopped before this search finished" })); } catch { /* best effort */ }
  }
  return list.length;
}

// ---------------------------------------------------------------- helpers
/** dealer_urls: 1-40 http(s) URLs; refused up front if on the built-in denylist or a proxy/cache host. */
export function checkDealerUrls(list) {
  const errs = [];
  if (!list.length || list.length > 40) return ["dealer_urls: 1-40 URLs"];
  for (const x of list) {
    let u;
    try { u = new URL(x); } catch { errs.push(`dealer_urls: not a URL: ${x.slice(0, 80)}`); continue; }
    if (!/^https?:$/.test(u.protocol)) { errs.push(`dealer_urls: only http(s): ${x.slice(0, 80)}`); continue; }
    if (isPrivateHost(u.hostname)) { errs.push(`dealer_urls: ${u.hostname} is a private or local address`); continue; }
    if (isBlocklisted(x) || isProxyHost(x) || isOptedOut(x)) errs.push(`dealer_urls: ${u.hostname} is a site Car-tographer never visits`);
  }
  return errs;
}

/** dealer_urls -> dealer records (one per distinct host+path). The URL given stays as the starting page. */
export function dealerUrlsToDealers(urls) {
  const seen = new Set(), out = [];
  for (const raw of urls) {
    const u = new URL(raw);
    const key = (u.hostname.replace(/^www\./, "") + u.pathname.replace(/\/+$/, "")).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const home = `${u.protocol}//${u.host}/`;
    out.push({ name: u.hostname.replace(/^www\./, ""), website: home, ...(u.pathname.length > 1 || u.search ? { specials_url: u.href } : {}), notes: "given by the user" });
  }
  return out;
}


function pick(o, keys) { return Object.fromEntries(keys.filter((k) => o[k] !== undefined && o[k] !== null && o[k] !== "").map((k) => [k, Number(o[k])])); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toISOString().slice(0, 16).replace("T", " ");

/** Talk to tools/mcp-server.mjs over stdio exactly as Claude would. */
function startMcp(runId, { role, batch = "", browser = "none" }) {
  const child = spawn(process.execPath, [path.join(ENGINE, "tools", "mcp-server.mjs")], { env: { ...process.env,
    CAR_TOGRAPHER_RUN: runId, CAR_TOGRAPHER_ROLE: role, CAR_TOGRAPHER_BATCH: batch, CAR_TOGRAPHER_BROWSER: browser } });
  const pending = new Map();
  let next = 1;
  readline.createInterface({ input: child.stdout }).on("line", (l) => {
    const m = JSON.parse(l);
    pending.get(m.id)?.(m); pending.delete(m.id);
  });
  const rpc = (method, params) => new Promise((resolve) => { const id = next++; pending.set(id, resolve); child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
  const ready = rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "dry-run", version: "0" } });
  return {
    async call(name, args) {
      await ready;
      const m = await rpc("tools/call", { name, arguments: args });
      return { isError: !!m.result?.isError, text: m.result?.content?.[0]?.text ?? m.error?.message };
    },
    close() { child.stdin.end(); child.kill(); },
  };
}

