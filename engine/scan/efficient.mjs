// Efficient scan (docs/ARCHITECTURE.md): per dealer, CODE opens the dealer's pages through the same
// policy-enforcing browser (robots.txt, delays, page cap, block = stop, denylists, private-network guard: unchanged),
// extracts the offer-like blocks + schema.org JSON-LD + hidden disclaimers (capped at about 8k tokens), and ONE short
// model call (provider.complete, a small model by default) turns that into rows. Rows go through the same validated
// writer as the agent's add_rows. One repair call is allowed with the validator's errors. Pages with no offer block
// for the searched models give NO_OFFERS (no model call, no agent). The dealer is handed back for the agent path
// (the old scan) only when offer blocks naming a searched model were read but no valid rows came out of them.
import fs from "node:fs";
import path from "node:path";
import { ENGINE, writeRows } from "../lib/store.mjs";
import { validateRows, FIELDS } from "../lib/schema.mjs";
import { siteOf } from "../browser/policy.mjs";

export const MAX_CONTENT_CHARS = 30000;   // about 8k tokens
const OFFER_LINK = /special|offer|lease|incentive|promotion|deal|finance|pre-?owned|used/i;
const LINK_RANK = (l) => (/lease/i.test(l.text + l.href) ? 0 : /special|offer|deal/i.test(l.text + l.href) ? 1 : 2);
const MODE_TEXT = { lease: "Lease", new: "New-car purchase and finance", used: "Used-car", any: "Lease, new-car purchase and used-car" };
// what the prompt's `mode` field may hold: one mode, or (mode "any") each offer's own kind
const MODES_TEXT = { lease: "lease", new: "new", used: "used", any: "lease, new or used: each offer's own kind" };

