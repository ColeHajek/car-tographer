// Unit tests, no dependencies:  node engine/test/run-tests.mjs
import assert from "node:assert/strict";
import { validateRows } from "../lib/schema.mjs";
import { outcome, unfinishedRuns, markInterrupted, listRunSummaries } from "../server/pipeline.mjs";
import { cleanUserOffers, buildSystem } from "../server/chat.mjs";
import { estimate, PRIORS, coverageNote } from "../server/estimate.mjs";
import { trueCost as tc, offerFromRow as ofr, excessRateIn, firstPaymentIn } from "../rank/rank.mjs";
import { findDealers, loadGeo, hasDirectory, NO_DIRECTORY_MSG } from "../lib/directory.mjs";
import { parseAreaText, validateArea } from "../lib/area.mjs";
import { runDir, setRunsDir, RUNS, ENGINE as ENGINE_DIR, pinSourceUrl, registrableDomain, writeRows, readJsonl, earliestExpiry } from "../lib/store.mjs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { makeBatches } from "../lib/store.mjs";
import { leaseCost, purchaseCost, rankRows, loanPayment, DEFAULT_ASSUMPTIONS as D, vinYearMismatch, rankOffers, offerFromRow } from "../rank/rank.mjs";

let n = 0;
const t = (name, fn) => { fn(); n++; console.log("ok -", name); };

const lease = { dealer_id: "d-001", dealer_name: "Example", status: "OFFER", mode: "lease", make: "Honda", model: "Civic",
  trim: "LX", year: 2026, monthly: "$209", due_at_signing: "1,499", term_months: 36, miles_per_year: 10000,
  source_url: "https://example.com/specials" };

t("valid lease row is normalized", () => {
  const { rows, errors } = validateRows([lease]);
  assert.deepEqual(errors, []);
  assert.equal(rows[0].monthly, 209);
  assert.equal(rows[0].due_at_signing, 1499);
});

t("whole batch rejected on one bad row; each problem listed once", () => {
  const { errors } = validateRows([lease, { ...lease, status: "MAYBE", monthly: "about 200", extra: 1 }]);
  assert.equal(errors.length, 3);
  assert.ok(errors.some((e) => e.includes("unknown keys")));
  assert.ok(errors.some((e) => e.includes("plain number")));
});

t("dealer id must be in the batch", () => {
  const { errors } = validateRows([lease], { dealerIds: new Set(["d-002"]) });
  assert.ok(errors[0].includes("not in your dealer list"));
});

t("mode-specific required fields", () => {
  const { errors } = validateRows([{ ...lease, term_months: undefined }]);
  assert.ok(errors.some((e) => e.includes("term_months required")));
  const used = validateRows([{ dealer_id: "d", status: "OFFER", mode: "used", make: "Tesla", model: "Model 3", year: 2021, source_url: "https://e.com" }]);
  assert.ok(used.errors.some((e) => e.includes("sale_price required")));
});

t("lease math: undisclosed acquisition fee is added and taxed, as in merge_and_rank.py", () => {
  const a = { ...D, tax_rate: 0.08625 };
  const c = leaseCost({ monthly: 209, due_at_signing: 1499, term_months: 36, miles_per_year: 10000, das_includes_first_payment: "N" }, a);
  assert.equal(c.breakdown.fees, 650 + 85);
  assert.equal(c.breakdown.payments, 209 * 36);
  assert.equal(c.breakdown.registration, 450 + 2 * 300);
  assert.equal(c.breakdown.tax, Math.round(209 * 36 * 0.08625 + (1499 + 735) * 0.08625));
  // PV-level monthly is above simple total / term because most cash is paid early
  assert.ok(c.monthly_all_in > c.total / 36);
});

t("lease math: acquisition fee in DAS and tax-included payment add nothing", () => {
  const c = leaseCost({ monthly: 300, due_at_signing: 3000, term_months: 36, miles_per_year: 12000, acquisition_fee_in_das: "Y",
    monthly_includes_tax: "Y", das_includes_tax_and_registration: "Y", doc_fee: 0 }, { ...D, tax_rate: 0.1 });
  assert.equal(c.breakdown.tax, 0);
  assert.equal(c.breakdown.fees, 0);
  assert.equal(c.breakdown.registration, 600);
});

t("lease math: mileage shortfall penalty", () => {
  const c = leaseCost({ monthly: 200, due_at_signing: 2000, term_months: 36, miles_per_year: 7500, excess_mile_fee: 0.2 }, { ...D, miles_per_year: 12000 });
  assert.equal(c.breakdown.mileage_penalty, Math.round(4500 * 3 * 0.2));
});

