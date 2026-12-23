// Politeness and safety rules, enforced in code for every browser backend (not just asked for in the prompts).
// See docs/RESPONSIBLE_USE.md and docs/ARCHITECTURE.md ("Safety-policy engine").
//   - robots.txt fetched, cached and checked before every page; Crawl-delay honored
//   - at least MIN_DELAY_MS between page loads on one site; at most PAGE_CAP pages per site per run
//   - block detector (401/403/429, CAPTCHA, challenge, access denied, login wall) -> site marked blocked, no retry
//   - built-in platform denylist that cannot be turned off + the user's config/blocklist.txt
//   - robots.txt: the STRICTER of the "*" group, our own group and any AI-agent group (Claude-User etc.);
//     a 401/403/429 or bot challenge on robots.txt itself means the site is BLOCKED
//   - honest user agent
import fs from "node:fs";
import dns from "node:dns/promises";
import net from "node:net";
import path from "node:path";
import { ENGINE } from "../lib/store.mjs";

export const MIN_DELAY_MS = 5000;
export const PAGE_CAP = 40;
export const UA_SUFFIX = "Car-tographer/0.1 (personal car-shopping assistant; read-only; respects robots.txt)";
export const ROBOTS_AGENT = "car-tographer";

const BLOCK_STATUS = new Set([401, 403, 407, 429]);
const BLOCK_TITLE = /just a moment|attention required|access denied|are you a robot|verify you are human|captcha|request blocked|pardon our interruption|^dealer website$/i;
const BLOCK_TEXT_ANY = /just a moment|attention required|access denied|captcha|verify you are human|cf-challenge|challenge-platform|are you a robot|request blocked/i;
const BLOCK_TEXT = /verify you are (a )?human|complete the security check|enable javascript and cookies to continue|access to this page has been denied|unusual traffic/i;

export function siteOf(url) {
  const h = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  return h;
}

// Built-in denylist: platforms whose terms or robots.txt say no to automated reading (checked 2026-12-22).
// Not editable at runtime; "name.*" matches any TLD (amazon.com, amazon.co.uk...). config/blocklist.txt adds to it.
export const BUILTIN_DENYLIST = Object.freeze([
  "facebook.com", "fb.com", "instagram.com", "messenger.com",          // Meta: hard-block
  "craigslist.org", "offerup.com",
  "amazon.*", "ebay.*",                                                  // eBay: official API only, later
  "zillow.com", "trulia.com", "hotpads.com",
  "apartments.com", "costar.com", "loopnet.com", "homes.com", "apartmentfinder.com", "forrent.com",   // CoStar
  "apartmenthomeliving.com", "westsiderentals.com", "landwatch.com", "lands.com", "bizbuysell.com",
  "redfin.com", "cars.com", "carvana.com", "kayak.com", "expedia.*", "bestbuy.com",
  "hertz.com", "enterprise.com", "cargurus.com", "autotrader.com",     // unblocking needs a reviewed code change
]);

// Proxy, cache, translation and reader hosts: they would fetch a denied site for us, so they are denied too.
export const PROXY_DENYLIST = Object.freeze([
  "translate.goog", "translate.google.*", "translate.yandex.*", "translate.bing.com", "translatetheweb.com",
  "webcache.googleusercontent.com", "cc.bingj.com", "cachedview.nl",
  "archive.org", "archive.ph", "archive.is", "archive.today", "archive.li", "archive.md", "archive.vn", "ghostarchive.org",
  "mementoweb.org", "jina.ai", "12ft.io", "1ft.io", "removepaywall.com", "smry.ai", "outline.com", "printfriendly.com",
  "croxyproxy.com", "proxysite.com", "hidester.com", "kproxy.com", "4everproxy.com", "hide.me", "proxyium.com",
]);

