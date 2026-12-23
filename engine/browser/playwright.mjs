// LLM-neutral browser backend: Playwright driving the user's installed Chrome (channel "chrome") in a fresh,
// temporary, signed-out profile. No clicking, typing or form APIs are exposed at all: the agent can only open a
// page on an allowed site, read its text (including hidden disclaimer text), list its links and take a screenshot.
// Optional dependency: `npm install` in engine/ (playwright-core; no browser download, it uses installed Chrome).
import fs from "node:fs";
import path from "node:path";
import { Policy, UA_SUFFIX, siteOf, resolvesPrivate, robotsAllows } from "./policy.mjs";
import { env } from "../lib/env.mjs";

/**
 * Runs IN THE PAGE (serialized into page.evaluate, so it must not use anything outside itself). Dealer specials
 * widgets often render inside web components (open shadow roots) or same-origin iframes, which document.body.innerText,
 * querySelectorAll and contains() never see. This walks the document, every OPEN shadow root and every same-origin
 * iframe document (closed shadow roots and cross-origin frames stay unreadable, by design: no frame hopping).
 * Returns { roots, text, all(selector), owner(el) }. Read-only: it changes nothing on the page.
 */
export function deepPage() {
  const roots = [], seen = new Set();
  const add = (root) => {
    if (!root || seen.has(root) || roots.length >= 300) return;
    seen.add(root); roots.push(root);
    for (const el of root.querySelectorAll("*")) {
      if (el.shadowRoot) add(el.shadowRoot);
      if (el.tagName === "IFRAME" || el.tagName === "FRAME") {
        let d = null;
        try { d = el.contentDocument; } catch { d = null; }        // cross-origin: null or throws
        if (d && d.body && /^https?:/.test(d.location?.href ?? "")) add(d);
      }
    }
  };
  add(document);
  const SKIP = /^(STYLE|SCRIPT|TEMPLATE|LINK|META|NOSCRIPT)$/;
  // the rendered text of one root: a document's body, or a shadow root's rendered top-level children
  const textOf = (r) => {
    if (r.nodeType === 9) return r.body ? r.body.innerText : "";
    return [...r.children].filter((c) => !SKIP.test(c.tagName)).map((c) => {
      try { if (getComputedStyle(c).display === "none") return ""; } catch { /* detached */ }
      return c.innerText || "";
    }).filter(Boolean).join("\n");
  };
  const text = roots.map(textOf).filter((t) => t.trim()).join("\n");
  const all = (sel) => roots.flatMap((r) => [...r.querySelectorAll(sel)]);
  return { roots, text, all };
}