t("customer cash due is used instead of a headline that includes lease cash", () => {
  const c = leaseCost({ monthly: 289, due_at_signing: 2910, customer_cash_due: 2410, term_months: 36, miles_per_year: 10000 }, D);
  assert.equal(c.breakdown.due_at_signing, 2410);
  assert.ok(c.catches[0].includes("you don't pay"));
});

t("loan payment matches the standard formula", () => {
  assert.equal(Math.round(loanPayment(26250, 2.99, 72) * 100) / 100, 398.72);
});

t("purchase (v1): cash over 60 months, financed over the loan term, no resale unless enabled", () => {
  const a = { ...D, tax_rate: 0.0625 };
  const cash = purchaseCost({ mode: "new", sale_price: 30000 }, a);
  assert.equal(cash.spread_months, 60);
  assert.equal(cash.resale_estimate, null);
  assert.equal(cash.breakdown.due_at_signing, 30000);
  const fin = purchaseCost({ mode: "new", sale_price: 29250, apr: 2.99, finance_term_months: 72, finance_down: 3000 }, a);
  assert.equal(fin.spread_months, 72);
  assert.equal(fin.monthly, 398.72);
  const withResale = purchaseCost({ mode: "new", sale_price: 30000 }, { ...a, subtract_resale: true });
  assert.ok(withResale.resale_estimate > 0 && withResale.monthly_all_in < cash.monthly_all_in);
});

t("total is a present value of all cash flows", () => {
  const c = leaseCost({ monthly: 209, due_at_signing: 1499, term_months: 36, miles_per_year: 10000, das_includes_first_payment: "N" }, { ...D, tax_rate: 0.08625 });
  const nominal = Object.values(c.breakdown).reduce((s, x) => s + x, 0);
  assert.ok(c.total < nominal);
});

t("ranking: open-to-all before conditional unless eligible; rank_in_trim; dedupe", () => {
  const rows = [
    { ...validateRows([lease]).rows[0], monthly: 199, eligibility: "loyalty" },
    { ...validateRows([lease]).rows[0], monthly: 209, eligibility: "none" },
    { ...validateRows([lease]).rows[0], monthly: 209, eligibility: "none" },
  ];
  let r = rankRows(rows, { tax_rate: 0.08, today: "2026-12-22" });
  assert.equal(r.length, 2);
  assert.equal(r[0].price.monthly, 209);
  assert.equal(r[1].rank_in_trim, 2);
  r = rankRows(rows, { tax_rate: 0.08, eligible_for: ["loyalty"], today: "2026-12-22" });
  assert.equal(r[0].price.monthly, 199);
});

t("stale expiry is flagged", () => {
  const r = rankRows([{ ...validateRows([lease]).rows[0], expires: "2026-01-04" }], { today: "2026-12-22" });
  assert.equal(r[0].flags.stale, true);
});

t("batches are balanced and capped at 8", () => {
  const ds = Array.from({ length: 30 }, (_, i) => ({ id: `d-${i}` }));
  const b = makeBatches(ds, 12);
  assert.equal(b.length, 8);
  assert.equal(b.reduce((s, x) => s + x.dealers.length, 0), 30);
  assert.ok(Math.max(...b.map((x) => x.dealers.length)) - Math.min(...b.map((x) => x.dealers.length)) <= 1);
});

t("run outcome explains zero or hidden results: all blocked, no matching offers, over budget, stopped, no dealers", () => {
  const p = { mode: "lease", vehicles: ["Honda Civic"], max_monthly: 300 };
  const D = (status) => ({ status });
  const off = (m) => ({ true_cost: { monthly_all_in: m } });
  assert.equal(outcome({ rows: [], offers: [], dealers: [D("Blocked"), D("Blocked")], params: p, nearbyWithoutWebsite: 35 }).reason, "all_blocked");
  assert.match(outcome({ rows: [], offers: [], dealers: [D("Blocked")], params: p, nearbyWithoutWebsite: 35 }).message, /35 more dealer/);
  assert.equal(outcome({ rows: [{ status: "NO_OFFERS" }], offers: [], dealers: [D("No offers"), D("Blocked")], params: p }).reason, "no_matching_offers");
  const o = outcome({ rows: [], offers: [off(441), off(520)], dealers: [D("Read")], params: p });
  assert.equal(o.reason, "over_budget"); assert.deepEqual(o.over_budget, { max_monthly: 300, count: 2, cheapest_all_in: 441 }); assert.match(o.message, /\$300\/mo.*\$441\/mo/);
  const some = outcome({ rows: [], offers: [off(280), off(520)], dealers: [D("Read")], params: p });
  assert.equal(some.reason, null); assert.equal(some.over_budget.count, 1);
  assert.equal(outcome({ rows: [], offers: [], dealers: [D("Not read")], params: p, stopped: "stopped by user" }).reason, "stopped");
  assert.equal(outcome({ rows: [], offers: [], dealers: [], params: p }).reason, "no_dealers");
  assert.equal(outcome({ rows: [{ status: "OFFER" }], offers: [], dealers: [D("Read")], params: p }).reason, "not_priceable");
});

