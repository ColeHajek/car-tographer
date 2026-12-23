// Policy tests for CI: pure Node, no browser, no network.   node engine/test/policy-tests.mjs
// Compiled denylist coverage, label-boundary matching, proxy hosts, redirect hops, private-network guard.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeBatches } from "../lib/store.mjs";
import { Policy, isBlocklisted, isProxyHost, hostMatches, BUILTIN_DENYLIST, PROXY_DENYLIST, isPrivateHost, isPrivateAddress, resolvesPrivate, setResolverForTests } from "../browser/policy.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log("ok -", name); };

await t("hostMatches: exact host or subdomain on label boundaries only", () => {
  assert.ok(hostMatches("zillow.com", "zillow.com") && hostMatches("www.zillow.com", "zillow.com") && hostMatches("a.b.zillow.com", "zillow.com"));
  assert.ok(hostMatches("WWW.ZILLOW.COM.", "zillow.com"), "case and trailing dot");
  for (const h of ["notzillow.com", "zillow.com.evil.example", "zillowcom", "xzillow.com", "zillow.co"]) assert.ok(!hostMatches(h, "zillow.com"), h);
  assert.ok(hostMatches("www.amazon.co.uk", "amazon.*") && hostMatches("amazon.de", "amazon.*"));
  assert.ok(!hostMatches("notamazon.com", "amazon.*") && !hostMatches("amazon.com.evil.example", "amazon.*"));
});

await t("suffix lookalikes are not on the denylist, and not on the dealer's site either", () => {
  for (const u of ["https://notzillow.com/", "https://myzillow.com/", "https://zillow.com.example.net/", "https://carsdotcom.example/"])
    assert.ok(!isBlocklisted(u), u);
  const p = new Policy({ userAgent: "t", blocklist: [], allowedSites: new Set(["fogwren.example"]) });
  assert.equal(p.verdict("https://www.fogwren.example/specials"), null);
  for (const u of ["https://notfogwren.example/", "https://fogwren.example.evil.test/", "https://fogwrenexample.com/"])
    assert.equal(p.verdict(u)?.kind, "offsite", u);
  assert.equal(p.verdict("https://cdn.other.example/x.js", { mainFrame: false }), null, "subresources only need to pass the deny lists");
});

await t("proxy / cache / translation / reader hosts are denied", () => {
  for (const u of ["https://www-zillow-com.translate.goog/", "https://translate.google.com/translate?u=https://www.zillow.com",
    "https://translate.google.co.uk/translate?u=x", "https://web.archive.org/web/2026/https://www.zillow.com/", "https://archive.org/details/x",
    "https://archive.ph/abcd", "https://archive.today/x", "https://r.jina.ai/https://www.zillow.com", "https://12ft.io/https://x",
    "https://webcache.googleusercontent.com/search?q=cache:https://www.zillow.com", "https://cc.bingj.com/cache.aspx?q=x"]) {
    assert.ok(isProxyHost(u), u);
    assert.equal(new Policy({ userAgent: "t", blocklist: [] }).verdict(u, { mainFrame: false })?.kind, "proxy", u);
  }
  assert.ok(!isProxyHost("https://www.fogwren.example/") && !isProxyHost("https://lh3.googleusercontent.com/img.jpg"));
  assert.ok(Object.isFrozen(PROXY_DENYLIST));
});

await t("every never-visit platform (plus CarGurus, Autotrader) is in the COMPILED list", () => {
  const DOMAINS = { "facebook": ["facebook.com", "instagram.com"], "craigslist": ["craigslist.org"], "offerup": ["offerup.com"],
    "ebay": ["ebay.com", "ebay.co.uk"], "hertz": ["hertz.com"], "enterprise": ["enterprise.com"], "kayak": ["kayak.com"],
    "expedia": ["expedia.com", "expedia.co.jp"], "zillow": ["zillow.com"], "trulia": ["trulia.com"], "hotpads": ["hotpads.com"],
    "apartments.com": ["apartments.com", "loopnet.com", "homes.com"], "redfin": ["redfin.com"], "cargurus": ["cargurus.com"],
    "cars.com": ["cars.com"], "carvana": ["carvana.com"], "best buy": ["bestbuy.com"], "autotrader": ["autotrader.com"], "amazon": ["amazon.com", "amazon.co.uk"] };
  for (const list of Object.values(DOMAINS)) for (const d of list) assert.ok(isBlocklisted(`https://www.${d}/`, []), d);
  // Optional cross-check against the (unpublished) legal ratings table: CAR_TOGRAPHER_LEGAL_RATINGS=<path to it>
  const md = process.env.CAR_TOGRAPHER_LEGAL_RATINGS;
  if (!md || !fs.existsSync(md)) return console.log("   (no legal ratings file given; cross-check skipped)");
  const redRows = fs.readFileSync(md, "utf8").split("\n").filter((l) => /^\|\s*\d+[a-z]?\s*\|/.test(l) && /\*\*(Red|Yellow, leaning red)/i.test(l));
  assert.ok(redRows.length >= 10, "found the rating table");
  for (const row of redRows) {
    const name = row.split("|")[2].toLowerCase();
    const keys = Object.keys(DOMAINS).filter((k) => name.includes(k));
    assert.ok(keys.length, `red row has no domain mapping in this test, add it to BUILTIN_DENYLIST and here: ${name.trim()}`);
  }
  assert.ok(Object.isFrozen(BUILTIN_DENYLIST));
});