export function loadBlocklist(file = path.join(ENGINE, "config", "blocklist.txt")) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split(/\r?\n/).map((l) => l.replace(/#.*/, "").trim().toLowerCase()).filter(Boolean);
}

/**
 * Host matches domain on label boundaries only: "zillow.com" matches zillow.com and www.zillow.com, never
 * notzillow.com or zillow.com.evil.example. "name.*" matches name.<tld> and name.<sld>.<tld> (amazon.co.uk).
 */
export function hostMatches(host, d) {
  const h = String(host).toLowerCase().replace(/\.$/, "");
  d = d.toLowerCase();
  if (d.endsWith(".*")) {
    const name = d.slice(0, -2).replace(/[.]/g, "\\.");
    return new RegExp("(^|\\.)" + name + "\\.[a-z]{2,}(\\.[a-z]{2,})?$").test(h);
  }
  return h === d || h.endsWith("." + d);
}
const domainMatch = hostMatches;
/** True if the URL's host is on the built-in denylist or the given user list. The built-in list always applies. */
export function isBlocklisted(url, list = []) {
  const h = siteOf(url);
  return [...BUILTIN_DENYLIST, ...list].some((d) => domainMatch(h, d));
}
// Dealerships that asked never to be visited (directory/optout.json, level "never_visit"; docs/DEALERS.md).
// Enforced exactly like the built-in denylist: no user override. "remove_listing" only affects the directory.
const OPTOUT_FILE = path.join(ENGINE, "..", "directory", "optout.json");
export function loadNeverVisit(file = OPTOUT_FILE) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")).entries.filter((e) => e.level === "never_visit").map((e) => e.domain.toLowerCase()); }
  catch { return []; }
}
let NEVER_VISIT = loadNeverVisit();
export const setNeverVisitForTests = (list) => { NEVER_VISIT = list; };
export const isOptedOut = (url) => { try { return NEVER_VISIT.some((d) => hostMatches(siteOf(url), d)); } catch { return false; } };