t("rank: expired offers are never ranked and say so; VIN year mismatch is a catch; a qualifying shopper's loyalty offers rank normally", () => {
  const base = { status: "OFFER", mode: "lease", make: "Honda", model: "Civic", trim: "LX", year: 2026, monthly: 250, due_at_signing: 2000, term_months: 36, miles_per_year: 10000, dealer_id: "d-1", dealer_name: "x", source_url: "https://x.example/", checked_at: "2026-12-20" };
  const A = { tax_rate: 0.08, today: "2026-12-22" };
  const offers = rankRows([{ ...base, expires: "2026-12-01" }, { ...base, monthly: 300, expires: "2027-01-04" }], A);
  const exp = offers.find((o) => o.flags.expires === "2026-12-01");
  assert.equal(exp.rank, null); assert.equal(exp.flags.expired, true); assert.ok(exp.catches.some((c) => /^Expired on 2026-12-01; not ranked/.test(c)));
  assert.equal(offers.find((o) => o.flags.expires === "2027-01-04").rank, 1);
  // re-ranked later: an offer that has expired since is dropped from the ranking
  const later = rankOffers(offers.map((o) => ({ ...o, flags: { ...o.flags } })), { today: "2027-02-01" });
  assert.ok(later.every((o) => o.rank === null));
  assert.equal(vinYearMismatch("1HGCY1F30TA000001", 2026), null, "T = 2026");
  assert.match(vinYearMismatch("1HGCY1F30SA000001", 2026), /VIN says model year 2025, but the listing says 2026/);
  assert.equal(vinYearMismatch("STOCK123", 2026), null);
  const rows = rankRows([{ ...base, vin_or_stock: "1HGCY1F30SA000001", single_vin: "Y" }], A);
  assert.ok(rows[0].catches.some((c) => /VIN says model year 2025/.test(c)));
  // loyalty offer: after open offers for a non-qualifying shopper, in cost order for a qualifying one
  const two = [{ ...base, monthly: 200, eligibility: "Loyalty: current Honda owners" }, { ...base, monthly: 260 }];
  assert.equal(rankRows(two, A).find((o) => o.price.monthly === 200).rank, 2);
  assert.equal(rankRows(two, { ...A, eligible_for: ["loyalty"] }).find((o) => o.price.monthly === 200).rank, 1);
});

t("a run cut off by an engine stop is listed as interrupted (and marked on start), never silently gone", () => {
  const id = "20000101000000-test";
  const dir = runDir(id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "params.json"), JSON.stringify({ mode: "lease", vehicles: ["Honda Civic"], area_label: "Fresno, CA (25 mi)" }));
  try {
    const u = unfinishedRuns().find((x) => x.id === id);
    assert.equal(u.state, "interrupted"); assert.equal(u.title, "Honda Civic lease near Fresno, CA (25 mi)");
    assert.ok(markInterrupted() >= 1);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "status.json"), "utf8")).state, "interrupted");
    fs.writeFileSync(path.join(dir, "status.json"), JSON.stringify({ state: "error", error: "boom" }));
    assert.equal(unfinishedRuns().find((x) => x.id === id).state, "error");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