// launchArgs: extra Chrome flags, for tests only (e.g. --host-resolver-rules to keep redirect tests offline).
export async function createPlaywrightBrowser({ headless = false, allowedSites = null, shotsDir = null, policyOptions = {}, launchArgs = [] } = {}) {
  let pw;
  try { pw = await import("playwright-core"); } catch {
    throw new Error("The browser layer needs playwright-core: run `npm install` in the engine folder (it uses your installed Chrome).");
  }
  const browser = await pw.chromium.launch({ channel: env("BROWSER_CHANNEL") || "chrome", headless, args: launchArgs });
  const probe = await browser.newPage();
  const baseUA = await probe.evaluate(() => navigator.userAgent);
  await probe.close();
  // honest identity: Chrome's own user agent exactly as it reports itself ("HeadlessChrome" when headless), plus our suffix
  const userAgent = `${baseUA} ${UA_SUFFIX}`;
  const context = await browser.newContext({ userAgent, acceptDownloads: false, serviceWorkers: "block", viewport: { width: 1366, height: 900 } });
  const policy = new Policy({ userAgent, allowedSites, ...policyOptions });
  const denied = [];          // { url, reason, kind, nav, mainFrame } for the current open_page call
  const page = await context.newPage();
  context.on("page", (p) => { if (p !== page) p.close().catch(() => {}); });   // no popups / new windows
  // Every request Chrome makes is paused here BEFORE it is sent, via Chrome's own Fetch interception
  // (CDP), not Playwright's route(): route() never sees redirect hops, Fetch does: each 3xx hop, frame navigations
  // (cross-site frames too), scripts, images, XHR. Requests still go out through Chrome's own network stack.
  //   - denied host (built-in denylist, proxy/cache/reader hosts, user blocklist): failed, never sent
  //   - main-frame document leaving the dealer's site (scan mode): failed
  //   - non-GET document request (a form submission): failed
  const cdp = await context.newCDPSession(page);
  let mainFrameId = (await cdp.send("Page.getFrameTree")).frameTree.frame.id;
  cdp.on("Page.frameNavigated", ({ frame }) => { if (!frame.parentId) mainFrameId = frame.id; });
  await cdp.send("Page.enable");
  cdp.on("Fetch.requestPaused", async (e) => {
    const go = () => cdp.send("Fetch.continueRequest", { requestId: e.requestId }).catch(() => {});
    const stop = (d) => { denied.push(d); return cdp.send("Fetch.failRequest", { requestId: e.requestId, errorReason: "BlockedByClient" }).catch(() => {}); };
    try {
      const url = e.request.url;
      const doc = e.resourceType === "Document";
      const mainFrame = doc && e.frameId === mainFrameId;
      if (/^wss?:/i.test(url)) return stop({ url, reason: "WebSockets are not used by a scan", kind: "scheme", nav: false, mainFrame: false });
      if (!/^https?:/i.test(url)) return go();                  // data:, blob: inside the page
      const v = policy.verdict(url, { mainFrame });
      if (v) return stop({ url, reason: v.reason, kind: v.kind, nav: doc, mainFrame });
      // after DNS, for EVERY request (documents, frames, scripts, images, XHR/fetch): a public name that resolves to a
      // private address is refused (DNS rebinding); lookups are cached per host
      if (!policy.allowPrivateNetwork && await resolvesPrivate(new URL(url).hostname)) return stop({ url, reason: "resolves to a private network address", kind: "private", nav: doc, mainFrame });
      if (doc && e.request.method !== "GET") return stop({ url, reason: "form submission (non-GET navigation)", kind: "method", nav: true, mainFrame });
      return go();
    } catch { return stop({ url: e.request?.url ?? "", reason: "interception error", kind: "error", nav: false, mainFrame: false }); }
  });
  await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] });
  page.on("dialog", (d) => d.dismiss().catch(() => {}));
  // WebSockets can bypass request interception: a scan never needs them, so they are disabled in every frame
  await context.addInitScript(() => {
    const NoSocket = function () { throw new DOMException("WebSockets are disabled by Car-tographer", "SecurityError"); };
    try { Object.defineProperty(window, "WebSocket", { value: NoSocket, configurable: false, writable: false }); } catch { /* already locked */ }
  }).catch(() => {});
  let shot = 0;
  let current = null;
  // run fn(deepPage(), arg) in the page; built as one expression so deepPage travels with it (evaluated over CDP,
  // so a page's Content-Security-Policy doesn't apply and nothing is added to the page's globals)
  const inPage = (fn, arg = null) => page.evaluate(`(${fn})((${deepPage})(), ${JSON.stringify(arg)})`);
  // Cross-origin frames (a specials widget served by a vendor): their DOM text may be read ONLY when the frame's
  // document was already loaded by the page AND its origin passes the same checks a page we open would: the request
  // verdict (deny lists, opt-outs, proxies, private network) and that origin's robots.txt (fetched and cached by the
  // policy; blocked or disallowed = not read). No frame URL is ever fetched or opened as a page.
  // Returns { frames: [{ frame, origin }], refused: [{ origin, reason }] } for visible frames (>= 200x120).
  const gatedFrames = async () => {
    const origin = new URL(page.url()).origin, frames = [], refused = [];
    for (const f of page.frames()) {
      const fu = f.url();
      if (f === page.mainFrame() || !/^https?:/.test(fu)) continue;
      const fo = new URL(fu).origin;
      if (fo === origin) continue;                                  // same-origin frames: already in the main read
      const el = await f.frameElement().catch(() => null);
      const box = el && await el.boundingBox().catch(() => null);
      if (!box || box.width < 200 || box.height < 120) continue;    // trackers, chat bubbles, hidden frames
      const v = policy.verdict(fu, { mainFrame: false });
      if (v) { refused.push({ origin: fo, reason: v.reason }); continue; }
      const robots = await policy.robotsFor(fo).catch(() => ({ blocked: "robots.txt unreadable" }));
      if (robots.blocked) { refused.push({ origin: fo, reason: robots.blocked }); continue; }
      const fp = new URL(fu);
      if (!robotsAllows(robots, fp.pathname + fp.search)) { refused.push({ origin: fo, reason: `robots.txt disallows ${fp.pathname}` }); continue; }
      frames.push({ frame: f, origin: fo });
    }
    return { frames, refused };
  };

  // Robots-refused cross-origin frames are emptied (about:blank) and hidden BEFORE anything reads or photographs the
  // page: their content is never read as text and never appears in a screenshot. Run after every load and again
  // before each read, since widgets can load late. Returns the refusals of the current page.
  let refusedFrames = new Map();
  const enforceFrameRobots = async () => {
    if (!current) return [];
    const origin = new URL(page.url()).origin;
    for (const f of page.frames()) {
      const fu = f.url();
      if (f === page.mainFrame() || !/^https?:/.test(fu)) continue;
      const fo = new URL(fu).origin;
      if (fo === origin) continue;
      let reason = policy.verdict(fu, { mainFrame: false })?.reason ?? null;
      if (!reason) {
        const robots = await policy.robotsFor(fo).catch(() => ({ blocked: "robots.txt unreadable" }));
        if (robots.blocked) reason = robots.blocked;
        else { const fp = new URL(fu); if (!robotsAllows(robots, fp.pathname + fp.search)) reason = `robots.txt disallows ${fp.pathname}`; }
      }
      if (!reason) continue;
      const el = await f.frameElement().catch(() => null);
      if (el) await el.evaluate((e) => { e.style.visibility = "hidden"; }).catch(() => {});
      await f.goto("about:blank").catch(() => {});
      if (!refusedFrames.has(fo)) refusedFrames.set(fo, { origin: fo, reason });
    }
    return [...refusedFrames.values()];
  };

  return {
    kind: "playwright",
    policy,
    /** Open a URL. Returns { ok, url, status, title, chars } or { ok:false, blocked?, reason }. */
    async open_page({ url }) {
      const pre = await policy.beforeLoad(url);
      if (!pre.ok) return { ok: false, ...pre };
      denied.length = 0;
      mainFrameId = (await cdp.send("Page.getFrameTree")).frameTree.frame.id;   // fresh: an error page can swap it
      // A main-frame hop that lands on a denied host, or leaves the dealer's site, makes the whole site BLOCKED.
      // If the load failed or ended on Chrome's error page, any refused document request counts as the cause.
      const navDenial = (failed = false) => denied.find((d) => d.mainFrame)
        ?? ((failed || page.url().startsWith("chrome-error:")) ? denied.find((d) => d.nav) : undefined);
      const blockFor = (d) => {
        policy.blocked.set(siteOf(url), `redirected to a refused page (${d.reason})`);
        current = null;
        return { ok: false, blocked: true, reason: `the page redirected to ${d.url.slice(0, 120)}: ${d.reason}. Record this dealer as BLOCKED and move on (no retry).` };
      };
      let res;
      try { res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 }); }
      catch (e) { const d = navDenial(true); if (d) return blockFor(d); return { ok: false, reason: `load failed: ${e.message.split("\n")[0]}` }; }
      if (navDenial()) return blockFor(navDenial());
      await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
      const info = await page.evaluate(() => ({
        title: document.title, text: document.body ? document.body.innerText : "",
        hasCaptchaFrame: !!document.querySelector('iframe[src*="captcha"], iframe[src*="challenges.cloudflare"], .g-recaptcha, .h-captcha, #cf-challenge-running'),
        hasPasswordField: !!document.querySelector('input[type="password"]'),
      }));
      if (navDenial()) return blockFor(navDenial());            // a script redirect after load
      if (page.url().startsWith("chrome-error:")) return { ok: false, reason: "the page failed to load" };
      const status = res ? res.status() : 0;
      const finalUrl = page.url();
      // Final host and every frame, checked with the same verdict (label-boundary matching, deny lists, own site).
      const fv = policy.verdict(finalUrl, { mainFrame: true });
      if (fv) return blockFor({ url: finalUrl, reason: fv.reason });
      for (const fr of page.frames()) {
        const fu = fr.url();
        if (fu && /^https?:/.test(fu) && policy.verdict(fu, { mainFrame: false })) { await fr.goto("about:blank").catch(() => {}); }
      }
      const blocked = policy.afterLoad(finalUrl, { status, ...info });
      current = finalUrl;
      refusedFrames = new Map();
      const robotsRefused = blocked ? [] : await enforceFrameRobots();
      if (blocked) return { ok: false, blocked: true, reason: `${blocked}: record this dealer as BLOCKED and move on (no retry)`, url: finalUrl };
      const frames_refused = denied.filter((d) => d.nav && !d.mainFrame).length;
      return { ok: true, url: finalUrl, status, title: info.title, chars: info.text.length, ...(frames_refused ? { frames_refused } : {}),
        ...(robotsRefused.length ? { frames_robots_refused: robotsRefused, note: "Part of this page is a widget whose robots.txt disallows reading; it was not read. If the offers are in it, record that the dealer must be checked by hand." } : {}) };
    },
    /**
     * Code-only (never a model tool): the offer-like content of the current page for the efficient scan.
     * blocks: innermost elements with a $ amount AND payment words (an offer card), 80-3000 chars, de-duplicated;
     * jsonld: schema.org JSON-LD that mentions offers/vehicles/prices; disclaimers: hidden text with $ or lease words.
     */
    async extract_offer_content({ scroll = true } = {}) {
      if (!current) return { ok: false, reason: "open a page first" };
      await enforceFrameRobots();
      // Let JS-rendered and lazy-loaded tiles appear: settle, scroll down the page in steps (any requests this triggers
      // go through the same CDP policy checks; it is not a new page load), then back to the top.
      if (scroll) {
        await page.waitForLoadState("networkidle", { timeout: 6000 }).catch(() => {});
        for (let i = 0; i < 8; i++) {
          const more = await page.evaluate(() => { window.scrollBy(0, window.innerHeight * 0.9); return window.scrollY + window.innerHeight < document.body.scrollHeight - 5; }).catch(() => false);
          await page.waitForTimeout(400);
          if (!more) break;
        }
        await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {});
        await page.waitForTimeout(800);
        await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
      }
      const EXTRACT = (D) => {
        const PRICE = /\$\s?\d[\d,]*(\.\d+)?/;
        const PAY = /(\/\s?mo\b|\bmo\.|per month|a month|\bmonthly\b|\blease\b|due at signing|down payment|\bapr\b|\bmsrp\b|sale price|\bmonths\b|financ)/i;
        const norm = (t) => t.replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
        // only RENDERED elements can be offer cards (innerText of a display:none element falls back to all its text)
        const view = (el) => el.ownerDocument.defaultView || window;
        const shown = (el) => el.getClientRects().length > 0 && view(el).getComputedStyle(el).visibility !== "hidden";
        const HIDDEN = "[hidden], [aria-hidden='true'], .modal, .disclaimer, [class*='disclaimer'], [id*='disclaimer'], details, [style*='display: none'], [style*='display:none']";
        const cand = [];
        // every root: the page, open shadow roots (web-component specials lists), same-origin iframes
        for (const el of D.all("article, li, section, div, td, p, a")) {
          if (!shown(el)) continue;
          const t = norm(el.innerText || "");
          if (t.length < 80 || t.length > 3000 || !PRICE.test(t) || !PAY.test(t)) continue;
          cand.push({ el, t });
        }
        // keep the innermost qualifying elements (an offer card, not the whole page), each with the hidden fine
        // print inside it (collapsed disclaimers), so every disclaimer stays next to its own offer
        let keep = cand.filter((c) => !cand.some((d) => d !== c && c.el.contains(d.el)));
        const seen = new Set(), blocks = [];
        // grow each block to its card: the largest ancestor that holds no other offer and stays under 2,500 characters
        // (so the heading with the model name and the card's hidden fine print come along). Growth stops at the top of
        // its own root (a shadow root or a frame's body): a host's innerText doesn't include its shadow content.
        // A card can hold several price boxes (lease, sale price, fee table): those merge into one block as long as the
        // ancestor names at most ONE vehicle ("2027 Honda Civic LX ..."); two vehicle headings = two cards, stop.
        const HEAD = /\b(19|20)\d{2}\s+(?:[A-Z][\w-]*\s+){1,4}/g;
        const heads = (t) => (t.match(HEAD) || []).length;
        for (const k of keep) {
          let el = k.el;
          for (let p = el.parentElement; p && p !== el.ownerDocument.body; p = p.parentElement) {
            const pt = norm(p.innerText || "");
            if (pt.length > 2500) break;
            const others = keep.some((o) => o !== k && p.contains(o.el) && !o.el.contains(k.el));
            if (others && heads(pt) > 1) break;          // another vehicle's card is inside: stop
            el = p;
            if (heads(pt) === 1 && others) break;        // this card's own boxes are merged; stop at the card
          }
          if (el !== k.el) { k.el = el; k.t = norm(el.innerText || ""); }
        }
        // several boxes of one card grew to the same element: keep it once; drop blocks nested inside another block
        for (const k of keep) k.dup = keep.some((o) => o !== k && o.el !== k.el && o.el.contains(k.el));
        const uniq = new Map();
        for (const k of keep) if (!k.dup && !uniq.has(k.el)) uniq.set(k.el, k);
        keep.length = 0; keep.push(...uniq.values());
        for (const k of keep) {
          const hid = [...k.el.querySelectorAll(HIDDEN)].map((h) => norm(h.textContent || "")).filter((x) => x.length > 20 && !k.t.includes(x.slice(0, 30)));
          // banner offers (Dealer Inspire and others) carry the vehicle name, sometimes the payment, only in the image
          const alts = [...new Set([...k.el.querySelectorAll("img[alt]")].map((i) => norm(i.alt || "")).filter((a) => a.length >= 12 && !k.t.includes(a)))];
          let text = k.t;
          if (alts.length) text += `\nimage text: ${alts.join(" | ").slice(0, 600)}`;
          if (hid.length) text += `\ndetails: ${[...new Set(hid)].join(" ").slice(0, 1500)}`;
          if (!seen.has(text)) { seen.add(text); blocks.push(text); }
        }
        const jsonld = D.all('script[type="application/ld+json"]').map((x) => (x.textContent || "").trim())
          .filter((t) => /offer|vehicle|"car"|product|price/i.test(t)).map((t) => t.slice(0, 6000));
        const vis = D.text;
        const disclaimers = [];
        for (const el of D.all(HIDDEN)) {
          const t = norm(el.textContent || "");
          if (t.length > 40 && (PRICE.test(t) || /lease|due at signing|acquisition|apr/i.test(t)) && !vis.includes(t.slice(0, 40))) disclaimers.push(t.slice(0, 1500));
        }
        const loose = [...new Set(disclaimers)].filter((t) => !blocks.some((b) => b.includes(t.slice(0, 40))));   // not already attached to a card
        // the dealership's own name: schema.org Organization/AutoDealer, then og:site_name, then the title's brand part
        let dealer_name = null;
        for (const x of document.querySelectorAll('script[type="application/ld+json"]')) {
          try {
            const walk = (o) => { if (!o || typeof o !== "object" || dealer_name) return; if (Array.isArray(o)) return o.forEach(walk);
              const ty = [].concat(o["@type"] || []).join(" ");
              if (/AutoDealer|AutomotiveBusiness|CarDealer|Organization|LocalBusiness/i.test(ty) && typeof o.name === "string" && o.name.trim()) dealer_name = o.name.trim();
              if (o["@graph"]) walk(o["@graph"]); };
            walk(JSON.parse(x.textContent || ""));
          } catch {}
        }
        dealer_name ??= document.querySelector('meta[property="og:site_name"]')?.content?.trim() || null;
        if (!dealer_name) { const parts = document.title.split(/\s[|\u2013\u2014-]\s/).map((x) => x.trim()).filter((x) => x.length >= 3); dealer_name = parts.length > 1 ? parts[parts.length - 1] : null; }
        // page-wide payment/lease mentions (nav menus included): diagnostics only, NOT a fallback trigger
        const lease_signals = (vis.match(/\$\s?\d[\d,]*(\.\d+)?\s*(\/\s?mo|per month|a month)|\blease\b/gi) || []).length;
        // page-level dealer fee sentences ("excludes a $999.00 dealer doc fee and a $399.87 electronic filing fee"),
        // visible or collapsed: they apply to every advertised price but sit in no offer card
        const FEE = /(doc(ument(ation|ary)?)?|processing|filing|admin(istrative)?|prep(aration)?|dealer)\s+(fee|charge)/i;
        const fee_lines = [...new Set([vis, ...D.all(HIDDEN).map((h) => h.textContent || "")].join("\n").split(/(?<=[.;])\s+|\n/)
          .map((x) => x.replace(/\s+/g, " ").trim()).filter((x) => x.length < 400 && /\$\s?\d/.test(x) && FEE.test(x)))].slice(0, 12);
        return { title: document.title, dealer_name, lease_signals, blocks, jsonld, disclaimers: loose, price_signals: (vis.match(/\$\s?\d[\d,]*/g) || []).length,
          roots: D.roots.length, fee_lines };
      };
      const out = await inPage(EXTRACT);
      const gate = await gatedFrames();
      const frames_read = [], frames_refused = [...gate.refused];
      for (const { frame: f, origin: fo } of gate.frames) {
        const x = await f.evaluate(`(${EXTRACT})((${deepPage})(), null)`).catch(() => null);
        if (!x) { frames_refused.push({ origin: fo, reason: "frame not readable" }); continue; }
        frames_read.push({ origin: fo, blocks: x.blocks.length });
        out.blocks.push(...x.blocks.filter((b) => !out.blocks.includes(b)));
        out.disclaimers.push(...x.disclaimers.filter((b) => !out.disclaimers.includes(b)));
        out.jsonld.push(...x.jsonld);
        out.fee_lines = [...new Set([...out.fee_lines, ...x.fee_lines])].slice(0, 12);
      }
      return { ok: true, url: current, ...out, frames_read, frames_refused };
    },
    /** Visible text, then (optionally) hidden text such as collapsed disclaimers. Paged by offset. */
    async get_text({ offset = 0, max_chars = 20000, include_hidden = true }) {
      if (!current) return { ok: false, reason: "open a page first" };
      await enforceFrameRobots();
      let t = await inPage((D, hidden) => {
        const vis = D.text;                                       // page + open shadow roots + same-origin iframes
        if (!hidden) return vis;
        const extra = [];
        for (const el of D.all("[hidden], [aria-hidden='true'], .modal, .disclaimer, [class*='disclaimer'], [id*='disclaimer'], details, [style*='display: none'], [style*='display:none']")) {
          const s = (el.textContent || "").replace(/\s+/g, " ").trim();
          if (s.length > 40 && !vis.includes(s.slice(0, 40))) extra.push(s);
        }
        return vis + (extra.length ? "\n\n[hidden text on the page, e.g. collapsed disclaimers]\n" + [...new Set(extra)].join("\n") : "");
      }, include_hidden);
      // text of cross-origin frames the page already loaded and whose own robots.txt allows reading (see gatedFrames)
      const gate = await gatedFrames();
      for (const { frame: f, origin: fo } of gate.frames) {
        const ft = await f.evaluate(`((D) => D.text)((${deepPage})())`).catch(() => "");
        if (ft.trim()) t += `\n\n[embedded frame from ${fo}]\n${ft}`;
      }
      const max = Math.min(Number(max_chars) || 20000, 40000);
      return { ok: true, url: current, total_chars: t.length, offset, text: t.slice(offset, offset + max), more: offset + max < t.length };
    },
    /** Code-only (never a model tool): the current page's frames, for diagnosis (a specials widget in a cross-origin frame). */
    async list_frames() {
      if (!current) return { ok: false, reason: "open a page first" };
      const origin = new URL(page.url()).origin;
      return { ok: true, url: current, frames: page.frames().filter((f) => f !== page.mainFrame()).map((f) => { const u = f.url(); let o = null; try { o = new URL(u).origin; } catch { /* about:blank */ } return { url: u.slice(0, 200), same_origin: o === origin }; }) };
    },
    /**
     * Code-only (never a model tool): screenshots of the current page's specials WIDGET, for offers drawn as images in
     * a cross-origin frame whose own robots.txt ALLOWS reading. A frame whose robots.txt refuses is emptied and hidden
     * first (enforceFrameRobots), so it is never photographed. This fetches nothing; it only photographs the page. Picks the largest visible cross-origin
     * frame (>= 300x200) and covers the WHOLE list in at most `max` shots (default 8): a frame that scrolls inside
     * itself is scrolled inside (a scroll, never a click or a form); otherwise the page is scrolled down the frame.
     * Returns { ok, frame_url, files: [{ dir, name, mime }], covered } or { ok: false, reason }.
     */
    async widget_shots({ dir: out, prefix = "w", max = 8 } = {}) {
      if (!current || !out) return { ok: false, reason: "open a page first" };
      await enforceFrameRobots();                                  // refused frames are blank and hidden: never photographed
      const origin = new URL(page.url()).origin;
      let best = null;
      for (const f of page.frames()) {
        if (f === page.mainFrame() || f.parentFrame() !== page.mainFrame() || !/^https?:/.test(f.url())) continue;
        if (new URL(f.url()).origin === origin) continue;          // same-origin frames are read as text already
        const el = await f.frameElement().catch(() => null);
        const box = el && await el.boundingBox().catch(() => null);
        if (!box || box.width < 300 || box.height < 200) continue;
        if (!best || box.width * box.height > best.area) best = { f, el, area: box.width * box.height, url: f.url() };
      }
      if (!best) return { ok: false, reason: "no visible cross-origin widget frame" };
      max = Math.max(1, Math.min(8, Number(max) || 8));
      const vh = page.viewportSize()?.height ?? 900;
      const { top, height } = await best.el.evaluate((e) => { const r = e.getBoundingClientRect(); return { top: r.top + window.scrollY, height: r.height }; });
      // inner scroll: the frame's own document is taller than the frame box
      const inner = await best.f.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0)).catch(() => 0);
      const innerScroll = inner > height + 40;
      const visibleH = Math.min(height, vh - 20);                  // the part of the frame one shot shows
      const step = Math.max(200, (innerScroll ? Math.min(height, vh) : visibleH) - 60);
      const total = innerScroll ? inner : height;
      fs.mkdirSync(out, { recursive: true });
      const files = [];
      let y = 0;
      for (let i = 0; i < max && y < total; i++, y += step) {
        if (innerScroll) {
          await page.evaluate((t) => window.scrollTo(0, t), Math.max(0, Math.round(top - 10)));
          await best.f.evaluate((t) => window.scrollTo(0, t), y).catch(() => {});
        } else await page.evaluate((t) => window.scrollTo(0, t), Math.max(0, Math.round(top + y - 10)));
        await page.waitForTimeout(1000);                           // lazy widgets render on scroll
        const box = await best.el.boundingBox().catch(() => null);
        const clip = box ? { x: Math.max(0, box.x), y: Math.max(0, box.y), width: Math.min(box.width, page.viewportSize()?.width ?? 1366), height: Math.max(50, Math.min(box.height, vh - Math.max(0, box.y))) } : undefined;
        const name = `${prefix}_widget_${i + 1}.png`;
        fs.writeFileSync(path.join(out, name), await page.screenshot({ type: "png", ...(clip ? { clip } : {}) }));
        files.push({ dir: out, name, mime: "image/png" });
      }
      await best.f.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
      await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
      return { ok: true, frame_url: best.url.slice(0, 200), files, covered: Math.min(1, (y) / Math.max(1, total)) };
    },
    /** Links on the current page, optionally filtered by a case-insensitive pattern on text or URL. */
    async list_links({ match = "" }) {
      if (!current) return { ok: false, reason: "open a page first" };
      const links = await inPage((D) => D.all("a[href]").map((a) => ({ text: (a.innerText || a.title || "").trim().slice(0, 80), href: a.href })));
      let re = null;
      try { re = match ? new RegExp(match, "i") : null; } catch { re = new RegExp(match.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"); }
      const seen = new Set();
      const out = links.filter((l) => /^https?:/.test(l.href) && (!re || re.test(l.text) || re.test(l.href)) && !seen.has(l.href) && seen.add(l.href));
      return { ok: true, url: current, links: out.slice(0, 150) };
    },
    /** Screenshot of the viewport (or a scroll position) for offers whose prices are images. */
    async screenshot({ scroll_y = 0, full_page = false }) {
      if (!current) return { ok: false, reason: "open a page first" };
      await enforceFrameRobots();                                  // a robots-refused widget is never in a screenshot
      await page.evaluate((y) => window.scrollTo(0, y), Number(scroll_y) || 0);
      const buf = await page.screenshot({ fullPage: !!full_page, type: "png" });
      let file = null;
      if (shotsDir) { fs.mkdirSync(shotsDir, { recursive: true }); file = path.join(shotsDir, `shot_${++shot}.png`); fs.writeFileSync(file, buf); }
      return { ok: true, url: current, image_base64: buf.toString("base64"), mime: "image/png", saved: file && path.basename(file) };
    },
    async close() { await context.close().catch(() => {}); await browser.close().catch(() => {}); },
  };
}