// ---- private-network guard: the agent must never reach the user's own machine or network ----
// Refused: localhost names, mDNS/intranet suffixes, cloud metadata names, and loopback / private (RFC 1918) /
// link-local / CGNAT / unspecified / IPv6 ULA and link-local addresses, as literals and (for page navigations and
// robots.txt hops) after DNS resolution. WHATWG URL parsing already normalizes odd IPv4 forms (2130706433, 0x7f.1).
// Tests that serve fixtures on 127.0.0.1 opt in with { allowPrivateNetwork: true } or CAR_TOGRAPHER_TEST_ALLOW_LOCAL=1.
const PRIVATE_NAMES = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|home\.arpa|localdomain)$|^metadata(\.google\.internal)?$|^instance-data$/i;
export function isPrivateAddress(ip) {
  ip = String(ip).replace(/^\[|\]$/g, "").toLowerCase().replace(/%.*$/, "");
  if (/^64:ff9b:1:/.test(ip)) return true;                              // local-use NAT64 prefix (RFC 8215): never public
  // IPv4 embedded in IPv6: mapped (::ffff:), compatible (::), NAT64 well-known prefix (64:ff9b::); dotted or hex tail
  const emb = /^(?:::ffff:(?:0:)?|::|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (emb) ip = emb[1];
  const hex = /^(?:::ffff:(?:0:)?|::|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(ip);   // WHATWG URL writes ::ffff:10.0.0.1 as ::ffff:a00:1
  if (hex) { const hi = parseInt(hex[1], 16), lo = parseInt(hex[2], 16); ip = [hi >> 8, hi & 255, lo >> 8, lo & 255].join("."); }
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (net.isIPv6(ip)) return ip === "::" || ip === "::1" || /^f[cd]/.test(ip) || /^fe[89ab]/.test(ip) || /^ff/.test(ip);
  return false;
}
/** Host name or IP literal that is private by itself (no DNS needed). */
export function isPrivateHost(host) {
  const h = String(host).toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
  return isPrivateAddress(h) || PRIVATE_NAMES.test(h);
}
const RESERVED_TLD = /\.(example|test|invalid)$/i;    // never resolve publicly (RFC 2606/6761); used by tests
const dnsCache = new Map();
let lookup = (h) => dns.lookup(h, { all: true, verbatim: true });
/** Tests only: replace the DNS lookup (fn(host) -> [{address}]) and clear the cache. */
export const setResolverForTests = (fn) => { lookup = fn ?? ((h) => dns.lookup(h, { all: true, verbatim: true })); dnsCache.clear(); };
/** True if the host name resolves to any private address (DNS rebinding guard for navigations). Lookup errors = false. */
export async function resolvesPrivate(host) {
  const h = String(host).toLowerCase();
  if (net.isIP(h.replace(/^\[|\]$/g, "")) || RESERVED_TLD.test(h)) return false;
  if (!dnsCache.has(h)) dnsCache.set(h, Promise.resolve().then(() => lookup(h)).then((a) => a.some((x) => isPrivateAddress(x.address))).catch(() => false));
  return dnsCache.get(h);
}

export const isProxyHost = (url) => PROXY_DENYLIST.some((d) => hostMatches(siteOf(url), d));

// ---- robots.txt -------------------------------------------------------------
// User agents whose groups we also obey (the stricter rule wins): our own, "*" and AI agents.
export const AI_AGENTS = ["claude-user", "claude-web", "claudebot", "claude-searchbot", "anthropic-ai", "chatgpt-user", "gptbot",
  "oai-searchbot", "perplexity-user", "perplexitybot", "google-extended", "ccbot", "applebot-extended", "meta-externalagent"];

/**
 * Parse robots.txt. Returns { sets: [rules[]], crawlDelay } where each set is one applicable group's rules
 * ("*", our own agent, every AI-agent group present). A path is allowed only if EVERY set allows it.
 */
export function parseRobots(text, agent = ROBOTS_AGENT) {
  const groups = [];
  let cur = null, lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const k = m[1].toLowerCase(), v = m[2].trim();
    if (k === "user-agent") {
      if (!lastWasAgent || !cur) { cur = { agents: [], rules: [], crawlDelay: null }; groups.push(cur); }
      cur.agents.push(v.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!cur) continue;
    if (k === "allow" || k === "disallow") { if (v) cur.rules.push({ allow: k === "allow", path: v }); }
    else if (k === "crawl-delay" && Number.isFinite(Number(v))) cur.crawlDelay = Number(v);
  }
  const ours = [agent.toLowerCase()];
  const applies = (a) => a === "*" || ours.some((o) => a === o || (o.includes(a) && a.length > 3)) || AI_AGENTS.includes(a);
  const picked = groups.filter((g) => g.agents.some(applies));
  const delays = picked.map((g) => g.crawlDelay).filter((x) => x != null);
  return { sets: picked.map((g) => g.rules), crawlDelay: delays.length ? Math.max(...delays) : null };
}

function patternMatch(pattern, p) {
  const re = new RegExp("^" + pattern.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*").replace(/\\\$$/, "$"));
  return re.test(p);
}

/** Within one group: longest match wins, Allow wins ties (RFC 9309). Across groups: every group must allow. */
function groupAllows(rules, urlPath) {
  let best = null;
  for (const r of rules) {
    if (patternMatch(r.path, urlPath) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  }
  return !best || best.allow;
}
export function robotsAllows(parsed, urlPath) {
  return (parsed.sets ?? [parsed.rules ?? []]).every((rules) => groupAllows(rules, urlPath));
}

// ---- one per-host rate limiter for the whole engine process --------------------
// Every Policy (each fast-scan batch has its own browser) shares these: page loads on one host are serialized through
// a promise chain, so N concurrent callers wait their turn instead of all passing the same "last load" check.
// (Agent workers run in separate processes; dealers on the same host always share one batch, so one process.)
const HOST_CHAIN = new Map(), HOST_LAST = new Map();
export const MAX_CRAWL_DELAY_S = 30;
const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(new Error("aborted"));
  const t = setTimeout(resolve, ms);
  signal?.addEventListener("abort", () => { clearTimeout(t); reject(new Error("aborted")); }, { once: true });
});
/** Wait for this host's turn: at least delayMs after the previous load on it (any Policy in this process). */
export function hostTurn(site, delayMs, signal) {
  const prev = HOST_CHAIN.get(site) ?? Promise.resolve();
  const mine = prev.catch(() => {}).then(async () => {
    const wait = (HOST_LAST.get(site) ?? 0) + delayMs - Date.now();
    if (wait > 0) await sleep(wait, signal);
    HOST_LAST.set(site, Date.now());
  });
  HOST_CHAIN.set(site, mine.catch(() => {}));
  return mine;
}

// ---- per-run policy state ----------------------------------------------------
export class Policy {
  constructor({ userAgent, minDelayMs = MIN_DELAY_MS, pageCap = PAGE_CAP, blocklist = loadBlocklist(), allowedSites = null, fetchImpl = fetch, allowPrivateNetwork = false, signal = null } = {}) {
    this.signal = signal;                                      // aborts a wait (Stop) instead of sleeping it out
    this.userAgent = userAgent;
    this.minDelayMs = minDelayMs;
    this.pageCap = pageCap;
    this.blocklist = blocklist;
    this.allowedSites = allowedSites;
    this.allowPrivateNetwork = allowPrivateNetwork || process.env.CAR_TOGRAPHER_TEST_ALLOW_LOCAL === "1";   // Set of sites (scan mode) or null (discovery: any site, still polite)
    this.fetch = fetchImpl;
    this.robots = new Map(); this.lastLoad = new Map(); this.pages = new Map(); this.blocked = new Map();
  }

  async robotsFor(origin) {
    if (this.robots.has(origin)) return this.robots.get(origin);
    const DENY_ALL = [[{ allow: false, path: "/" }]];
    let parsed = { sets: [], crawlDelay: null };
    try {
      // follow redirects by hand (max 5), checking every hop like a page load
      let target = origin + "/robots.txt", res = null;
      for (let hop = 0; hop < 6; hop++) {
        const v = this.verdict(target, { mainFrame: false }) ?? (!this.allowPrivateNetwork && await resolvesPrivate(new URL(target).hostname) ? { reason: "resolves to a private network address" } : null);
        if (v) { this.robots.set(origin, { sets: DENY_ALL, crawlDelay: null, blocked: `robots.txt redirected to a refused host (${v.reason})` }); return this.robots.get(origin); }
        res = await this.fetch(target, { headers: { "user-agent": this.userAgent }, redirect: "manual", signal: AbortSignal.timeout(15000) });
        const loc = res.status >= 300 && res.status < 400 && res.headers.get("location");
        if (!loc) break;
        target = new URL(loc, target).href;
        if (hop === 5) throw new Error("too many redirects");
      }
      const body = res.ok ? await res.text() : "";
      if ([401, 403, 407, 429].includes(res.status)) parsed = { sets: DENY_ALL, crawlDelay: null, blocked: `robots.txt answered ${res.status}` };
      else if (res.ok && (/<html|<!doctype/i.test(body.slice(0, 500)) && BLOCK_TEXT_ANY.test(body.slice(0, 20000))))
        parsed = { sets: DENY_ALL, crawlDelay: null, blocked: "bot challenge on robots.txt" };
      else if (res.ok) parsed = parseRobots(body);
      else if (res.status >= 500) parsed = { sets: DENY_ALL, crawlDelay: null };   // RFC 9309: unreachable -> disallow
      // 404 / 410 and other 4xx: no robots.txt, so no rules
    } catch { parsed = { sets: DENY_ALL, crawlDelay: null, error: true }; }
    this.robots.set(origin, parsed);
    return parsed;
  }

  /**
   * The one host check, used for the requested URL AND for every request the browser makes (each redirect hop,
   * frames, the final URL). Returns null if allowed, or { reason, kind }. Navigations of the main frame must also
   * stay on the allowed sites (scan mode); subresources (CDNs, images) only have to pass the deny lists.
   */
  verdict(url, { mainFrame = true } = {}) {
    let u;
    try { u = new URL(url); } catch { return { reason: "not a valid URL", kind: "scheme" }; }
    if (!/^https?:$/.test(u.protocol)) return mainFrame ? { reason: "only http(s) pages", kind: "scheme" } : null;
    const site = siteOf(url);
    if (!this.allowPrivateNetwork && isPrivateHost(u.hostname)) return { reason: `${u.hostname} is on a private or local network; Car-tographer only reads public websites`, kind: "private" };
    if (isBlocklisted(url, [])) return { reason: `${site} is on Car-tographer's built-in list of sites it never visits (their terms or robots.txt say no)`, kind: "denylist" };
    if (isOptedOut(url)) return { reason: `${site} asked Car-tographer never to visit it (directory/optout.json)`, kind: "optout" };
    if (isProxyHost(url)) return { reason: `${site} is a proxy, cache, translation or reader service; Car-tographer only reads sites directly`, kind: "proxy" };
    if (isBlocklisted(url, this.blocklist)) return { reason: `${site} is on your blocklist (config/blocklist.txt)`, kind: "user" };
    if (mainFrame && this.allowedSites && ![...this.allowedSites].some((s) => hostMatches(site, s)))
      return { reason: `${site} is not one of your dealers' sites; only open pages on the dealer's own site`, kind: "offsite" };
    return null;
  }

  /** Call before loading url. Returns { ok: true } after waiting the required delay, or { ok: false, reason }. */
  async beforeLoad(url) {
    const v = this.verdict(url);
    if (v) return { ok: false, reason: v.reason, ...(v.kind === "offsite" || v.kind === "scheme" ? {} : { blocked: true }) };
    if (!this.allowPrivateNetwork && await resolvesPrivate(new URL(url).hostname))
      return { ok: false, blocked: true, reason: `${new URL(url).hostname} resolves to a private or local network address; Car-tographer only reads public websites` };
    const u = new URL(url);
    const site = siteOf(url);
    if (this.blocked.has(site)) return { ok: false, reason: `site already marked blocked (${this.blocked.get(site)}); do not retry`, blocked: true };
    const n = this.pages.get(site) ?? 0;
    if (n >= this.pageCap) return { ok: false, reason: `page cap reached (${this.pageCap} pages on ${site}); record what you have` };
    const robots = await this.robotsFor(u.origin);
    if (robots.blocked) { this.blocked.set(site, robots.blocked); return { ok: false, blocked: true, reason: `${robots.blocked}: record this dealer as BLOCKED and move on (no retry)` }; }
    if (!robotsAllows(robots, u.pathname + u.search)) return { ok: false, reason: `robots.txt disallows ${u.pathname}`, robots: true };
    // a site asking for very slow crawling is skipped, not waited out for minutes per page
    if ((robots.crawlDelay ?? 0) > MAX_CRAWL_DELAY_S) {
      const why = `asks for very slow crawling (Crawl-delay ${robots.crawlDelay} s); check by hand`;
      this.blocked.set(site, why);
      return { ok: false, blocked: true, reason: `${why}: record this dealer as BLOCKED and move on (no retry)` };
    }
    const delay = Math.max(this.minDelayMs, (robots.crawlDelay ?? 0) * 1000);
    this.pages.set(site, n + 1);                               // counted before the wait: concurrent calls can't overshoot the cap
    try { await hostTurn(site, delay, this.signal); }
    catch { this.pages.set(site, (this.pages.get(site) ?? 1) - 1); return { ok: false, reason: "stopped" }; }
    this.lastLoad.set(site, Date.now());
    return { ok: true };
  }

  /** Call after a load. Returns a block reason or null; a block marks the whole site. */
  afterLoad(url, { status, title = "", text = "", hasCaptchaFrame = false, hasPasswordField = false }) {
    let reason = null;
    if (BLOCK_STATUS.has(status)) reason = `HTTP ${status}`;
    else if (hasCaptchaFrame) reason = "CAPTCHA";
    else if (BLOCK_TITLE.test(title.trim())) reason = `challenge page ("${title.trim().slice(0, 60)}")`;
    else if (BLOCK_TEXT.test(text.slice(0, 5000))) reason = "bot check / access denied text";
    else if (hasPasswordField && text.length < 3000) reason = "login wall";
    if (reason) this.blocked.set(siteOf(url), reason);
    return reason;
  }
}