t("chat: the shopper's added quotes are checked and included in the chat context", () => {
  const { offers, dropped } = cleanUserOffers([{ mode: "lease", dealer_name: "Coastline\nHonda", rank_if_added: 2, vehicle: { make: "Honda", model: "Civic", year: 2026 },
    price: { monthly: 229, due_at_signing: 1999, term_months: 36 }, true_cost: { monthly_all_in: 301.5 } }, { mode: "boat" }, "x", { mode: "lease", vehicle: { make: "Honda" }, true_cost: {} }]);
  assert.equal(offers.length, 1); assert.equal(dropped, 3); assert.equal(offers[0].dealer_name, "Coastline Honda");
  const results = { search: { title: "t", mode: "lease", area: { label: "Fresno, CA (25 mi)" }, assumptions: {}, run: { dealers_read: 1, dealers_blocked: 0 } }, dealers: [], offers: [] };
  const sys = buildSystem(results, offers);
  assert.match(sys, /user quote \| Coastline Honda \| 2026 Honda Civic/); assert.match(sys, /would rank #2/); assert.match(sys, /Fresno, CA \(25 mi\)/);
});

t("estimate: per-dealer priors, blocked dealers cost about nothing, fast-mode fallback in the high case, plan share only from own history", () => {
  const e = estimate({ dealers: 10, scan_mode: "thorough", agents: 2 }, []);
  assert.deepEqual(e.tokens_in_est, { low: 5 * PRIORS.thorough.in, mid: 7 * PRIORS.thorough.in, high: 10 * PRIORS.thorough.in });
  assert.equal(e.plan_pct_est, null); assert.equal(e.plan, null); assert.equal(e.basis, "no history yet");
  assert.equal(e.minutes_est.mid, Math.round(((10 * 0.7 / 2) * (40 + 8 * 5) + 30) / 60 * 10) / 10);
  const f = estimate({ dealers: 10, scan_mode: "fast", agents: 4 }, []);
  assert.equal(f.tokens_in_est.mid, 7 * PRIORS.fast.in);
  assert.equal(f.tokens_in_est.high, 10 * PRIORS.fast.in + 10 * 0.2 * PRIORS.thorough.in);
  // history: median of utilization change per token
  const now = new Date().toISOString();
  const h = [{ at: now, tokens_in: 900000, tokens_out: 100000, five_hour_first: 0.10, five_hour_last: 0.20 },   // 0.1 per 1M
             { at: now, tokens_in: 1800000, tokens_out: 200000, five_hour_first: 0.20, five_hour_last: 0.50 },  // 0.15 per 1M
             { at: now, tokens_in: 1000000, tokens_out: 0, five_hour_first: 0.5, five_hour_last: 0.6 }];         // 0.1 per 1M
  const c = estimate({ dealers: 10, scan_mode: "thorough", agents: 4 }, h);
  const tot = c.tokens_in_est.mid + c.tokens_out_est.mid;
  assert.equal(c.plan_pct_est.mid, Math.round(0.1 / 1e6 * tot * 1000) / 10);
  assert.equal(c.plan.used_pct, 60); assert.match(c.basis, /your own history \(3 past searches\)/);
  const unknown = estimate({ dealers: null, scan_mode: "fast", locator: true }, []);
  assert.equal(unknown.dealers, null); assert.equal(unknown.assumptions.dealers_assumed, 10);
});

t("batches: dealers are split evenly across 1-8 agents (largest expected work first)", () => {
  const ds = Array.from({ length: 13 }, (_, i) => ({ id: "d" + i, expected_offers: i % 3 }));
  for (const n of [1, 2, 4, 8, 12]) {
    const b = makeBatches(ds, n);
    assert.equal(b.length, Math.min(n, 8));
    const sizes = b.map((x) => x.dealers.length);
    assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 2, n + ": " + sizes);
    assert.equal(sizes.reduce((a, x) => a + x, 0), 13);
  }
});

t("another live engine's run is never marked interrupted; a dead engine's run is; dry-run servers use their own runs folder", () => {
  const live = "20000101000001-live", dead = "20000101000002-dead";
  const deadPid = spawnSync(process.execPath, ["-e", "0"]).pid;              // a process that has exited
  for (const [id, pid] of [[live, process.ppid], [dead, deadPid]]) {
    fs.mkdirSync(runDir(id), { recursive: true });
    fs.writeFileSync(path.join(runDir(id), "params.json"), JSON.stringify({ mode: "lease", vehicles: ["Honda Civic"] }));
    fs.writeFileSync(path.join(runDir(id), "status.json"), JSON.stringify({ state: "running", pid, instance: "other" }));
  }
  try {
    const u = unfinishedRuns();
    assert.ok(!u.some((x) => x.id === live), "a run owned by a live process is left alone");
    assert.equal(u.find((x) => x.id === dead)?.state, "interrupted");
    markInterrupted();
    assert.equal(JSON.parse(fs.readFileSync(path.join(runDir(live), "status.json"), "utf8")).state, "running");
  } finally { for (const id of [live, dead]) fs.rmSync(runDir(id), { recursive: true, force: true }); }
  const before = RUNS;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ct-runs-"));
  try {
    setRunsDir(tmp);
    assert.ok(runDir("x1").startsWith(tmp)); assert.equal(process.env.CAR_TOGRAPHER_RUNS_DIR, tmp);
    assert.deepEqual(unfinishedRuns(), []);
  } finally { setRunsDir(before); delete process.env.CAR_TOGRAPHER_RUNS_DIR; fs.rmSync(tmp, { recursive: true, force: true }); }
});

