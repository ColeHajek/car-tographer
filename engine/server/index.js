// Car-tographer local server.  Start:  node engine/server [--dry-run] [--port 4317]
// Binds to 127.0.0.1 only. Serves the built web UI and a small JSON/SSE API. The model is reached only through a
// provider adapter (providers/); the default is the user's own Claude Code. The hosted GitHub Pages demo cannot
// start runs: the API answers only pages served by this local server (Host/Origin check below).
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ENGINE, setRunsDir } from "../lib/store.mjs";
import { env } from "../lib/env.mjs";
import { Run, getRun, activeRealRun, loadResults, listRuns, listRunSummaries, unfinishedRuns, markInterrupted, checkDealerUrls } from "./pipeline.mjs";
import { ask, dryAnswer, cleanUserOffers } from "./chat.mjs";
import { parseText } from "./parse.mjs";
import { intakeTurn } from "./intake.mjs";
import { importQuote, cleanAssumptions } from "./import.mjs";
import { getProvider, providerNames, validateProvider, validateLlmParams } from "../providers/index.mjs";
import { validateModel } from "../providers/validate.mjs";
import { loadGeo, loadDirectory, findDealers, hasDirectory, NO_DIRECTORY_MSG } from "../lib/directory.mjs";
import { estimate, coverageNote } from "./estimate.mjs";
import { validateArea, parseAreaText, plainArea, areaCenter, describeArea } from "../lib/area.mjs";

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const opt = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
const DRY = flag("--dry-run");
const PORT = Number(opt("--port", process.env.PORT || 4317));
const HOST = "127.0.0.1";
const REPO = path.resolve(ENGINE, "..");
// The UI: --web <dir> or CAR_TOGRAPHER_WEB wins; default is web/dist (build it with npm run build in web/).
// Only a BUILT UI is served: web/ itself is source (it needs Vite), and serving it shows a blank page.
// An explicit --web / CAR_TOGRAPHER_WEB is used alone (no silent fallback to another folder).
const WEB = [opt("--web") ?? env("WEB") ?? path.join(REPO, "web", "dist")]
  .filter(Boolean).map((d) => path.resolve(d)).find((d) => fs.existsSync(path.join(d, "index.html")));
const NO_UI_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Car-tographer: UI not built</title></head>
<body style="font:16px/1.5 system-ui,sans-serif;max-width:40rem;margin:3rem auto;padding:0 1rem">
<h1>The engine is running, but the web UI isn't built yet</h1>
<p>Build it once, then reload this page:</p>
<pre style="background:#f4f4f4;padding:1rem">cd web
npm install
npm run build</pre>
<p>(Or start the engine with <code>--web &lt;folder with a built index.html&gt;</code>.) The API is up: <a href="/api/health">/api/health</a>.</p>
</body></html>`;
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".ico": "image/x-icon",
  ".woff2": "font/woff2", ".webp": "image/webp", ".txt": "text/plain" };

let doctorCache = null;

function send(res, code, body, headers = {}) {
  const data = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(code, { "content-type": typeof body === "string" ? "text/plain; charset=utf-8" : "application/json", ...headers });
  res.end(data);
}

/** A client mistake: the one catch in the request handler turns it into this status with a plain error message. */
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// Body size limits in BYTES, per endpoint. Import carries a base64 file (up to 8 MB raw, about 10.7 MB encoded).
const LIMITS = { "/api/search": 64 * 1024, "/api/estimate": 64 * 1024, "/api/parse": 16 * 1024, "/api/intake": 128 * 1024, "/api/chat": 128 * 1024,
  "/api/import": 12 * 1024 * 1024 };
const DRAIN_MAX = 64 * 1024 * 1024;   // past the limit we read and discard (so the client gets its 413) up to this, then hang up

/**
 * Read a JSON object body. Over the limit -> 413 (the rest of the body is drained, not buffered, so the client can read
 * the response instead of getting a connection reset). Not JSON, or not an object -> 400.
 */
function readBody(req, max) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0, over = Number(req.headers["content-length"]) > max;
    req.on("data", (d) => {
      size += d.length;
      if (size > max) over = true;
      if (over) { chunks.length = 0; if (size > DRAIN_MAX) req.destroy(); return; }
      chunks.push(d);
    });
    req.on("error", () => reject(new HttpError(400, "request body could not be read")));
    req.on("end", () => {
      if (over) return reject(new HttpError(413, `request body too large (limit ${max} bytes for this endpoint)`));
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text.trim()) return resolve({});
      let j;
      try { j = JSON.parse(text); } catch { return reject(new HttpError(400, "request body is not valid JSON")); }
      if (!j || typeof j !== "object" || Array.isArray(j)) return reject(new HttpError(400, "request body must be a JSON object"));
      resolve(j);
    });
  });
}

// Untested paths stay off unless the user opts in: the OpenAI-compatible adapter has not been run against a server, and
// with the Claude in Chrome extension robots.txt, delays and the page cap are only asked for in the prompt, not enforced.
const EXPERIMENTAL = env("EXPERIMENTAL") === "1";
const EXPERIMENTAL_NOTE = "is experimental and untested; start the engine with CAR_TOGRAPHER_EXPERIMENTAL=1 to allow it";
function experimentalErrors(b) {
  if (EXPERIMENTAL) return [];
  const errs = [];
  if (b.provider === "openai-compatible") errs.push(`provider openai-compatible ${EXPERIMENTAL_NOTE}`);
  return errs;
}

/** provider/model fields of any request body: allowlisted (they can reach a command line). */
function checkLlm(b) {
  const errs = [...validateLlmParams(b), ...experimentalErrors(b)];
  if (errs.length) throw new HttpError(400, errs.join("; "));
}

// A page on another website must not be able to start a run (it would spend the user's Claude usage).
function trusted(req) {
  const host = req.headers.host || "";
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) return false;
  const origin = req.headers.origin;
  return !origin || origin === `http://${host}` || /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin) && origin.endsWith(`:${PORT}`);
}

