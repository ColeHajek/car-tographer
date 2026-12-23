// Run-folder storage: the only code that writes dealers and offer rows. Used by the MCP tool server
// (tools/mcp-server.mjs, what Claude calls during a run), the CLI (tools/add_rows.mjs) and the dry run.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateRows } from "./schema.mjs";

export const ENGINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Where run folders live. A dry-run server uses runs/dry/ (setRunsDir) so it never touches a real engine's runs; the
// folder is passed to child processes (the MCP tool server) through CAR_TOGRAPHER_RUNS_DIR. Live binding: read at use.
export let RUNS = process.env.CAR_TOGRAPHER_RUNS_DIR ? path.resolve(process.env.CAR_TOGRAPHER_RUNS_DIR) : path.join(ENGINE, "runs");
export function setRunsDir(dir) { RUNS = path.resolve(dir); process.env.CAR_TOGRAPHER_RUNS_DIR = RUNS; return RUNS; }

export function runDir(runId) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(runId)) throw new Error("bad run id");
  return path.join(RUNS, runId);
}

export function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

function append(file, rows) {
  const stamp = new Date().toISOString();
  fs.appendFileSync(file, rows.map((r) => JSON.stringify({ ...r, written_at: stamp })).join("\n") + "\n", "utf8");
}

function counts(rows, key) {
  const c = {};
  for (const r of rows) c[r[key]] = (c[r[key]] ?? 0) + 1;
  return c;
}

/** Validate and append offer rows for one batch. Returns { ok, message }. Nothing is written on any error. */
// VIN position 10 -> model year (2010-2039 cycle; the 1980-2009 cycle is not a current car)
const VIN_YEAR = Object.fromEntries([..."ABCDEFGHJKLMNPRSTVWXY"].map((c, i) => [c, 2010 + i]).concat([..."123456789"].map((c, i) => [c, 2031 + i])));
/** A row whose 17-character VIN encodes a different model year: the VIN wins, and a note says so. Pure; exported. */
export function vinYearWins(row) {
  if (!row || typeof row !== "object") return row;
  const vin = /\b([A-HJ-NPR-Z0-9]{17})\b/i.exec(String(row.vin_or_stock ?? ""))?.[1]?.toUpperCase();
  if (!vin || !/\d/.test(vin) || !/[A-Z]/.test(vin)) return row;
  const y = VIN_YEAR[vin[9]];
  if (!y || row.year === undefined || Number(row.year) === y) return row;
  return { ...row, year: y, notes: `${row.notes ? row.notes + " " : ""}Year ${y} from the VIN (the page said ${row.year}).`.slice(0, 400) };
}

// The registrable domain of a host ("specials.example-honda.com" -> "example-honda.com"; "x.co.uk" keeps 3 labels).
/**
 * The earliest end date wins: an ad whose header and fine print disagree ("Expires 1/4/27" vs "Offer ends 12/7/2026")
 * is treated as ending on the earlier date, with a note. Dates are read from "ends / expires / through / valid until"
 * phrases in the fine print. Pure; exported for tests.
 */
const END_DATE = /\b(?:offers?\s+)?(?:ends?|expires?|expiring|through|thru|valid\s+(?:through|until|thru)|good\s+through)\s*:?\s*(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})\b/gi;
export function earliestExpiry(row) {
  if (!row || typeof row !== "object") return row;
  const found = [];
  for (const m of String(row.fine_print ?? "").matchAll(END_DATE)) {
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    const mo = Number(m[1]), d = Number(m[2]);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) found.push(`${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`);
  }
  if (!found.length) return row;
  const earliest = found.sort()[0];
  if (row.expires && /^\d{4}-\d{2}-\d{2}$/.test(row.expires) && earliest >= row.expires) return row;
  const note = row.expires ? `Ends ${earliest} per the fine print (the ad also said ${row.expires}); the earlier date is used.` : null;
  return { ...row, expires: earliest, ...(note ? { notes: `${row.notes ? row.notes + " " : ""}${note}`.slice(0, 400) } : {}) };
}
const TWO_LEVEL = /\.(co|com|net|org|gov|ac|edu)\.[a-z]{2}$/;
export function registrableDomain(host) {
  const h = String(host ?? "").toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  const parts = h.split(".");
  return parts.slice(TWO_LEVEL.test(h) ? -3 : -2).join(".");
}
/**
 * A row's "Open dealer page" link (source_url) must point at the dealer's own site (same registrable domain as its
 * website): a page could otherwise talk the agent into linking anywhere. A link elsewhere is replaced with the
 * dealer's homepage, with a note. Pure; exported for tests.
 */
export function pinSourceUrl(row, website) {
  if (!row || typeof row !== "object" || !row.source_url || !website) return row;
  let ok = false, home = null;
  try { const w = new URL(website); home = w.origin + "/"; const u = new URL(row.source_url); ok = /^https?:$/.test(u.protocol) && registrableDomain(u.hostname) === registrableDomain(w.hostname); } catch { ok = false; }
  if (ok || !home) return row;
  return { ...row, source_url: home, notes: `${row.notes ? row.notes + " " : ""}The offer link pointed off the dealer's site; replaced with the dealer's homepage.`.slice(0, 400) };
}