t("other_dealer_fees (e-filing, prep) are added to upfront fees like the doc fee, with a catch; 0 when missing", () => {
  const L = { mode: "lease", monthly: 300, due_at_signing: 3000, term_months: 36, miles_per_year: 10000, doc_fee: 999 };
  const A = { ...D, tax_rate: 0.08 };
  const a = leaseCost(L, A), b = leaseCost({ ...L, other_dealer_fees: 399.87 }, A);
  assert.equal(b.breakdown.fees - a.breakdown.fees, 400);
  assert.ok(b.monthly_all_in > a.monthly_all_in); assert.ok(b.catches.includes("$400 other dealer fees (filing etc.) are not in the advertised numbers"));
  const P = { mode: "new", sale_price: 30000, doc_fee: 999 };
  assert.equal(purchaseCost({ ...P, other_dealer_fees: 400 }, A).breakdown.fees - purchaseCost(P, A).breakdown.fees, 400);
  assert.deepEqual(validateRows([{ dealer_id: "d-1", dealer_name: "x", status: "OFFER", mode: "lease", make: "Mazda", model: "CX-5", trim: "S", year: 2026, monthly: 300, due_at_signing: 3000, term_months: 36, other_dealer_fees: 399.87, source_url: "https://x.example/", checked_at: "2026-12-22" }], { dealerIds: new Set(["d-1"]) }).errors, []);
});

t("estimate minutes: more agents never take longer, and take less when there are more dealers than agents", () => {
  for (const mode of ["thorough", "fast"]) for (const dealers of [1, 3, 8, 13, 40]) {
    let prev = null, prevSec = null;
    for (let agents = 1; agents <= 8; agents++) {
      const r = estimate({ dealers, scan_mode: mode, agents }, []), m = r.minutes_est, sec = r.seconds_est;
      assert.ok(m.low <= m.mid && m.mid <= m.high, `${mode} ${dealers}/${agents}`);
      if (prev) {
        for (const k of ["low", "mid", "high"]) assert.ok(m[k] <= prev[k], `${mode} ${dealers} dealers: ${agents} agents not slower (${k})`);
        if (dealers > agents - 1) assert.ok(sec.mid < prevSec.mid, `${mode} ${dealers} dealers: ${agents} agents faster than ${agents - 1}`);
      }
      prev = m; prevSec = sec;
    }
  }
  const e8 = (a) => estimate({ dealers: 8, scan_mode: "thorough", agents: a }, []).seconds_est.mid;
  assert.ok(e8(6) < e8(4), "the reported case: 8 dealers, 6 agents faster than 4");
});

t("out the door = price + tax + doc and dealer fees + first-year registration/title (purchases); breakdown kept", () => {
  const A = { ...D, tax_rate: 0.0625 };
  const c = purchaseCost({ mode: "new", sale_price: 40000, doc_fee: 150, other_dealer_fees: 50 }, A);
  assert.equal(c.out_the_door, Math.round(40000 + 40000 * 0.0625 + 200 + D.registration_first_year));
  assert.equal(c.breakdown.registration > 0, true); assert.equal(c.breakdown.fees, 200);
  const o = rankRows([{ status: "OFFER", mode: "new", make: "Toyota", model: "Camry", trim: "LE", year: 2026, sale_price: 30000, dealer_id: "d-1", dealer_name: "x", source_url: "https://x.example/", checked_at: "2026-12-20" }], A)[0];
  assert.equal(o.true_cost.out_the_door, Math.round(30000 * 1.0625 + D.doc_fee_default + D.registration_first_year));
});