// scan_mode: "thorough" (default; agent sessions) or "fast" (beta; code extraction + one small-model call per dealer).
const SCAN_MODE = { thorough: "thorough", fast: "fast" };
const NAME_RE = /^[A-Za-z0-9 .&'+-]{2,40}$/;
function validateSearch(b) {
  const errs = [];
  const p = {
    mode: b.mode, zip: String(b.zip ?? "").trim(), radius_miles: Number(b.radius_miles ?? 40), area_label: b.area_label ? String(b.area_label).slice(0, 80) : undefined,
    vehicles: Array.isArray(b.vehicles) ? b.vehicles.map((v) => String(v).trim()) : [],
    tax_rate: b.tax_rate === undefined ? undefined : Number(b.tax_rate),
    miles_per_year: Number(b.miles_per_year ?? 10000),
    registration_first_year: b.registration_first_year, registration_renewal: b.registration_renewal, discount_rate: b.discount_rate, registration_label: typeof b.registration_label === "string" ? b.registration_label.slice(0, 160) : undefined, registration_state: typeof b.registration_state === "string" && /^[A-Z]{2}$/.test(b.registration_state) ? b.registration_state : undefined,
    eligible_for: Array.isArray(b.eligible_for) ? b.eligible_for.map(String).slice(0, 5) : [],
    credit_tier: b.credit_tier ?? null, money_down: b.money_down ?? null,
    max_due: b.max_due ?? null, max_monthly: b.max_monthly ?? null, max_price: b.max_price ?? null,
    // the shopper's own loan ("credit union at 6.5%"): purchase offers are also priced with it
    tax_note: typeof b.tax_note === "string" ? b.tax_note.slice(0, 160) : undefined,
    own_apr: b.financing && b.financing.type === "own_bank" && Number(b.financing.apr) > 0 && Number(b.financing.apr) <= 30 ? Number(b.financing.apr) : undefined,
    max_dealers: Number(b.max_dealers ?? 40), agents: Number(b.agents ?? 4), model: b.model || undefined,
    scan_mode: SCAN_MODE[b.scan_mode ?? "thorough"] ?? b.scan_mode, scan_model: b.scan_model || undefined,
    discovery: b.discovery ?? "auto",
    dealer_urls: Array.isArray(b.dealer_urls) ? b.dealer_urls.map((x) => String(x).trim()).filter(Boolean) : undefined,
    provider: b.provider || undefined, browser: b.browser || "neutral", headless: !!b.headless,
    auth: b.auth || undefined, stop_at_usage: b.stop_at_usage === undefined ? 0.9 : Number(b.stop_at_usage),
    dry_run: DRY || !!b.dry_run, demo_id: b.demo_id, dry_run_ms_per_dealer: b.dry_run_ms_per_dealer,
    dealer_ids: Array.isArray(b.dealer_ids) ? b.dealer_ids.map((x) => String(x).trim()).filter(Boolean) : undefined,
    exclude_dealer_ids: Array.isArray(b.exclude_dealer_ids) ? b.exclude_dealer_ids.map((x) => String(x).trim()).filter(Boolean) : undefined,
  };
  // cost assumptions (checked for dry runs too): the same ranges as /api/import (NaN or 1e9 would make every offer unpriceable or absurd)
  {
    const { out, errors } = cleanAssumptions(Object.fromEntries(["tax_rate", "miles_per_year", "registration_first_year", "registration_renewal", "discount_rate", "max_due", "credit_tier", "money_down"]
      .filter((k) => b[k] !== undefined && b[k] !== null).map((k) => [k, b[k]])));
    errs.push(...errors.map((e) => e.replace(/^assumptions\./, "")));
    for (const k of ["miles_per_year", "registration_first_year", "registration_renewal", "discount_rate", "max_due"]) if (out[k] !== undefined) p[k] = out[k];
    for (const k of ["max_monthly", "max_price"]) if (p[k] != null && !(Number.isFinite(Number(p[k])) && Number(p[k]) >= 0 && Number(p[k]) <= 1e7)) errs.push(`${k} must be a number from 0 to 10000000`);
  }
  // one browser only: the engine's own, where every rule is enforced in code (checked for dry runs too)
  if (b.browser !== undefined && b.browser !== "neutral") errs.push("browser: only the engine's own browser (\"neutral\") is supported");
  if (p.dry_run) return { p, errs };   // dry runs take the search from the demo data
  // The search area: { include, exclude, text } (lib/area.mjs), or the older zip + radius_miles. With dealer_ids or
  // dealer_urls an area is optional (it then only labels the results and picks the tax state).
  for (const k of ["dealer_ids", "exclude_dealer_ids"]) if (b[k] !== undefined) {
    if (!Array.isArray(b[k]) || p[k].length > 150 || !p[k].every((x) => /^[a-z]{2,4}-[A-Za-z0-9-]{1,40}$/.test(x))) errs.push(`${k}: a list of at most 150 directory ids like "osm-n123" or "ct-1234"`);
  }
  if (p.dealer_ids && !errs.length) {
    const known = new Set(loadDirectory().rows.map((r) => r.id));
    const unknown = p.dealer_ids.filter((x) => !known.has(x));
    if (unknown.length) errs.push(hasDirectory() ? `dealer_ids not in the directory: ${unknown.slice(0, 5).join(", ")}` : NO_DIRECTORY_MSG);
    if (!p.dealer_ids.length) errs.push("dealer_ids is empty");
  }
  const geo = loadGeo();
  if (b.area !== undefined && b.area !== null) {
    if (typeof b.area !== "object" || Array.isArray(b.area)) errs.push("area must be an object { include, exclude, text }");
    else {
      let a = b.area;
      if (!(Array.isArray(a.include) && a.include.length) && typeof a.text === "string" && a.text.trim()) {
        const parsed = parseAreaText(a.text, geo);       // a text-only area: place it with the rules parser
        if (parsed) a = { ...parsed, text: a.text };
      }
      const v = validateArea(a, geo);
      errs.push(...v.errors);
      if (!v.errors.length && !v.area.include.length && !p.dealer_ids?.length && !p.dealer_urls?.length) errs.push(`area: couldn't place "${String(a.text ?? "").slice(0, 60)}"; give a city and state, a ZIP, a county, a region or a drawn area`);
      if (!v.errors.length && v.area.include.length) p.area = v.area;
    }
  } else if (p.zip) {
    if (!/^\d{5}$/.test(p.zip)) errs.push("zip must be 5 digits");
    if (!(p.radius_miles >= 1 && p.radius_miles <= 200)) errs.push("radius_miles 1-200");
    if (!errs.length) { const v = validateArea({ include: [{ zip: p.zip, radius_miles: p.radius_miles }], exclude: [] }, geo); errs.push(...v.errors); if (!v.errors.length) p.area = v.area; }
  } else if (!p.dealer_ids?.length && !p.dealer_urls?.length) errs.push("a search area is required: area { include, exclude, text } or zip + radius_miles (or dealer_ids / dealer_urls)");
  if (p.area) {
    // zip / radius / label for the parts that still speak ZIP (dealer locator prompt, results header)
    const c = areaCenter(p.area, geo);
    const zipPart = p.area.include.length === 1 && p.area.include[0].zip ? p.area.include[0] : null;
    p.zip = zipPart?.zip ?? c?.zip ?? p.zip;
    p.radius_miles = zipPart?.radius_miles ?? p.area.include.find((x) => x.radius_miles)?.radius_miles ?? 50;
    p.area_label = p.area_label ?? describeArea(p.area, geo);
    p.area_state = c?.state ?? null;
    p.area_plain = plainArea(p.area);
  }
  if (!["lease", "new", "used", "any"].includes(p.mode)) errs.push("mode must be lease, new, used or any (all three, ranked together)");
  if (!p.vehicles.length || p.vehicles.length > 6 || !p.vehicles.every((v) => NAME_RE.test(v))) errs.push("vehicles: 1-6 names like \"Honda Civic\"");
  if (!(p.tax_rate >= 0 && p.tax_rate <= 0.2)) errs.push("tax_rate is required, as a fraction (e.g. 0.0875)");
  if (!(p.max_dealers >= 1 && p.max_dealers <= 150)) errs.push("max_dealers 1-150");
  if (p.dealer_urls !== undefined) errs.push(...checkDealerUrls(p.dealer_urls));
  if (!["auto", "directory", "locator"].includes(p.discovery)) errs.push("discovery: auto, directory or locator");
  // No dealer directory ships with this release: without dealer_urls there is nothing to search (the maker-locator
  // agent runs only when asked for explicitly with discovery: "locator").
  else if (!p.dealer_urls?.length && !p.dealer_ids?.length && p.discovery !== "locator" && !hasDirectory()) errs.push(NO_DIRECTORY_MSG);
  if (!["thorough", "fast"].includes(p.scan_mode)) errs.push("scan_mode: thorough or fast (beta)");
  if (p.scan_model) { const me = validateModel(p.scan_model, p.provider); if (me) errs.push("scan_" + me); }
  if (!(p.agents >= 1 && p.agents <= 8)) errs.push("agents 1-8");
  else if (p.agents > 4 && !b.confirm_many_agents) errs.push("more than 4 parallel workers uses your plan much faster than ordinary individual use; set confirm_many_agents: true to proceed");
  errs.push(...validateLlmParams({ provider: p.provider, model: p.model }), ...experimentalErrors(p));
  if (p.auth && !["subscription", "api_key"].includes(p.auth)) errs.push("auth: subscription or api_key");
  if (!p.eligible_for.every((e) => ["loyalty", "conquest", "college_grad", "military", "first_responder"].includes(e))) errs.push("eligible_for: loyalty, conquest, college_grad, military, first_responder");

  if (!(p.stop_at_usage > 0 && p.stop_at_usage <= 1)) errs.push("stop_at_usage: 0-1");
  return { p, errs };
}

/** /api/estimate: how many dealers the search would read, then tokens, minutes and plan share (server/estimate.mjs). */
function estimateFor(b) {
  const scan_mode = SCAN_MODE[b.scan_mode ?? "thorough"] ?? "thorough";
  const agents = Math.max(1, Math.min(8, Number(b.agents ?? 4) || 4));
  const max = Math.max(1, Math.min(150, Number(b.max_dealers ?? 40) || 40));
  const makes = [...new Set((Array.isArray(b.vehicles) ? b.vehicles : []).map((v) => String(v).trim().split(" ")[0]).filter(Boolean))];
  let dealers = null, locator = false, source, noSite = null;
  if (Number.isInteger(b.dealer_count) && b.dealer_count >= 0) { dealers = Math.min(b.dealer_count, max); source = "dealer_count"; }
  else if (Array.isArray(b.dealer_urls) && b.dealer_urls.length) { dealers = Math.min(b.dealer_urls.length, 40); source = "dealer_urls"; }
  else if (Array.isArray(b.dealer_ids) && b.dealer_ids.length) {
    dealers = findDealers({ dealer_ids: b.dealer_ids.map(String).slice(0, 150), exclude_dealer_ids: Array.isArray(b.exclude_dealer_ids) ? b.exclude_dealer_ids.map(String) : null, max: 150 }).dealers.length;
    source = "dealer_ids";
  } else if (!hasDirectory() && (b.discovery ?? "auto") !== "locator") { dealers = 0; source = "no_directory"; }
  else if (b.area || b.zip) {
    const geo = loadGeo();
    let area = b.area && typeof b.area === "object" ? b.area : null;
    if (area && !(Array.isArray(area.include) && area.include.length) && typeof area.text === "string") area = parseAreaText(area.text, geo) ?? area;
    const r = findDealers({ area: area ?? undefined, zip: area ? undefined : String(b.zip ?? ""), radius_miles: Number(b.radius_miles ?? 50),
      makes, max, exclude_dealer_ids: Array.isArray(b.exclude_dealer_ids) ? b.exclude_dealer_ids.map(String) : null });
    noSite = r.nearby_without_website ?? 0;
    if (r.dealers.length) { dealers = r.dealers.length; source = "directory"; } else { locator = (b.discovery ?? "auto") !== "directory"; source = locator ? "maker_locator" : "directory"; dealers = locator ? null : 0; }
  } else source = "none";
  // honest coverage: the directory is thin in some places (state lists without websites, sparse open data)
  const coverage = source === "no_directory" ? { with_website: 0, without_website: 0, thin: true, message: NO_DIRECTORY_MSG }
    : source === "directory" || source === "maker_locator" ? coverageNote({ dealers, noSite: noSite ?? 0, makes }) : null;
  return { ...estimate({ dealers, scan_mode, agents: dealers ? Math.min(agents, dealers) : agents, locator, max_dealers: max }), dealer_source: source, ...(coverage ? { coverage } : {}),
    ...(dealers && agents > dealers ? { agents_capped: `${dealers} agent${dealers === 1 ? "" : "s"}: there's no use for more agents than dealers` } : {}),
    ...(Number(b.agents) > 4 ? { needs_confirmation: "more than 4 parallel workers uses your plan much faster; the search needs confirm_many_agents: true" } : {}) };
}

function sse(res, run) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  const write = (ev) => res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
  run.events.forEach(write);                      // replay what already happened
  if (run.state !== "running") return res.end();
  const on = (ev) => { write(ev); if (ev.type === "done" || ev.type === "error") res.end(); };
  run.on("event", on);
  const ping = setInterval(() => res.write(": ping\n\n"), 15000);
  res.on("close", () => { run.off("event", on); clearInterval(ping); });
}