await t("the user's blocklist only adds; it can never remove a built-in or proxy entry", () => {
  const p = new Policy({ userAgent: "t", blocklist: ["!zillow.com", "-cars.com"] });
  assert.equal(p.verdict("https://www.zillow.com/")?.kind, "denylist");
  assert.equal(p.verdict("https://www.cars.com/")?.kind, "denylist");
  assert.equal(p.verdict("https://web.archive.org/")?.kind, "proxy");
});

await t("robots.txt redirect hops are checked: a redirect to a denied or proxy host is BLOCKED and never fetched", async () => {
  for (const loc of ["https://www.zillow.com/robots.txt", "https://web.archive.org/web/x/robots.txt"]) {
    const asked = [];
    const fetchImpl = async (u) => { asked.push(u); return new Response("", { status: 302, headers: { location: loc } }); };
    const p = new Policy({ userAgent: "t", blocklist: [], minDelayMs: 0, fetchImpl });
    const r = await p.beforeLoad("https://dealer.example/specials");
    assert.equal(r.ok, false); assert.equal(r.blocked, true); assert.match(r.reason, /redirected to a refused host/);
    assert.deepEqual(asked, ["https://dealer.example/robots.txt"], "the denied hop was never requested");
  }
  const ok = new Policy({ userAgent: "t", blocklist: [], minDelayMs: 0, fetchImpl: async (u) => u.endsWith("/robots.txt") && !u.includes("www.")
    ? new Response("", { status: 301, headers: { location: "https://www.dealer.example/robots.txt" } }) : new Response("User-agent: *\nDisallow: /private\n") });
  assert.equal((await ok.beforeLoad("https://dealer.example/specials")).ok, true, "a normal same-site redirect still works");
  assert.equal((await ok.beforeLoad("https://dealer.example/private/x")).ok, false);
});

await t("private-network guard: loopback, RFC 1918, link-local/metadata, CGNAT, IPv6 local, .local/.internal names, odd IPv4 forms", () => {
  const host = (u) => new URL(u).hostname;
  for (const u of ["http://localhost:8080/", "http://foo.localhost/", "http://127.0.0.1/", "http://127.9.9.9/", "http://2130706433/", "http://0x7f.0.0.1/",
    "http://10.1.2.3/", "http://172.16.0.1/", "http://172.31.255.255/", "http://192.168.1.1/", "http://169.254.169.254/latest/meta-data/",
    "http://100.64.0.1/", "http://0.0.0.0/", "http://[::1]/", "http://[fd00::1]/", "http://[fe80::1]/", "http://[::ffff:10.0.0.1]/",
    "http://printer.local/", "http://metadata.google.internal/", "http://router.lan/", "http://nas.home.arpa/"])
    assert.ok(isPrivateHost(host(u)), u);
  for (const u of ["https://8.8.8.8/", "https://172.32.0.1/", "https://dealer.example/", "https://www.localdealer.com/", "https://local-motors.example/"])
    assert.ok(!isPrivateHost(host(u)), u);
  assert.ok(isPrivateAddress("192.168.0.10") && !isPrivateAddress("93.184.216.34"));
  const p = new Policy({ userAgent: "t", blocklist: [] });
  assert.equal(p.verdict("http://192.168.1.1/admin")?.kind, "private");
  assert.equal(p.verdict("http://169.254.169.254/", { mainFrame: false })?.kind, "private", "subresources too");
  assert.equal(new Policy({ userAgent: "t", blocklist: [], allowPrivateNetwork: true }).verdict("http://127.0.0.1:5000/"), null, "explicit test opt-in");
});