t("R3-4: an offer's own overage rate is used ($0.20/mi -> $1,200 at 12k on 10k/yr x 36 mo); unstated -> $0.25 with a catch", () => {
  const demo = JSON.parse(fs.readFileSync(path.join(ENGINE_DIR, "..", "demo-data", "offers-lease-civic-accord-sf.json"), "utf8")).find((o) => o.id === "o-0137");
  assert.equal(demo.price.excess_mile_fee, 0.2);
  assert.equal(tc(demo, { tax_rate: 0.0975, miles_per_year: 12000 }).breakdown.mileage_penalty, 1200);
  assert.equal(excessRateIn("Excess mileage $0.20 per mile."), 0.2); assert.equal(excessRateIn("15 cents per mile over"), 0.15); assert.equal(excessRateIn("no rate"), null);
  const c = leaseCost({ mode: "lease", monthly: 300, due_at_signing: 2000, term_months: 36, miles_per_year: 10000 }, { ...D, tax_rate: 0.08, miles_per_year: 12000 });
  assert.equal(c.breakdown.mileage_penalty, 1500); assert.ok(c.catches.includes("Overage rate not stated; assumed $0.25/mi"));
  // catches keep their dollar signs (a regression once dropped them)
  assert.ok(c.catches.includes("$650 acquisition fee is not in the advertised numbers")); assert.ok(c.catches.some((x) => /about \$1,500 in overage/.test(x)));
});

t("R3-4: a typed quote never gets default fees; catches say to ask the dealer", () => {
  const o = ofr({ mode: "lease", make: "Honda", model: "Civic", trim: "LX", year: 2026, monthly: 229, due_at_signing: 1999, term_months: 36, miles_per_year: 12000 }, { tax_rate: 0.0975, miles_per_year: 12000 });
  assert.equal(o.true_cost.breakdown.fees, 0);
  assert.ok(o.catches.includes("Acquisition fee not stated; ask the dealer (often several hundred dollars)")); assert.ok(o.catches.includes("Doc fee not stated; ask the dealer"));
});

t("R3-3: month one is not double-counted: due at signing includes the first payment, so payments cover term - 1 months", () => {
  const c = leaseCost({ mode: "lease", monthly: 279, due_at_signing: 999, term_months: 36, miles_per_year: 10000, das_includes_first_payment: "Y" }, { ...D, tax_rate: 0.0975 });
  assert.equal(c.breakdown.payments, 279 * 35);
  const n = leaseCost({ mode: "lease", monthly: 279, due_at_signing: 999, term_months: 36, miles_per_year: 10000, das_includes_first_payment: "N" }, { ...D, tax_rate: 0.0975 });
  assert.equal(n.breakdown.payments, 279 * 36);
});

t("R3-3: your own loan rate prices purchases too; the cheaper way is the true cost, the other is shown as the alternative", () => {
  const base = { status: "OFFER", dealer_id: "d-1", dealer_name: "x", source_url: "https://x.example/", checked_at: "2026-12-20", make: "Toyota", model: "Camry", trim: "LE", year: 2022 };
  const [u] = rankRows([{ ...base, mode: "used", sale_price: 20000, apr: 9.9, finance_term_months: 60 }], { tax_rate: 0.08, own_apr: 6.5, today: "2026-12-22" });
  assert.equal(u.price.apr, 6.5); assert.equal(u.true_cost.alternative.label, "dealer financing"); assert.equal(u.true_cost.alternative.apr, 9.9);
  assert.ok(u.true_cost.monthly_all_in < u.true_cost.alternative.monthly_all_in);
  const [n] = rankRows([{ ...base, mode: "new", year: 2026, sale_price: 30000, apr: 2.9, finance_term_months: 60, finance_down: 3000 }], { tax_rate: 0.08, own_apr: 6.5, today: "2026-12-22" });
  assert.equal(n.price.apr, 2.9); assert.equal(n.true_cost.alternative.label, "your own loan");
  const [c] = rankRows([{ ...base, mode: "new", year: 2026, sale_price: 30000 }], { tax_rate: 0.08, own_apr: 6.5, today: "2026-12-22" });
  assert.equal(c.price.apr, 6.5); assert.ok(c.true_cost.notes.some((x) => /your own loan at 6.5% APR for 60 months/.test(x)));
});