/**
 * Resolve a URL path inside root, or null if it would leave root. urlPath is still percent-encoded; it is decoded
 * once here (a malformed escape is a 400). Encoded "..", "%2f", backslashes, drive letters and NUL bytes cannot escape:
 * the decoded path is resolved and must stay inside root (path.relative, not a string-prefix test).
 */
function safeJoin(root, urlPath) {
  let decoded;
  try { decoded = decodeURIComponent(urlPath); } catch { throw new HttpError(400, "malformed URL escape"); }
  if (decoded.includes("\0")) throw new HttpError(400, "bad path");
  const f = path.resolve(root, "." + path.sep + decoded.replace(/^[/\\]+/, ""));
  const rel = path.relative(root, f);
  if (rel === "") return f;
  if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) return null;
  return f;
}

// Defense in depth for a page that shows text scraped from the web: no inline script except the page's own (hashed
// at serve time), no plugins, no framing, API calls only to this server. Map tiles come from OpenStreetMap.
const cspCache = new Map();
function cspFor(html) {
  if (cspCache.has(html)) return cspCache.get(html);
  const hashes = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)]
    .map((m) => `'sha256-${crypto.createHash("sha256").update(m[1]).digest("base64")}'`);
  const csp = ["default-src 'self'", `script-src 'self' ${hashes.join(" ")}`.trim(), "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://tile.openstreetmap.org", "font-src 'self' data:", "connect-src 'self'",
    "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'"].join("; ");
  if (cspCache.size > 20) cspCache.clear();
  cspCache.set(html, csp);
  return csp;
}
// strict-origin-when-cross-origin: map tile servers (tile.openstreetmap.org) require a Referer; only the origin is sent cross-site
const SECURITY_HEADERS = { "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin" };