await t("private-network guard after DNS: a public-looking name that resolves to a private address is refused before any request", async () => {
  setResolverForTests(async (h) => (h === "rebind.dealer.com" ? [{ address: "10.0.0.5" }] : [{ address: "93.184.216.34" }]));
  assert.equal(await resolvesPrivate("rebind.dealer.com"), true);
  assert.equal(await resolvesPrivate("www.realdealer.com"), false);
  let fetched = 0;
  const p = new Policy({ userAgent: "t", blocklist: [], minDelayMs: 0, fetchImpl: async () => { fetched++; return new Response("", { status: 404 }); } });
  const r = await p.beforeLoad("https://rebind.dealer.com/specials");
  assert.equal(r.ok, false); assert.equal(r.blocked, true); assert.match(r.reason, /private/); assert.equal(fetched, 0);
  assert.equal((await p.beforeLoad("https://www.realdealer.com/specials")).ok, true);
  // a robots.txt redirect hop into the private network is refused too
  const hop = new Policy({ userAgent: "t", blocklist: [], minDelayMs: 0, fetchImpl: async (u) => { fetched++; return new Response("", { status: 302, headers: { location: "http://10.0.0.9/robots.txt" } }); } });
  assert.match((await hop.beforeLoad("https://www.otherdealer.com/")).reason, /refused host|private/);
  setResolverForTests(null);
});

await t("FINAL-ENG I4/I5: one atomic per-host limiter across Policies; same-host dealers share a batch; Crawl-delay over 30 s is skipped; waits are abortable", async () => {
  const fetchImpl = async (u) => new Response(/slow\.example/.test(u) ? "User-agent: *\nCrawl-delay: 60\n" : "User-agent: *\nDisallow:\n", { status: 200 });
  const mk = (o = {}) => new Policy({ userAgent: "t", minDelayMs: 300, fetchImpl, allowPrivateNetwork: true, ...o });
  // three concurrent loads on one host from TWO policies: spaced >= 300 ms apart, never together
  const a = mk(), b = mk();
  const times = [];
  await Promise.all([a, b, a].map(async (p) => { const r = await p.beforeLoad("https://shared.example/x"); assert.ok(r.ok); times.push(Date.now()); }));
  times.sort((x, y) => x - y);
  assert.ok(times[1] - times[0] >= 280 && times[2] - times[1] >= 280, `spacing ${times[1] - times[0]}, ${times[2] - times[1]}`);
  // crawl-delay above the cap: skipped with a clear reason (no 60-second wait)
  const t0 = Date.now(), slow = await mk().beforeLoad("https://slow.example/specials");
  assert.equal(slow.ok, false); assert.match(slow.reason, /asks for very slow crawling \(Crawl-delay 60 s\); check by hand/); assert.ok(Date.now() - t0 < 2000);
  // abortable: a long wait ends at once on Stop
  const ac = new AbortController(), p2 = mk({ minDelayMs: 20000, signal: ac.signal });
  assert.ok((await p2.beforeLoad("https://abort.example/a")).ok);
  const pending = p2.beforeLoad("https://abort.example/b");
  setTimeout(() => ac.abort(), 100);
  const t1 = Date.now(); const r2 = await pending;
  assert.equal(r2.ok, false); assert.ok(Date.now() - t1 < 2000, "the wait was cut short");
  // two pasted URLs on one host land in the same batch
  const ds = [{ id: "d-1", website: "https://same.example/a" }, { id: "d-2", website: "https://www.same.example/b" }, { id: "d-3", website: "https://other.example/" }, { id: "d-4", website: "https://third.example/" }];
  const bs = makeBatches(ds, 4);
  assert.ok(bs.some((x) => x.dealers.map((d) => d.id).sort().join() === "d-1,d-2"), JSON.stringify(bs.map((x) => x.dealers.map((d) => d.id))));
});

await t("FINAL-ENG I8: IPv4-mapped/compatible IPv6 and NAT64 forms of private addresses are private", () => {
  for (const ip of ["[::ffff:7f00:1]", "::7f00:1", "::ffff:127.0.0.1", "::127.0.0.1", "64:ff9b::7f00:1", "64:ff9b::a00:1", "64:ff9b::10.0.0.1", "64:ff9b:1::1", "::ffff:0:a9fe:a9fe"]) assert.equal(isPrivateAddress(ip), true, ip);
  for (const ip of ["64:ff9b::808:808", "::ffff:808:808", "2001:4860::8888"]) assert.equal(isPrivateAddress(ip), false, ip);
});

console.log(`\n${n} policy tests passed`);