t("R3-1/R3-3: no built-in directory in this release: area lookups find nothing and say so; coverage notes; agents capped at the dealer count", () => {
  const geo = loadGeo();
  assert.equal(hasDirectory(), false, "this release ships no dealer directory");
  const r = findDealers({ area: validateArea(parseAreaText("Brooklyn", geo), geo).area, makes: ["Honda", "Toyota"], max: 500 });
  assert.deepEqual(r.dealers, []); assert.equal(r.no_directory, true); assert.equal(r.message, NO_DIRECTORY_MSG);
  assert.ok(r.center, "the area itself still resolves from the Census geography");
  assert.equal(NO_DIRECTORY_MSG, "No built-in dealer directory in this version: add the dealer websites you want searched");
  const cov = coverageNote({ dealers: 1, noSite: 4, makes: ["Honda", "Toyota"] });
  assert.equal(cov.thin, true); assert.match(cov.message, /^Our directory has only 1 dealer website for Honda\/Toyota here \(4 more dealers nearby have no website on file\)\. Add dealer websites you know, or widen the area\.$/);
  assert.equal(coverageNote({ dealers: 12, noSite: 3 }).thin, false);
  assert.equal(estimate({ dealers: 2, scan_mode: "fast", agents: 2 }, []).agents, 2);
});

t("QA O6: an ad silent on the first payment counts it separately, says so with the amount, and flags first_payment_included null", () => {
  const A = { ...D, tax_rate: 0.08625, today: "2026-12-22" };
  const base = { status: "OFFER", dealer_id: "d-1", dealer_name: "x", source_url: "https://x.example/", checked_at: "2026-12-20", mode: "lease", make: "Honda", model: "Civic", trim: "LX", year: 2026, monthly: 209, due_at_signing: 1499, term_months: 36, miles_per_year: 10000 };
  const [silent] = rankRows([base], A), [yes] = rankRows([{ ...base, das_includes_first_payment: "Y" }], A), [no] = rankRows([{ ...base, das_includes_first_payment: "N" }], A);
  assert.equal(silent.flags.first_payment_included, null); assert.equal(yes.flags.first_payment_included, true); assert.equal(no.flags.first_payment_included, false);
  assert.ok(silent.catches.includes("Ad doesn't say if the first payment is in the $1,499 due at signing; counted separately (≈$227 more than if it is)"));
  assert.ok(!yes.catches.some((c) => /first payment/.test(c)));
  assert.equal(silent.true_cost.breakdown.payments, 209 * 36); assert.equal(yes.true_cost.breakdown.payments, 209 * 35);
  assert.equal(firstPaymentIn("Amount due at signing includes the first month's payment."), "Y");
  assert.equal(firstPaymentIn("Plus first month's payment."), "N"); assert.equal(firstPaymentIn("Plus tax."), "unknown");
  // Chicago-style caveat: a lease tax the table can't model is a catch on each lease offer
  const c = leaseCost({ ...base, das_includes_first_payment: "Y" }, { ...A, tax_note: "Local lease taxes may apply here and aren't in this estimate; ask the dealer." });
  assert.ok(c.catches.includes("Local lease taxes may apply here and aren't in this estimate; ask the dealer."));
});

t("trueCost carries the own-loan alternative (browser re-pricing); /api/runs summaries give each finished run's title", () => {
  const c = tc({ mode: "used", make: "Tesla", model: "Model 3", sale_price: 25000, apr: 8.99, finance_term_months: 60 }, { tax_rate: 0.1105, own_apr: 6.5 });
  assert.equal(c.alternative.label, "dealer financing"); assert.equal(c.alternative.apr, 8.99); assert.ok(c.monthly_all_in < c.alternative.monthly_all_in);
  const id = "20000101000003-sum";
  fs.mkdirSync(runDir(id), { recursive: true });
  fs.writeFileSync(path.join(runDir(id), "results.json"), JSON.stringify({ search: { title: "Honda Civic lease offers near Fresno, CA (25 mi)", run: { started: "2000-01-01T00:00:00.000Z" } }, dealers: [], offers: [] }));
  try { assert.deepEqual(listRunSummaries().find((x) => x.id === id), { id, title: "Honda Civic lease offers near Fresno, CA (25 mi)", started: "2000-01-01T00:00:00.000Z" }); }
  finally { fs.rmSync(runDir(id), { recursive: true, force: true }); }
});