const fill = (s, vars) => s.replace(/\{\{(\w+)\}\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
const now = () => new Date().toISOString().slice(0, 16).replace("T", " ");

/** Assemble the extracted sections into one capped text for the model. Pure; exported for tests. */
export function buildContent(sections, cap = MAX_CONTENT_CHARS) {
  let out = "";
  for (const s of sections) {
    const part = [`=== PAGE ${s.url} (${s.title ?? ""})`,
      s.blocks.length ? "[OFFER BLOCKS]\n" + s.blocks.map((b) => "- " + b.replace(/\n/g, " | ")).join("\n") : "",
      s.jsonld.length ? "[JSON-LD]\n" + s.jsonld.join("\n") : "",
      s.disclaimers.length ? "[DISCLAIMERS]\n" + s.disclaimers.map((d) => "- " + d).join("\n") : ""].filter(Boolean).join("\n");
    if (out.length + part.length > cap) { out += "\n" + part.slice(0, Math.max(0, cap - out.length)) + "\n[...cut at the size cap]"; break; }
    out += (out ? "\n\n" : "") + part;
  }
  return out;
}

function parseRows(text) {
  const a = text.indexOf("{"), b = text.lastIndexOf("}");
  if (a < 0 || b <= a) throw new Error("no JSON object in the answer");
  const j = JSON.parse(text.slice(a, b + 1));
  if (!Array.isArray(j.rows)) throw new Error("no rows array");
  return j.rows.filter((r) => r && typeof r === "object" && !Array.isArray(r));
}

/**
 * Code-side guards for two model mistakes seen on real pages:
 * - customer_cash_due holding a "cash down" part of due at signing (it is only for credits the customer doesn't pay);
 * - credit-approval wording ("well-qualified buyers", "approved credit", "Tier 1") put into eligibility.
 */
export function sanitizeRow(r) {
  const text = `${r.fine_print ?? ""} ${r.notes ?? ""}`;
  if (r.customer_cash_due != null && !/not paid by|paid by (the )?(dealer|manufacturer|honda|maker|hfs|lender)|lease cash|bonus cash|lease credit|contribution|rebate|subvent/i.test(text)) {
    delete r.customer_cash_due;
  }
  // "Residency restrictions may apply" / "must reside in CA": a residency condition, not a loyalty or other program
  if (r.eligibility && /residen(cy|t|ce)|must (live|reside)|state residents?|registered in|geographic/i.test(r.eligibility) && !/loyal|conquest|military|veteran|grad|college|responder|owner|lease(e|s)? (of|with)|current .* (owner|lessee)/i.test(r.eligibility)) {
    r.notes = `${r.notes ? r.notes + " " : ""}Residency condition: ${r.eligibility}`.slice(0, 400);
    r.eligibility = "none";
  }
  if (r.eligibility && /credit|well.?qualified|approved|tier\s*\d|fico|score/i.test(r.eligibility) && !/loyal|conquest|military|veteran|grad|college|responder|resident|owner|lease(e|s)? (of|with)/i.test(r.eligibility)) {
    r.notes = `${r.notes ? r.notes + " " : ""}Credit condition: ${r.eligibility}`.slice(0, 400);
    r.eligibility = "none";
  }
  return r;
}

/** Monthly payment amounts ($169/mo, $189 per month) printed in a text. */
export function monthlyAmounts(text) {
  const out = new Set();
  for (const m of String(text).matchAll(/\$\s?(\d{2,4}(?:[.,]\d{2})?)\s*(?:\/\s?mo\b|\/\s?month|per month|a month|mo\.)/gi)) {
    const v = Math.round(Number(m[1].replace(",", ".")));
    if (v >= 50 && v <= 3000) out.add(v);
  }
  return out;
}

const MONTHLY_RE = /\$\s?\d[\d,]*(\.\d+)?\s*(\/\s?mo(nth)?\b|per month|a month|mo\.)/i;
/**
 * Does an offer block show a LEASE offer? Lease wording with a payment, due at signing or a term; or a monthly
 * payment with no finance wording. Finance-only offers (0% APR, "$16.67 per month per $1,000 financed"),
 * "no payments for 90 days" banners, inventory payment estimates and "not available with lease" fine print don't count.
 */
export function leaseEvidence(text) {
  const t = String(text)
    .replace(/\$\s?\d[\d,.]*\s*(\/\s?mo\w*|per month|a month)?\s*(for each|per|every)\s+\$\s?1,?000\b/gi, " ")
    .replace(/\b(not (available|valid|combinable|compatible)|cannot be combined|excludes?|except)\b[^.;]*?\bleas\w*/gi, " ");
  const pay = MONTHLY_RE.test(t);
  if (/\blease[ds]?\b|\bleasing\b/i.test(t) && (pay || /due at (lease )?signing|\bdas\b|\b\d{2}\s*-?\s*(mo|mos|months)\b/i.test(t))) return true;
  return pay && !/\bapr\b|financ|\bloan\b|\best(\.|imated)?\s*(monthly\s*)?(payment|pmt)|\bno payments?\b/i.test(t);
}

/**
 * Drop repeated offer cards (Dealer eProcess prints each card twice; national offers repeat across pages) before
 * the content cap: same visible text = same card (the copy with more fine print wins); a card whose visible text is
 * inside another kept card is dropped too. Pure; exported for tests.
 */
export function dedupeSections(sections) {
  const main = (b) => b.split(/\n(?:details|image text): /)[0].toLowerCase().replace(/\s+/g, " ").trim();
  const kept = [];                                                   // { s: section index, i: block index, k, len }
  const out = sections.map((s) => ({ ...s, blocks: [...s.blocks] }));
  out.forEach((s, si) => s.blocks.forEach((b, bi) => {
    const k = main(b);
    const same = kept.find((x) => x.k === k || (k.length >= 60 && x.k.includes(k)) || (x.k.length >= 60 && k.includes(x.k)));
    if (!same) return kept.push({ si, bi, k, len: b.length });
    if (k.length > same.k.length || (k === same.k && b.length > same.len)) {   // this copy is fuller: keep it instead
      out[same.si].blocks[same.bi] = null; Object.assign(same, { si, bi, k, len: b.length });
    } else out[si].blocks[bi] = null;
  }));
  return out.map((s) => ({ ...s, blocks: s.blocks.filter((b) => b !== null), disclaimers: [...new Set(s.disclaimers ?? [])] }));
}

const AMT = String.raw`\$\s?(\d{1,2},\d{3}(?:\.\d{2})?|\d{2,4}(?:\.\d{2})?)`;
const DOC_FEE = String.raw`(?:dealer\s+)?(?:doc(?:ument(?:ation|ary)?)?|document processing)\s+(?:fee|charge)`;
const OTHER_FEE = String.raw`(?:dealer\s+)?(?:electronic\s+)?(?:e-?filing|filing|registration processing|electronic (?:vehicle )?registration|prep(?:aration)?|admin(?:istrative)?|processing)\s+(?:fee|charge)`;
const feeRe = (f) => new RegExp(String.raw`${AMT}\s*(?:[a-z]+\s+){0,2}?${f}|${f}\s*(?:of|:|is|=)?\s*(?:[a-z]+\s+){0,3}?${AMT}`, "gi");
/**
 * Page-level dealer fees from fee sentences ("excludes a $999.00 dealer doc fee and a $399.87 electronic filing fee"):
 * { doc_fee, other_dealer_fees } (other = the sum of distinct non-doc fees). Pure; exported for tests.
 */
// Fee sentences that hold for the whole page ("All prices exclude a $999 doc fee"), not one car's disclaimer.
const PAGE_WIDE = /\b(all|every|each)\s+(offers?|prices?|vehicles?|advertised|leases?|payments?|specials?)\b|\b(prices?|payments?|offers?)\s+(do not include|don'?t include|exclude|plus|are plus)\b|\bplus (tax|title|doc)|\bin addition to (the )?(advertised|sale) price/i;
const ONE_CAR = /\bVIN\b|\bstock\s*(#|no\.?|number)|\b[A-HJ-NPR-Z0-9]{17}\b|\bmodel\s*(#|code|no\.?)\s*\d{3,}/i;
/** The fee lines that may fill every row: page-wide wording, or text naming no single car that sits in no offer card. */
export function pageWideFeeLines(lines, blocks = []) {
  // A fee line holds for every offer only if it names no single car and sits in no offer card: a block holding it that
  // shows a payment, a VIN or a stock number is one car's ad (its disclaimer stays with that car). A page "Disclaimer"
  // block with fee text alone is page-wide.
  const PAY = /\$\s?\d[\d,]*(\.\d{2})?\s*(\/\s?mo\b|\/\s?month|per month|a month|mo\.)/i;
  const holders = (l) => blocks.filter((b) => String(b).includes(String(l).slice(0, 80)));
  const inOneCarAd = (l) => holders(l).some((b) => PAY.test(String(b)) || ONE_CAR.test(String(b)));
  return lines.filter((l) => PAGE_WIDE.test(l) ? !ONE_CAR.test(l) || /\b(all|every)\b/i.test(l) : !ONE_CAR.test(l) && !inOneCarAd(l));
}
/**
 * Fees the model put on a row that its own offer card doesn't state and no page-wide line states either (copied from
 * another car's fine print): removed, with a note. Pure; exported for tests.
 */
export function dropBorrowedFees(row, blocks, wideLines) {
  const mo = Math.round(Number(row.monthly ?? row.sale_price ?? NaN));
  const model = String(row.model ?? "").toLowerCase().split(/\s+/)[0];
  if (!model || !Number.isFinite(mo)) return row;
  const amt = new RegExp(String.raw`\$\s?${mo.toLocaleString("en-US").replace(",", ",?")}(?![\d,])(\.\d{2})?`);
  const own = blocks.filter((b) => amt.test(b) && namesModel(b, model)).join("\n");
  if (!own) return row;                                    // can't tell which card it is: keep the model's reading
  const stated = (v) => { const n = Number(v); const s = n.toLocaleString("en-US", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
    const re = new RegExp(String.raw`\$\s?${s.replace(/,/g, ",?").replace(".", "\\.")}(?![\d])`); return re.test(own) || wideLines.some((l) => re.test(l)); };
  for (const k of ["acquisition_fee", "doc_fee", "other_dealer_fees"]) {
    if (row[k] != null && !stated(row[k])) {
      row.notes = `${row.notes ? row.notes + " " : ""}${k.replace(/_/g, " ")} ${row[k]} dropped: not stated for this car.`.slice(0, 400);
      delete row[k];
      if (k === "acquisition_fee") delete row.acquisition_fee_in_das;
    }
  }
  return row;
}
export function pageFees(lines) {
  const amounts = (re) => { const out = []; for (const l of lines) for (const m of String(l).matchAll(re)) { const v = Number((m[1] ?? m[2]).replace(/,/g, "")); if (v >= 20 && v <= 3000) out.push(v); } return out; };
  const doc = amounts(feeRe(DOC_FEE));
  const other = [...new Set(amounts(feeRe(OTHER_FEE)).filter((v) => !doc.includes(v)))];
  const r = {};
  if (doc.length) r.doc_fee = Math.max(...doc);
  if (other.length) r.other_dealer_fees = Math.round(other.reduce((a, b) => a + b, 0) * 100) / 100;
  return r;
}

/**
 * Monthly LEASE payments printed in a text: a card often also carries a finance option ("2.9% APR | 48 mos. |
 * $511 / mo."), whose payment is not a lease. The text is cut where a LEASE / APR / finance label starts; payments in
 * parts led by APR or finance wording are not counted. Pure; exported for tests.
 */
export function leaseMonthlyAmounts(text) {
  const out = new Set();
  const full = String(text);
  let at = 0;
  for (const part of full.split(/(?=\blease\b|\b\d+(?:\.\d+)?\s*%\s*apr\b|\bapr\b|\bfinanc)/i)) {
    const base = at; at += part.length;
    if (/^(\d+(\.\d+)?\s*%\s*)?apr\b|^financ/i.test(part)) continue;
    // "$962/mo for 60 months at 0% APR": a finance payment whose APR wording FOLLOWS it (read in the full text)
    for (const m of part.matchAll(/\$\s?(\d{2,4}(?:[.,]\d{2})?)\s*(?:\/\s?mo\b|\/\s?month|per month|a month|mo\.)/gi)) {
      const from = base + m.index + m[0].length;
      const clause = full.slice(from, from + 70).split(/[|\n]|\blease\b|\$\s?\d/i)[0];   // up to the next card, lease label or amount
      if (/\bapr\b|\bfinanc|\bat \d+(\.\d+)?\s*%|\bper \$1,?000\b/i.test(clause)) continue;
      const v = Math.round(Number(m[1].replace(",", ".")));
      if (v >= 50 && v <= 3000) out.add(v);
    }
  }
  return out;
}

/** Does a text name this model as a whole word? "CX-50" is not "CX-5", "Civic Hybrid" is "Civic". Pure; exported. */
export function namesModel(text, w) {
  const esc = String(w).toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/[\s-]+/g, "[\\s-]?");
  return new RegExp(`(^|[^a-z0-9])${esc}(?![a-z0-9])`, "i").test(String(text));
}

export const MAX_EXTRA_PAGES = 6;
export const MAX_WIDGET_SHOTS = 8;

// VIN 10th character -> model year (the 2010-2039 cycle)
const VIN_YEAR = Object.fromEntries([..."ABCDEFGHJKLMNPRSTVWXY"].map((c, i) => [c, 2010 + i]).concat([..."123456789"].map((c, i) => [c, 2031 + i])));
export const vinYear = (vin) => VIN_YEAR[String(vin ?? "").toUpperCase()[9]] ?? null;
/**
 * Year sanity for one row against the offer blocks: find the block(s) that show this row's monthly payment and name
 * its model. A VIN in that block decides (10th character); otherwise the explicit model year printed right before
 * the model name ("New 2027 Kia K4 LXS"), if the matching blocks agree on one. Returns the corrected year or null.
 * Pure; exported for tests.
 */
export function blockYear(row, blocks) {
  const mo = Math.round(Number(row.monthly ?? NaN));
  const model = String(row.model ?? "").toLowerCase().split(/\s+/)[0];
  if (!model || !Number.isFinite(mo)) return null;
  const amt = new RegExp(String.raw`\$\s?${mo}(?![\d,])(\.\d{2})?`);
  const hits = blocks.filter((b) => amt.test(b) && namesModel(b, model));
  if (!hits.length) return null;
  const vins = new Set(hits.flatMap((b) => [...b.matchAll(/\b(?:VIN[:#\s]*)?([A-HJ-NPR-Z0-9]{17})\b/gi)].map((m) => m[1].toUpperCase())).filter((v) => /\d/.test(v) && /[A-Z]/.test(v)));
  if (vins.size === 1) return vinYear([...vins][0]);
  const esc = model.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const years = new Set(hits.flatMap((b) => [...b.matchAll(new RegExp(String.raw`\b(20[1-3]\d)\s+(?:[A-Za-z-]+\s+){0,2}${esc}\b`, "gi"))].map((m) => Number(m[1]))));
  return years.size === 1 ? [...years][0] : null;
}
// a page's identity: host + path, plus Dealer eProcess's per-model ?md=N (same path, different model)
const pathOf = (u) => { try { const x = new URL(u); const md = x.searchParams.get("md"); return x.hostname.replace(/^www\./, "") + x.pathname.replace(/\/+$/, "") + (md ? `?md=${md}` : ""); } catch { return u; } };
const GENERIC_SLUG = /^(new|all|current|national|manufacturer|monthly|model|vehicle|car|suv|truck|special|best|latest|lease|finance|cash|holiday|year-end|manager|dealer|employee|internet|featured|weekly|clearance|demo|in-stock)s?$/;
/**
 * Which offer pages to read, best first. National/current offers and lease pages carry most offers (incl. loyalty
 * twins); pages naming a searched model next; used/service/parts/finance/lease-return pages are skipped.
 * Per-model offer pages (".../incentives/hyundai-tucson-lease-deals-...?md=146") of a searched model come first;
 * those of OTHER models of the make are read last (they would use up the page cap).
 */
export function linkScore(l, words, mode = "lease", makes = []) {
  const t = `${l.text} ${l.href}`.toLowerCase();
  let path = "";
  try { path = decodeURIComponent(new URL(l.href).pathname).toLowerCase(); } catch { path = String(l.href).toLowerCase(); }
  const slugWords = words.map((w) => w.replace(/\s+/g, "-"));
  if (/service|parts|coupon|tire|collision|body.?shop|career|blog|recall|lease.?return|trade|sell.?us|credit|pre.?qual|apply|calculator|schedule|contact|hours|staff|award/.test(t)) return 0;
  if (mode !== "used" && mode !== "any" && /\bused\b|pre-?owned|certified/.test(t)) return 0;
  if (/financ/.test(t) && !/special|offer/.test(t)) return 0;
  for (const mk of makes.map((m) => m.toLowerCase().replace(/\s+/g, "-")).filter(Boolean)) {
    const m = new RegExp(`${mk.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-([a-z0-9-]+?)-(lease|specials?|deals?|offers?|incentives?)\\b`).exec(path);
    if (!m || GENERIC_SLUG.test(m[1])) continue;
    if (slugWords.some((w) => m[1] === w || m[1].startsWith(w + "-") || m[1].includes(w))) return 12;   // this model's own offer page
    if (/lease|special|offer|deal|incentive/.test(path)) return 1;                                   // another model's page
  }
  let s = 0;
  if (/current.?offers|national|manufacturer|incentive|factory/.test(t)) s += 4;
  if ((mode === "lease" || mode === "any") && /lease/.test(t)) s += 3;   // "any": lease pages plus specials
  if (/special|offer|deal|promotion/.test(t)) s += 2;
  if (words.some((w) => t.includes(w.split(" ")[0]))) s += 2;
  return s;
}

/** The searched models' words ("Honda Civic" -> "civic"), to keep only blocks about them. */
const modelWords = (vehicles) => vehicles.map((v) => v.split(" ").slice(1).join(" ").toLowerCase()).filter(Boolean);

/**
 * Scan one batch efficiently. Returns { fallback: [dealer...] } for the agent path.
 * ctx: { dir, letter, dealers, params, provider, browser, onEvent, signal }
 */
export async function scanBatchEfficient(ctx) {
  const { dir, letter, dealers, params: p, provider, browser: b, onEvent = () => {}, signal } = ctx;
  const fallback = [];
  const system = fill(fs.readFileSync(path.join(ENGINE, "prompts", "extract.md"), "utf8"), {
    MODE_TEXT: MODE_TEXT[p.mode], VEHICLES: p.vehicles.join(", "), MODES: MODES_TEXT[p.mode] ?? p.mode, NOW: now() });
  const model = p.scan_model ?? (provider.name === "claude-code" ? "haiku" : undefined);
  const words = modelWords(p.vehicles);
  const makes = [...new Set(p.vehicles.map((v) => v.split(" ")[0]).filter(Boolean))];
  const aboutSearch = (t) => !words.length || words.some((w) => namesModel(t, w));
  const ids = new Set(dealers.map((d) => d.id));
  // A local record per dealer (pages read, content size, decision) in the run folder (runs/ is git-ignored), for diagnosis.
  const note = (d, info) => { try { fs.mkdirSync(path.join(dir, "efficient"), { recursive: true }); fs.writeFileSync(path.join(dir, "efficient", `${d.id}.json`), JSON.stringify({ dealer: d.website, ...info }, null, 1)); } catch { /* best effort */ } };
  const ask = async (messages, files = []) => {
    const c = await provider.complete({ system, messages }, { model, signal, ...(files.length ? { files } : {}) });
    if (c.usage) onEvent({ type: "usage", tokens: c.usage });
    return c.text;
  };

  for (const d of dealers) {
    if (signal?.aborted) break;
    const row0 = { dealer_id: d.id, dealer_name: d.name, checked_at: now() };
    const blocked = (why) => writeRows(dir, letter, [{ ...row0, status: "BLOCKED", notes: String(why).slice(0, 380) }]);
    const fall = (why) => { fallback.push({ ...d, fallback_reason: why }); onEvent({ type: "text", text: `${d.name}: agent fallback (${why})` }); note(d, { pages: [...seen], fallback: why, ...(frames.length ? { frames } : {}), ...diag }); };
    const diag = {};                                              // expected / missing payments, rows, for the record

    // 1. pages (code only): the given page and the home page, then up to 4 offer pages found by link text on ANY page
    //    visited so far, pages naming a searched model first
    const sections = [], seen = new Set(), links = new Map();
    let lastFail = null, stoppedBy = null, shots = null, robotsWidget = null;
    const frames = [];                                            // cross-origin frames read or refused, for the run log
    const visit = async (url) => {
      const r = await b.open_page({ url });
      onEvent({ type: "tool", tool: "open_page", args: { url } });
      if (r.blocked) { stoppedBy = r.reason; return false; }
      if (!r.ok) { lastFail = r.reason; return true; }
      if (r.frames_robots_refused?.length && !robotsWidget) robotsWidget = { page: r.url, origins: r.frames_robots_refused.map((x) => x.origin) };
      for (const x of r.frames_robots_refused ?? []) if (!frames.some((f) => f.origin === x.origin && f.page === r.url)) frames.push({ page: r.url, ...x, read: false });
      if (seen.has(r.url)) return true;
      seen.add(r.url);
      const sec = await b.extract_offer_content();
      sections.push(sec);
      for (const f of sec.frames_read ?? []) { frames.push({ page: r.url, ...f, read: true }); onEvent({ type: "text", text: `${d.name}: read an embedded frame from ${f.origin} (already loaded by the page; its robots.txt allows it): ${f.blocks} block(s)` }); }
      for (const f of sec.frames_refused ?? []) frames.push({ page: r.url, ...f, read: false });
      // A specials page whose text shows no lease block for the searched models may hold its offers in a cross-origin
      // widget frame (a common Dealer.com / DealerOn specials list): photograph it once per dealer for the small model,
      // a few thousand tokens instead of an agent session. Only when the provider reads images.
      if (!shots && provider.capabilities?.images && b.widget_shots && /special|offer|lease|incentive|deal/i.test(`${r.url} ${r.title ?? ""}`)
        && !(sec.blocks ?? []).some((t) => aboutSearch(t) && (p.mode !== "lease" || leaseEvidence(t)))) {
        const w = await b.widget_shots({ dir: path.join(dir, "screenshots", "efficient"), prefix: d.id, max: MAX_WIDGET_SHOTS }).catch(() => null);
        if (w?.ok && w.files.length) shots = { page: r.url, frame: w.frame_url, files: w.files };
      }
      const l = await b.list_links({ match: OFFER_LINK.source });
      for (const x of l.links ?? []) { try { if (siteOf(x.href) === siteOf(r.url) && !links.has(x.href)) links.set(x.href, x); } catch { /* bad href */ } }
      return true;
    };
    for (const url of [d.specials_url, d.website].filter(Boolean)) { if (!(await visit(url))) break; }
    if (!sections.length) {
      blocked(stoppedBy ?? `could not open the dealer's pages (${lastFail ?? "unknown"})`);
      onEvent({ type: "text", text: `${d.name}: BLOCKED` });
      continue;
    }
    const picked = new Set([...seen].map(pathOf));
    const extra = [...links.values()].map((l) => ({ ...l, score: linkScore(l, words, p.mode, makes) })).filter((l) => l.score > 0 && !picked.has(pathOf(l.href)))
      .sort((x, y) => y.score - x.score);
    let extraRead = 0;
    for (const l of extra) {
      if (stoppedBy || signal?.aborted || extraRead >= MAX_EXTRA_PAGES) break;
      if (picked.has(pathOf(l.href))) continue;                     // filter/query variants of a page already read
      picked.add(pathOf(l.href));
      extraRead++;
      await visit(l.href);
    }
    const siteName = sections.map((x) => x.dealer_name).find(Boolean);
    if (siteName && (d.name === siteOf(d.website) || /given by the user/.test(d.notes ?? ""))) row0.dealer_name = siteName.slice(0, 120);
    // A block (robots.txt, CAPTCHA, access denied) means stop for this dealer: no model call and no agent fallback,
    // whatever was read before it (an agent would only hit the same block, at a much higher token cost).
    if (stoppedBy) { blocked(stoppedBy); onEvent({ type: "text", text: `${d.name}: BLOCKED (${String(stoppedBy).slice(0, 80)})` }); note(d, { pages: [...seen], blocked: stoppedBy }); continue; }

    // 2. keep only blocks about the searched vehicles (if any block names them); nothing -> agent path
    // Banner offers (Dealer Inspire): the terms sit in a collapsed disclaimer under an image, with no card around
    // them. A loose disclaimer that names a searched model and shows a lease counts as an offer block.
    const PRICE = /\$\s?\d/;
    const named = (t) => aboutSearch(t);
    const withBanners = dedupeSections(sections.map((x) => {
      if (p.mode !== "lease" && p.mode !== "any") return x;      // banner lease disclaimers: lease and "any" searches
      const promote = (x.disclaimers ?? []).filter((t) => named(t) && PRICE.test(t) && leaseEvidence(t));
      return { ...x, blocks: [...x.blocks, ...promote], disclaimers: (x.disclaimers ?? []).filter((t) => !promote.includes(t)) };
    }));
    const anyAbout = withBanners.some((x) => x.blocks.some(aboutSearch));
    // lease searches: only blocks that show a LEASE (leaseEvidence) are sent. Inventory tiles (sale price only) once
    // filled the content cap before the national-offers page; 0% APR and "no payments for 90 days" banners are not leases.
    const relevant = (t) => p.mode !== "lease" || leaseEvidence(t);
    const financeOnly = (t) => p.mode === "lease" && /\bapr\b|\bno payments?\b/i.test(t) && !leaseEvidence(t);
    const useful = withBanners.map((x) => ({ ...x, blocks: (anyAbout ? x.blocks.filter(aboutSearch) : x.blocks).filter(relevant),
      jsonld: x.jsonld.filter((j) => !anyAbout || aboutSearch(j)), disclaimers: (x.disclaimers ?? []).filter((t) => !financeOnly(t)) }))
      .filter((x) => x.blocks.length || x.jsonld.length);
    // The agent fallback is worth its cost only when the pages SHOW an offer we failed to read: blocks that name a
    // searched model and carry a lease (lease searches) or a price (others). Nav menus, "Buying vs. Leasing" links,
    // finance-only offers and other models never trigger it (a dealer with no lease offers = NO_OFFERS, no agent).
    const offerSignals = withBanners.reduce((n, x) => n + x.blocks.filter((t) => named(t) && (p.mode === "lease" ? leaseEvidence(t) : PRICE.test(t))).length, 0);
    // a widget whose own robots.txt refuses reading was skipped: say so, with the page to check by hand
    const handCheck = () => (robotsWidget ? ` Offers may be in a widget whose robots.txt disallows reading; check by hand: ${robotsWidget.page}` : "");
    const noOffers = (why) => {
      const res = writeRows(dir, letter, [{ ...row0, status: "NO_OFFERS", notes: `efficient scan: ${why} (${seen.size} page(s) read).${handCheck()}`.slice(0, 380) }]);
      note(d, { pages: [...seen], no_offers: why, ...(frames.length ? { frames } : {}), page_lease_mentions: sections.reduce((n, x) => n + (x.lease_signals ?? 0), 0) });
      onEvent({ type: "text", text: `${row0.dealer_name}: ${res.message}` });
    };
    if (!useful.length && !shots) { noOffers(`no ${p.mode === "lease" ? "lease " : ""}offers for the searched vehicles in the page text`); continue; }
    const wideFeeLines = pageWideFeeLines(sections.flatMap((x) => x.fee_lines ?? []), sections.flatMap((x) => x.blocks ?? []));
    const fees = pageFees(wideFeeLines);
    const feeLines = [...new Set(sections.flatMap((x) => x.fee_lines ?? []))].slice(0, 6);
    const content = [buildContent(useful),
      feeLines.length ? `[DEALER FEES ON THE PAGES]\n${feeLines.map((x) => "- " + x).join("\n")}` : "",
      shots ? `[SCREENSHOTS] The page ${shots.page} shows offers in an embedded widget that is not in the text above. Read the attached screenshot file(s) with the Read tool: ${shots.files.map((f) => "./" + f.name).join(", ")}. Rows read from them: price_source "image", source_url ${shots.page}.` : ""]
      .filter(Boolean).join("\n\n");
    const files = shots?.files ?? [];
    const blockText = useful.map((x) => x.blocks.join("\n")).join("\n");
    const expected = p.mode === "lease" ? leaseMonthlyAmounts(blockText) : monthlyAmounts(blockText);
    diag.expected_monthly = [...expected];

    // 3. one short call; validate WITHOUT writing; repair once; coverage check; write only when accepted
    const user = `Dealer: ${row0.dealer_name} (${d.website})\n\n${content}`;
    const pageUrls = [...useful.map((x) => x.url), ...(shots ? [shots.page] : [])];
    const hasOther = "other_dealer_fees" in FIELDS;            // the schema field may not exist yet: never send an unknown key
    const allBlocks = useful.flatMap((x) => x.blocks);
    const toRows = (raw) => raw.map(({ other_dealer_fees, ...r }) => {
      const y = r.price_source === "image" ? null : blockYear(r, allBlocks);
      if (y && Number(r.year) !== y) { r.notes = `${r.notes ? r.notes + " " : ""}Year ${y} from the offer card${r.year ? ` (the model said ${r.year})` : ""}.`.slice(0, 400); r.year = y; }
      // mode "any": each row must carry its own mode (lease, new or used); a missing one is rejected and repaired
      const row = sanitizeRow({ ...r, ...row0, status: "OFFER", mode: p.mode === "any" ? r.mode : (r.mode ?? p.mode), source_url: pageUrls.includes(r.source_url) ? r.source_url : pageUrls[0] });
      // page-wide dealer fees apply to every advertised price; the model often leaves them in the fine print
      if (hasOther && other_dealer_fees != null) row.other_dealer_fees = other_dealer_fees;
      dropBorrowedFees(row, allBlocks, wideFeeLines);           // one car's disclaimer fees never spread to the other cards
      if (row.doc_fee == null && fees.doc_fee != null) row.doc_fee = fees.doc_fee;
      if (hasOther && row.other_dealer_fees == null && fees.other_dealer_fees != null) row.other_dealer_fees = fees.other_dealer_fees;
      return row;
    });
    const check = (raw) => { const rows = toRows(raw); return { rows, errors: rows.length ? validateRows(rows, { dealerIds: ids }).errors : [] }; };
    let rows, errors, history = [{ role: "user", content: user }];
    try {
      let text = await ask(history, files);
      ({ rows, errors } = check(parseRows(text)));
      if (errors.length) {
        history = [...history, { role: "assistant", content: text }, { role: "user", content: `The rows were rejected:\n${errors.join("\n")}\nSend the corrected JSON object with ALL rows.` }];
        text = await ask(history, files);
        ({ rows, errors } = check(parseRows(text)));
      }
      const missing = () => [...expected].filter((v) => !rows.some((r) => Math.round(Number(r.monthly)) === v));
      if (!errors.length && p.mode === "lease" && missing().length) {
        history = [...history, { role: "assistant", content: text }, { role: "user", content: `These monthly payments appear in the offer blocks but have no row: ${missing().map((v) => "$" + v).join(", ")}. If they are offers for the searched vehicles, add rows for them. Send the JSON object with ALL rows.` }];
        text = await ask(history, files);
        const again = check(parseRows(text));
        if (!again.errors.length && again.rows.length >= rows.length) ({ rows, errors } = again);
      }
      if (errors.length) { fall("rows failed validation twice"); continue; }
      if (!rows.length && offerSignals) { fall(`the model found no matching offers, but ${offerSignals} offer block(s) name a searched model`); continue; }
      diag.rows = rows.length; diag.missing_monthly = missing();
      if (p.mode === "lease" && missing().length >= 2 && missing().length / expected.size > 0.3) { fall(`${missing().length} of ${expected.size} advertised payments still unread`); continue; }
    } catch (e) { fall(`model answer unusable (${e.message.slice(0, 80)})`); continue; }
    const res = rows.length ? writeRows(dir, letter, rows) : writeRows(dir, letter, [{ ...row0, status: "NO_OFFERS", notes: `efficient scan: no offers for the searched vehicles.${handCheck()}`.slice(0, 380) }]);
    note(d, { pages: [...seen], content_chars: content.length, expected_monthly: [...expected], rows: rows.length, ...(frames.length ? { frames } : {}), ...(shots ? { widget_shots: shots.files.map((f) => f.name), widget_frame: shots.frame } : {}), fees });
    onEvent({ type: "text", text: `${row0.dealer_name}: ${res.message}` });
  }
  return { fallback };
}
