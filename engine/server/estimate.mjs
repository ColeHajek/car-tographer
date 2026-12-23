// POST /api/estimate: projected tokens, minutes and share of the 5-hour plan window for a search, before it starts.
// Per-dealer priors come from measured runs; the plan share comes ONLY from this user's own past runs (calibration),
// never from a guess about their plan.
import fs from "node:fs";
import path from "node:path";
import { RUNS } from "../lib/store.mjs";

// Measured per dealer that was read (thorough: agent sessions; fast: code + one small-model call; docs/ARCHITECTURE.md)
export const PRIORS = {
  thorough: { in: 425000, out: 9000, seconds: 40, pages: 8 },
  fast: { in: 32000, out: 15000, seconds: 15, pages: 4 },
};
const DELAY_S = 5;                      // politeness delay between pages on one site
const FAST_FALLBACK_SHARE = 0.2;        // high case: this share of fast-mode dealers falls back to an agent session
const BLOCKED = { low: 0.5, mid: 0.3, high: 0 };   // share of dealers assumed blocked (they cost about nothing)
const calFile = () => path.join(RUNS, "calibration.jsonl");   // runs/ is git-ignored: local only

/** Record one finished real run (called by the pipeline). Kept only when the plan's 5-hour utilization moved. */
export function recordCalibration({ scan_mode, dealers, tokens_in, tokens_out, five_hour_first, five_hour_last, resets_at = null }, file = calFile()) {
  const row = { at: new Date().toISOString(), scan_mode, dealers, tokens_in, tokens_out, five_hour_first, five_hour_last, resets_at };
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.appendFileSync(file, JSON.stringify(row) + "\n"); } catch { /* best effort */ }
  return row;
}
export function readCalibration(file = calFile()) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };

/**
 * dealers: the number of dealer sites the run would read (null = unknown: the maker's locator would find them).
 * Returns the response body of /api/estimate.
 */
export function estimate({ dealers, scan_mode = "thorough", agents = 4, locator = false, max_dealers = 40 }, history = readCalibration()) {
  const mode = scan_mode === "fast" ? "fast" : "thorough";
  const pr = PRIORS[mode];
  const n = dealers ?? Math.min(max_dealers, 10);
  const per = (key, share) => {
    const read = n * (1 - BLOCKED[share]);
    let v = read * pr[key];
    if (mode === "fast" && share === "high") v += read * FAST_FALLBACK_SHARE * PRIORS.thorough[key];
    return Math.round(v + (locator ? (key === "in" ? 150000 : 4000) : 0));
  };
  const tin = { low: per("in", "low"), mid: per("in", "mid"), high: per("in", "high") };
  const tout = { low: per("out", "low"), mid: per("out", "mid"), high: per("out", "high") };
  const a = Math.max(1, Math.min(8, agents, n || 1));
  // Wall time: the dealers actually read (blocked ones end almost at once) shared across the agents, as average load
  // (agents pick up uneven batches), plus a fixed start-up overhead; the high case uses whole batches (the slowest agent).
  const perDealer = pr.seconds + pr.pages * DELAY_S, OVERHEAD = 30 + (locator ? 120 : 0);
  const secondsFor = (share, f, whole) => { const read = n * (1 - BLOCKED[share]); const load = whole ? Math.ceil(n / a) : read / a;
    return Math.round(load * perDealer * f + OVERHEAD); };
  const seconds = (f) => (f < 1 ? secondsFor("low", f, false) : f === 1 ? secondsFor("mid", 1, false) : secondsFor("high", f, true));
  const minutes = (f) => Math.max(1, Math.round(seconds(f) / 6) / 10);
  // plan share: median of (utilization change per input+output token) over this user's own runs
  const usable = history.filter((h) => h.five_hour_last > h.five_hour_first && h.tokens_in + h.tokens_out > 0);
  const rate = median(usable.map((h) => (h.five_hour_last - h.five_hour_first) / (h.tokens_in + h.tokens_out)));
  const pct = (k) => Math.round(rate * (tin[k] + tout[k]) * 1000) / 10;
  const last = [...history].reverse().find((h) => h.five_hour_last != null);
  const fresh = last && (last.resets_at ? Date.now() / 1000 < last.resets_at : Date.now() - Date.parse(last.at) < 5 * 3600e3);
  const used = fresh ? Math.round(last.five_hour_last * 1000) / 10 : null;
  const planPct = rate ? { low: pct("low"), mid: pct("mid"), high: pct("high") } : null;
  return {
    dealers: dealers ?? null, scan_mode: mode, agents: a,
    tokens_in_est: tin, tokens_out_est: tout,
    tokens: { low: tin.low + tout.low, high: tin.high + tout.high },
    minutes_est: { low: minutes(0.6), mid: minutes(1), high: minutes(1.5) },
    seconds_est: { low: seconds(0.6), mid: seconds(1), high: seconds(1.5) },
    minutes: { low: minutes(0.6), high: minutes(1.5) },
    plan_pct_est: planPct,
    plan: planPct ? { window_hours: 5, used_pct: used, projected_low_pct: planPct.low, projected_high_pct: planPct.high } : null,
    basis: rate ? `your own history (${usable.length} past search${usable.length === 1 ? "" : "es"})` : "no history yet",
    assumptions: {
      per_dealer: { tokens_in: pr.in, tokens_out: pr.out, seconds: pr.seconds, pages: pr.pages, delay_seconds: DELAY_S },
      blocked_share: BLOCKED, ...(mode === "fast" ? { fast_fallback_share_high: FAST_FALLBACK_SHARE } : {}),
      ...(dealers == null ? { dealers_assumed: n, note: "dealer count unknown: the maker's locator would find them" } : {}),
    },
  };
}

/** Honest directory coverage for an estimate: thin when fewer than 5 dealer websites match. Pure; exported for tests. */
export function coverageNote({ dealers, noSite = 0, makes = [] }) {
  const n = dealers ?? 0;
  return { with_website: n, without_website: noSite, thin: n < 5,
    ...(n < 5 ? { message: `Our directory has only ${n} dealer website${n === 1 ? "" : "s"} for ${makes.length ? makes.join("/") : "these makes"} here${noSite ? ` (${noSite} more dealer${noSite === 1 ? "" : "s"} nearby have no website on file)` : ""}. Add dealer websites you know, or widen the area.` } : {}) };
}
