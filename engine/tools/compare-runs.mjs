#!/usr/bin/env node
// Compare two runs dealer by dealer (e.g. the agent scan vs the efficient scan of the same dealers).
//   node engine/tools/compare-runs.mjs <reference run id | truth.json> <candidate run id>
// Dealers are matched by website host. Lease offers match on the vehicle (the words of model + trim, in any order and
// split either way: "Sportage Hybrid" + "S" = "Sportage" + "Hybrid S") + monthly + due at signing + term; purchase
// offers on the vehicle + price. Matching is one-to-one (a multiset): two distinct offers with the same
// numbers (two trims at $289/36/$3,999) need two candidate rows. Offers left over are then paired on the same key
// on the model's first word only (no trim), because runs name trims differently ("LX" vs "LX Sedan"); those are
// counted and shown separately ("loose"). Recall = reference offers found by the candidate / reference offers.
// truth.json (hand-read ground truth, kept outside the repo when it names real dealers):
//   { "dealers": [ { "website": "https://...", "rows": [ { "mode": "lease", "model": "...", "trim": "...", "monthly": 0, "due_at_signing": 0, "term_months": 36 } ] } ] }
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RUNS, readJsonl } from "../lib/store.mjs";

const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return String(u); } };
const words = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
/** The vehicle, normalized: the distinct words of model + trim, sorted ("Sportage Hybrid"/"S" -> "hybrid s sportage"). */
export const normVehicle = (r) => [...new Set([...words(r.model), ...words(r.trim)])].sort().join(" ");
const num = (x) => Math.round(Number(x ?? 0));
/** The match key of an offer row; withTrim = false gives the loose key. */
export function offerKey(r, withTrim = true) {
  const v = withTrim ? normVehicle(r) : (words(r.model)[0] ?? "");
  return (r.mode === "lease" ? [v, num(r.monthly), num(r.customer_cash_due ?? r.due_at_signing), num(r.term_months)]
    : [v, num(r.sale_price), num(r.monthly)]).join("|").toLowerCase();
}

/** One-to-one matching of reference rows to candidate rows: exact (with trim) first, then loose (without trim). */
export function matchOffers(refRows, candRows) {
  const uniq = (rows) => { const seen = new Set(); return rows.filter((r) => { const k = offerKey(r); return !seen.has(k) && seen.add(k); }); };
  const ref = uniq(refRows), cand = uniq(candRows).map((r) => ({ r, used: false }));
  const take = (k, loose) => { const c = cand.find((x) => !x.used && offerKey(x.r, !loose) === k); if (c) c.used = true; return !!c; };
  const exact = [], left = [];
  for (const r of ref) (take(offerKey(r), false) ? exact : left).push(r);
  const loose = [], missing = [];
  for (const r of left) (take(offerKey(r, false), true) ? loose : missing).push(r);
  return { ref: ref.length, cand: cand.length, exact: exact.length, loose: loose.length, matched: exact.length + loose.length,
    missing: missing.map((r) => offerKey(r)), extra: cand.filter((x) => !x.used).map((x) => offerKey(x.r)) };
}

/** A run folder, or a truth JSON file, as Map(host -> { rows }) plus the run's results. */
export function loadRun(idOrFile) {
  if (/\.json$/i.test(idOrFile) && fs.existsSync(idOrFile)) {
    const j = JSON.parse(fs.readFileSync(idOrFile, "utf8"));
    return { byHost: new Map(j.dealers.map((d) => [host(d.website), { rows: d.rows.map((r) => ({ mode: "lease", ...r })) }])), res: null };
  }
  const dir = path.join(RUNS, idOrFile);
  const dealers = readJsonl(path.join(dir, "dealers.jsonl"));
  const rows = fs.readdirSync(dir).filter((f) => /^rows_[A-Z]\.jsonl$/.test(f)).flatMap((f) => readJsonl(path.join(dir, f)));
  const res = fs.existsSync(path.join(dir, "results.json")) ? JSON.parse(fs.readFileSync(path.join(dir, "results.json"), "utf8")) : null;
  const byHost = new Map();
  for (const d of dealers) byHost.set(host(d.website), { rows: rows.filter((r) => r.dealer_id === d.id && r.status === "OFFER") });
  return { byHost, res };
}

function main([refId, candId]) {
  if (!refId || !candId) { console.log("usage: node engine/tools/compare-runs.mjs <reference run | truth.json> <candidate run>"); process.exit(2); }
  const A = loadRun(refId), B = loadRun(candId);
  let refTotal = 0, hit = 0, loose = 0, extra = 0;
  console.log(`${"dealer".padEnd(28)} ${"ref".padStart(4)} ${"cand".padStart(5)} ${"matched".padStart(8)} ${"loose".padStart(6)} recall  missing (vehicle|monthly|due|term)`);
  for (const [h, a] of A.byHost) {
    const m = matchOffers(a.rows, B.byHost.get(h)?.rows ?? []);
    refTotal += m.ref; hit += m.matched; loose += m.loose; extra += m.extra.length;
    console.log(`${h.slice(0, 28).padEnd(28)} ${String(m.ref).padStart(4)} ${String(m.cand).padStart(5)} ${String(m.matched).padStart(8)} ${String(m.loose).padStart(6)} ${(m.ref ? Math.round((100 * m.matched) / m.ref) + "%" : "-").padStart(6)}  ${m.missing.slice(0, 6).join(", ")}${m.missing.length > 6 ? ", ..." : ""}`);
    if (m.extra.length) console.log(`${"".padEnd(28)} not in the reference: ${m.extra.slice(0, 6).join(", ")}${m.extra.length > 6 ? ", ..." : ""}`);
  }
  console.log(`\nTOTAL recall ${refTotal ? Math.round((100 * hit) / refTotal) : 0}% (${hit}/${refTotal} distinct reference offers; ${loose} matched only without the trim); ${extra} candidate offer(s) not in the reference`);
  const tok = (r) => r?.res?.search?.run?.tokens;
  const ta = tok(A), tb = tok(B);
  if (ta && tb) console.log(`tokens: reference ${ta.in} in / ${ta.out} out; candidate ${tb.in} in / ${tb.out} out (${Math.round((100 * tb.in) / Math.max(1, ta.in))}% of reference input)`);
  else if (tb) console.log(`tokens: candidate ${tb.in} in / ${tb.out} out`);
  else console.log("tokens: not recorded in one of these runs (runs made before this version don't store them in results.json)");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