function serveStatic(req, res, urlPath) {
  if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "method not allowed", { allow: "GET, HEAD" });
  const roots = [];
  if (urlPath === "/demo-data" || urlPath.startsWith("/demo-data/")) roots.push([path.join(REPO, "demo-data"), urlPath.slice("/demo-data".length)]);
  else if (WEB) roots.push([WEB, urlPath]);
  for (const [root, rel] of roots) {
    let f = safeJoin(root, rel);
    if (!f) return send(res, 403, "forbidden", SECURITY_HEADERS);
    if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, "index.html");
    if (!fs.existsSync(f) && root === WEB && !path.extname(f)) f = path.join(WEB, "index.html"); // SPA fallback
    if (fs.existsSync(f) && fs.statSync(f).isFile()) {
      const ext = path.extname(f).toLowerCase();
      const headers = { "content-type": MIME[ext] || "application/octet-stream", ...SECURITY_HEADERS };
      if (ext === ".html") {
        const html = fs.readFileSync(f, "utf8");
        res.writeHead(200, { ...headers, "content-security-policy": cspFor(html) });
        return res.end(req.method === "HEAD" ? undefined : html);
      }
      res.writeHead(200, headers);
      if (req.method === "HEAD") return res.end();
      return fs.createReadStream(f).on("error", () => res.destroy()).pipe(res);
    }
  }
  if (!WEB && (urlPath === "/" || !path.extname(urlPath))) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", ...SECURITY_HEADERS });
    return res.end(NO_UI_PAGE);
  }
  send(res, 404, "not found", SECURITY_HEADERS);
}