export function writeRows(dir, batch, data) {
  if (!/^[A-Z]$/.test(batch)) return { ok: false, message: "NOTHING WRITTEN.\nbatch must be one capital letter" };
  const dealersFile = path.join(dir, `dealers_${batch}.json`);
  const batchDealers = fs.existsSync(dealersFile) ? JSON.parse(fs.readFileSync(dealersFile, "utf8")) : null;
  const ids = batchDealers ? new Set(batchDealers.map((d) => d.id)) : null;
  const sites = new Map((batchDealers ?? []).map((d) => [d.id, d.website]));
  const { rows, errors } = validateRows(Array.isArray(data) ? data.map(vinYearWins).map(earliestExpiry).map((r) => pinSourceUrl(r, sites.get(r?.dealer_id))) : data, { dealerIds: ids });
  if (errors.length) return { ok: false, message: "NOTHING WRITTEN.\n" + errors.join("\n") };
  append(path.join(dir, `rows_${batch}.jsonl`), rows);
  return { ok: true, message: `ok: ${rows.length} rows -> rows_${batch}.jsonl ${JSON.stringify(counts(rows, "status"))}` };
}

const DEALER_KEYS = new Set(["name", "city", "state", "zip", "lat", "lng", "distance_miles", "website", "specials_url",
  "phone", "platform", "notes"]);

/** Dedupe key for a dealer website: host + path (dealer groups host several stores on one domain). */
export function hostOf(u) {
  try { const x = new URL(u); return (x.hostname.replace(/^www\./, "") + x.pathname.replace(/\/+$/, "")).toLowerCase(); } catch { return ""; }
}

/** Validate and append dealers (discovery). Ids are assigned here; duplicate websites are rejected. */
export function writeDealers(dir, data) {
  const file = path.join(dir, "dealers.jsonl");
  const list = Array.isArray(data) ? data : [data];
  const existing = readJsonl(file);
  const seen = new Set(existing.map((d) => hostOf(d.website)));
  let next = existing.length + 1;
  const errs = [], rows = [];
  list.forEach((d, i) => {
    const tag = `dealer ${i} (${d?.name ?? "?"}):`;
    if (!d || typeof d !== "object" || Array.isArray(d)) { errs.push(`${tag} must be an object`); return; }
    const bad = Object.keys(d).filter((k) => !DEALER_KEYS.has(k));
    if (bad.length) errs.push(`${tag} unknown keys ${JSON.stringify(bad)}`);
    if (!d.name || String(d.name).length > 120) errs.push(`${tag} name required (<=120 chars)`);
    if (!d.website) errs.push(`${tag} website required`);
    for (const k of ["website", "specials_url"]) if (d[k] && !/^https?:\/\/\S+$/i.test(d[k])) errs.push(`${tag} ${k} must be an http(s) URL`);
    for (const k of ["lat", "lng", "distance_miles"]) if (d[k] !== undefined && !Number.isFinite(Number(d[k]))) errs.push(`${tag} ${k} must be a number`);
    for (const k of ["city", "state", "zip", "phone", "platform", "notes"]) if (d[k] !== undefined && String(d[k]).length > 200) errs.push(`${tag} ${k} too long`);
    const h = hostOf(d.website);
    if (h && seen.has(h)) { errs.push(`${tag} duplicate website ${h} (already recorded); drop it`); return; }
    if (h) seen.add(h);
    rows.push({ id: `d-${String(next++).padStart(3, "0")}`, ...d });
  });
  if (errs.length) return { ok: false, message: "NOTHING WRITTEN.\n" + errs.join("\n") };
  append(file, rows);
  return { ok: true, message: `ok: ${rows.length} dealers -> dealers.jsonl (total ${existing.length + rows.length}); ids ${rows.map((r) => r.id).join(", ")}` };
}

/** Split dealers into n batches, balanced by an expected-cost estimate (3 + expected offers per dealer). */
export function makeBatches(dealers, n) {
  // dealers on the same host (two pasted URLs, a dealer group's shared site) stay in ONE batch, so only one worker
  // ever loads pages from that host and its rate limit holds across workers
  const host = (d) => { try { return new URL(d.website).hostname.toLowerCase().replace(/^www\./, ""); } catch { return `#${d.id}`; } };
  const groups = new Map();
  for (const d of dealers) (groups.get(host(d)) ?? groups.set(host(d), []).get(host(d))).push(d);
  const units = [...groups.values()];
  n = Math.max(1, Math.min(n, 8, units.length || 1));
  const loads = Array(n).fill(0), out = Array.from({ length: n }, () => []);
  const cost = (d) => 3 + (d.expected_offers ?? 0);
  const unitCost = (u) => u.reduce((a, d) => a + cost(d), 0);
  for (const u of units.sort((a, b) => unitCost(b) - unitCost(a) || (a[0].distance_miles ?? 0) - (b[0].distance_miles ?? 0))) {
    const b = loads.indexOf(Math.min(...loads));
    out[b].push(...u); loads[b] += unitCost(u);
  }
  return out.map((ds, i) => ({ letter: String.fromCharCode(65 + i), dealers: ds }));
}