t("money in catches always carries its $ (guard: a catch never starts with a bare ${fmt(...)} amount)", () => {
  const src = fs.readFileSync(path.join(ENGINE_DIR, "rank", "rank.mjs"), "utf8");
  const bare = [...src.matchAll(/catches\.push\(`\$\{fmt\(/g)].length + [...src.matchAll(/(?:about|the|Needs|over your|cheapest:|≈) \$\{fmt\(/g)].length;
  assert.equal(bare, 0, "a money amount in a catch lost its $");
  const P = { mode: "new", sale_price: 30000, addons_required: "Y", addons_amount: 1500 };
  assert.ok(purchaseCost(P, { ...D, tax_rate: 0.08 }).catches.includes("$1,500 of required dealer add-ons"));
});

t("registration re-prices by the shopper's state: value-based states get a catch on purchases; Texas is the flat estimate", () => {
  for (const st of ["CA", "CO", "WA", "IA"]) assert.ok(purchaseCost({ mode: "new", sale_price: 35000 }, { ...D, tax_rate: 0.08, registration_state: st }).catches.includes("Registration here depends on the car's value; this is a rough estimate."), st);
  assert.ok(!purchaseCost({ mode: "new", sale_price: 35000 }, { ...D, tax_rate: 0.0625, registration_state: "TX", registration_first_year: 115, registration_renewal: 82 }).catches.some((c) => /depends on the car's value/.test(c)));
});

t("first look: honest browser identity (no HeadlessChrome rewrite); docs link the removal form absolutely; docs don't overclaim real runs", () => {
  const pw = fs.readFileSync(path.join(ENGINE_DIR, "browser", "playwright.mjs"), "utf8");
  assert.ok(!/replace\(\/HeadlessChrome\//.test(pw), "the user agent is Chrome's own, never rewritten");
  assert.match(pw, /const userAgent = `\$\{baseUA\} \$\{UA_SUFFIX\}`;/);
  const docs = path.join(ENGINE_DIR, "..", "docs");
  const dealers = fs.readFileSync(path.join(docs, "DEALERS.md"), "utf8");
  assert.match(dealers, /https:\/\/github\.com\/REPO_OWNER\/car-tographer\/issues\/new\?template=dealer-removal\.yml/);
  assert.ok(!/REMOVAL_EMAIL/.test(dealers));
  for (const f of fs.readdirSync(docs).filter((x) => x.endsWith(".md"))) assert.ok(!/\]\(\.\.\/\.\.\/issues/.test(fs.readFileSync(path.join(docs, f), "utf8")), f);
  const arch = fs.readFileSync(path.join(docs, "ARCHITECTURE.md"), "utf8");
  assert.match(arch, /tested on real dealer sites in small runs only \(up to 3 dealers per search/);
  assert.match(arch, /The engine did not run that search/);
});

t("conflicting end dates: the earliest date in the fine print wins, with a note", () => {
  const r = earliestExpiry({ expires: "2027-01-04", fine_print: "Lease a 2027 Sportage S. Offer ends 12/7/2026. See dealer.", notes: "" });
  assert.equal(r.expires, "2026-12-07"); assert.match(r.notes, /earlier date is used/);
  assert.equal(earliestExpiry({ expires: "2026-12-01", fine_print: "Offer ends 12/7/2026." }).expires, "2026-12-01");
  assert.equal(earliestExpiry({ fine_print: "Expires 01/04/27." }).expires, "2027-01-04");
  assert.equal(earliestExpiry({ expires: "2027-01-04", fine_print: "No dates here." }).expires, "2027-01-04");
});

t("FINAL-ENG I7: an offer's source_url must be on the dealer's own site; anything else becomes the dealer's homepage", () => {
  const site = "https://www.example-honda.com/new-specials";
  assert.equal(pinSourceUrl({ source_url: "https://specials.example-honda.com/lease?x=1" }, site).source_url, "https://specials.example-honda.com/lease?x=1");
  const bad = pinSourceUrl({ source_url: "https://evil.example.net/phish", notes: "" }, site);
  assert.equal(bad.source_url, "https://www.example-honda.com/"); assert.match(bad.notes, /pointed off the dealer's site/);
  assert.equal(pinSourceUrl({ source_url: "javascript:alert(1)" }, site).source_url, "https://www.example-honda.com/");
  assert.equal(registrableDomain("specials.dealer.co.uk"), "dealer.co.uk");
  // end to end through the same writer the agent's add_rows uses
  const id = "20000101000004-pin", dir = runDir(id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "dealers_A.json"), JSON.stringify([{ id: "d-001", name: "X", website: site }]));
  try {
    const r = writeRows(dir, "A", [{ dealer_id: "d-001", dealer_name: "X", status: "OFFER", mode: "lease", make: "Honda", model: "Civic", trim: "LX", year: 2026, monthly: 229, due_at_signing: 2999, term_months: 36, source_url: "https://evil.example.net/x", checked_at: "2026-12-22" }]);
    assert.ok(r.ok, r.message);
    assert.equal(readJsonl(path.join(dir, "rows_A.jsonl"))[0].source_url, "https://www.example-honda.com/");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

console.log(`\n${n} tests passed`);