const server = http.createServer(async (req, res) => {
  try {
    // A fixed base: the Host header is checked by trusted(), never used to parse the URL.
    let url;
    try { url = new URL(req.url, "http://localhost"); } catch { throw new HttpError(400, "bad URL"); }
    // pathname keeps percent escapes; static files decode once in safeJoin, API routes contain only plain characters.
    const p = url.pathname;
    if (!p.startsWith("/api/")) return serveStatic(req, res, p);
    if (!trusted(req)) return send(res, 403, { error: "requests must come from the local Car-tographer page" });

    if (p === "/api/health" && req.method === "GET") {
      const prov = url.searchParams.get("provider") || undefined;
      const pe = validateProvider(prov);
      if (pe) throw new HttpError(400, pe);
      if (!doctorCache || url.searchParams.has("refresh") || prov) doctorCache = await getProvider(prov).doctor();
      return send(res, 200, { ...doctorCache, engine: "car-tographer", api_version: 1, mode: DRY ? "dry-run" : "local",
        providers: providerNames(), dry_run_server: DRY, web: !!WEB, node: process.version });
    }
    if (p === "/api/search" && req.method === "POST") {
      const { p: params, errs } = validateSearch(await readBody(req, LIMITS[p]));
      if (errs.length) return send(res, 400, { error: errs.join("; ") });
      if (!params.dry_run && activeRealRun()) return send(res, 409, { error: "a search is already running", id: activeRealRun().id });
      const run = new Run(params);
      run.start();
      if ((req.headers.accept || "").includes("text/event-stream")) return sse(res, run);
      return send(res, 202, { id: run.id, events: `/api/runs/${run.id}/events`, results: `/api/runs/${run.id}` });
    }
    let m;
    if ((m = /^\/api\/runs\/([\w-]+)\/events$/.exec(p)) && req.method === "GET") {
      const run = getRun(m[1]);
      return run ? sse(res, run) : send(res, 404, { error: "no such running search (finished runs: GET /api/runs/:id)" });
    }
    if ((m = /^\/api\/runs\/([\w-]+)\/stop$/.exec(p)) && req.method === "POST") {
      const run = getRun(m[1]);
      if (!run) return send(res, 404, { error: "no such run" });
      run.stop("stopped by user");
      return send(res, 200, { ok: true });
    }
    if ((m = /^\/api\/runs\/([\w-]+)$/.exec(p)) && req.method === "GET") {
      const run = getRun(m[1]);
      if (run && run.state === "running") return send(res, 202, { id: run.id, state: run.state, stage: run.stage, progress: run.progress(), usage: run.usage });
      if (run && run.state === "error") return send(res, 500, { id: run.id, state: "error", error: run.events.at(-1)?.message });
      const results = loadResults(m[1]);
      if (results) return send(res, 200, results);
      // a run cut off by an engine restart (or an error before this start): say so instead of 404
      const u = unfinishedRuns().find((x) => x.id === m[1]);
      if (u) return send(res, u.state === "error" ? 500 : 410, { ...u, error: u.error ?? "This search was interrupted when the engine stopped; it can't be resumed. Start it again." });
      return send(res, 404, { error: "no such run" });
    }
    if (p === "/api/runs" && req.method === "GET") return send(res, 200, { runs: listRuns(), summaries: listRunSummaries(), unfinished: unfinishedRuns() });
    if (p === "/api/estimate" && req.method === "POST") {
      // Same body as /api/search (all fields optional here); no model is called and nothing starts.
      const b = await readBody(req, LIMITS[p]);
      return send(res, 200, estimateFor(b));
    }
    if (p === "/api/parse" && req.method === "POST") {
      const b = await readBody(req, LIMITS[p]);
      checkLlm(b);
      if (typeof b.text !== "string") return send(res, 400, { error: "text required" });
      // dry-run server: rules only unless use_llm is set; local: LLM first, rules as the fallback
      const out = await parseText(b.text, { providerName: b.provider, model: b.model, useLlm: b.use_llm ?? !DRY });
      if (out.follow_up === undefined) delete out.follow_up;
      return send(res, 200, out);
    }
    if (p === "/api/intake" && req.method === "POST") {
      const b = await readBody(req, LIMITS[p]);
      checkLlm(b);
      if (b.search == null && typeof b.message !== "string") return send(res, 400, { error: "start with { search: null, message }" });
      const out = await intakeTurn(b, { providerName: b.provider, model: b.model, useLlm: b.use_llm ?? !DRY });
      return out.error ? send(res, 400, out) : send(res, 200, out);
    }
    if (p === "/api/import" && req.method === "POST") {
      const b = await readBody(req, LIMITS[p]);
      checkLlm(b);
      const id = b.search_id || b.run_id;
      const results = id && /^[\w-]{1,64}$/.test(id) ? loadResults(id) : null;
      const out = await importQuote(b, { providerName: b.provider, model: b.model, useLlm: b.use_llm ?? !DRY, results });
      return out.status ? send(res, out.status, { error: out.error, problems: out.problems ?? [] }) : send(res, 200, out);
    }
    if (p === "/api/chat" && req.method === "POST") {
      const b = await readBody(req, LIMITS[p]);
      checkLlm(b);
      if (!b.question || typeof b.question !== "string") return send(res, 400, { error: "question required" });
      // run_id (a finished local search) or search_id (what the web UI sends: a run id or a demo search id)
      const id = b.run_id || b.search_id;
      const results = id && /^[\w-]{1,64}$/.test(id) ? loadResults(id) : null;
      if (!results) return send(res, 404, { error: "run_id or search_id of a finished search (or a demo search) required" });
      const history = Array.isArray(b.history) ? b.history.filter((h) => h && typeof h.content === "string") : [];
      // user_offers: quotes the shopper added in the UI (at most 20), so chat can discuss them with the results
      if (b.user_offers !== undefined && !Array.isArray(b.user_offers)) return send(res, 400, { error: "user_offers must be a list of offers" });
      const uo = cleanUserOffers(b.user_offers);
      const extra = uo.dropped ? { user_offers_dropped: uo.dropped } : {};
      if (DRY && !b.use_claude) return send(res, 200, { ...dryAnswer(results, b.question, uo.offers), ...extra });
      return send(res, 200, { ...(await ask(results, b.question, history, { provider: b.provider, model: b.model || (b.provider && b.provider !== "claude-code" ? undefined : "sonnet"), userOffers: uo.offers })), ...extra });
    }
    send(res, 404, { error: "unknown endpoint" });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (status === 500) console.error(e);
    if (res.headersSent) return res.destroy();
    // 413: the body was not fully wanted; close the connection after answering.
    send(res, status, { error: status === 500 ? `internal error: ${e.message}` : e.message }, status === 413 ? { connection: "close" } : {});
  }
});

// a dry-run server keeps its runs apart (runs/dry/, git-ignored with runs/): it never lists, marks or mixes a real run
if (DRY) setRunsDir(path.join(ENGINE, "runs", "dry"));
const cutOff = markInterrupted();
server.listen(PORT, HOST, () => {
  if (cutOff) console.log(`${cutOff} search(es) were cut off by the last engine stop; marked interrupted`);
  console.log(`Car-tographer${DRY ? " (dry run: replays demo data, never calls Claude)" : ""} on http://${HOST}:${PORT}`);
  if (!WEB) console.log("Web UI not built: run npm run build in web/ (the engine serves only web/dist, never the web/ source). API only for now.");
});
