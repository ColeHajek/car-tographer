// Fictional dealer sites that copy the STRUCTURE of common dealer-website platforms (every name and number is
// invented; no real dealer's text is used). One local server; the Host header picks the site:
//   widget.test  - a specials list rendered by a web component (open shadow root) plus a same-origin iframe; the
//                  light DOM holds only the disclaimer (page text showed nothing on real sites with this layout)
//   nolease.test - a dealer with NO lease offers: nav menus with lease words, sale-price inventory tiles with
//                  payment estimates, a 0% APR finance offer (must give NO_OFFERS, no agent)
//   banner.test  - banner-image offers whose terms are only in a collapsed disclaimer under each image; also a 0% APR
//                  banner and a "no payments for 90 days" banner (not leases)
//   xwidget.test - the specials list in a CROSS-ORIGIN frame (vendor.test, whose robots.txt allows it: read as text);
//                  a visible page-level fee sentence (doc fee + electronic filing fee excluded from every price)
//   xwidget2.test - the same, but the frame host (vendor-deny.test) disallows everything in robots.txt: its text is
//                  NOT read and it is never photographed (emptied first); the dealer is marked "check by hand"
//   anymix.test  - one specials page with a lease card, a new-car sale-price card and a used-car card (mode "any")
//   eproc.test   - per-model offer pages (/incentives/<make>-<model>-lease-deals-...?md=N), each card printed twice,
//                  two trims with identical numbers
import http from "node:http";

const html = (title, body, head = "") => `<!doctype html><html><head><title>${title}</title>${head}</head><body>${body}</body></html>`;

// ---- widget.test: web-component specials list
const widgetCards = [
  ["2026 Honda Civic LX", 172, 24, "2,999", 285, 36, "0"],
  ["2027 Honda Civic Sport", 248, 24, "2,999", 342, 36, "0"],
  ["2026 Honda CR-V LX", 240, 24, "2,999", 353, 36, "0"],
];
const widgetScript = `
customElements.define("specials-list", class extends HTMLElement {
  connectedCallback() {
    const root = this.attachShadow({ mode: "open" });
    const cards = ${JSON.stringify(widgetCards)};
    root.innerHTML = '<style>.card{border:1px solid #ccc;margin:8px;padding:8px}</style><div class="count">' + (cards.length * 2) + ' Offers Available</div>' +
      cards.map(([name, a, at, ad, b, bt, bd]) => '<div class="card"><h3>' + name + '</h3>' +
        '<div class="offer"><span class="badge">LEASE</span><b>$' + a + '</b> mo. <span>' + at + ' mos. | $' + ad + ' due at signing</span></div>' +
        '<div class="offer"><span class="badge">LEASE</span><b>$' + b + '</b> mo. <span>' + bt + ' mos. | $' + bd + ' due at signing</span></div>' +
        '<button>Get Offer</button><button>Vehicle Details</button></div>').join("") + '<a href="/lease-terms.htm">Lease terms</a>';
  }
});`;
const WIDGET = {
  "/": html("Brookfern Honda (fictional)", `<nav><a href="/specials/new.htm">New Specials</a></nav><p>A fictional dealer.</p>`),
  "/specials/new.htm": html("New Specials | Brookfern Honda", `<h1>Lowest Lease Specials</h1><specials-list></specials-list>
    <iframe src="/frame-offers" width="600" height="300"></iframe>
    <p class="legal">All offers plus tax, title and license, on approved credit. See dealer for details. Fictional disclaimer text.</p>
    <script>${widgetScript}</script>`),
  "/frame-offers": html("frame", `<div class="card"><h3>2026 Honda Accord LX</h3><p><b>LEASE</b> $219 mo. 36 mos. | $3,499 due at signing. 10,000 miles per year.</p></div>`),
};

// ---- nolease.test: no lease offers at all
const invTile = (name, sale, est) => `<div class="vehicle-card"><h3>${name}</h3><p>Sale Price $${sale}</p><p>Est. payment $${est}/mo with approved credit</p><a href="#">Check availability</a></div>`;
const NOLEASE = {
  "/": html("Kettlerock Ford (fictional)", `<nav><a href="/new-car-specials.html">New Car Specials</a> <a href="/lease-specials.html">Lease Specials</a>
    <a href="/buying-vs-leasing.html">Buying vs. Leasing</a></nav><p>Lease or buy your next Ford with us. A fictional dealer.</p>`),
  "/new-car-specials.html": html("New Car Specials | Kettlerock Ford", `<nav>Lease | Finance | Buy</nav>
    ${invTile("New 2026 Ford Escape Active", "29,880", 389)}${invTile("New 2026 Ford Escape ST-Line", "32,410", 421)}${invTile("New 2026 Ford Bronco Sport Big Bend", "31,995", 412)}
    <div class="offer"><h3>2026 Ford Escape</h3><p>0% APR financing for 60 months, $16.67 per month per $1,000 financed. Not available with lease offers. Fictional offer.</p></div>`),
  "/lease-specials.html": html("Lease Specials | Kettlerock Ford", `<p>There are no lease specials this month. Ask us about leasing. A fictional page.</p>`),
  "/buying-vs-leasing.html": html("Buying vs Leasing", `<p>Leasing means lower monthly payments. A fictional article.</p>`),
};

// ---- banner.test: banner-image offers, terms only in collapsed disclaimers
const banner = (alt, disc) => `<div class="offer-banner"><img alt="${alt}" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="600" height="200">
  <button class="toggle">See disclaimer</button><div class="disclaimer" style="display:none">${disc}</div></div>`;
const BANNER = {
  "/": html("Ravelmoor Toyota (fictional)", `<nav><a href="/new-specials/">New Specials</a></nav><p>A fictional dealer.</p>`),
  "/new-specials/": html("New Specials | Ravelmoor Toyota", `<h1>New Vehicle Specials</h1>
    ${banner("Lease a new 2027 Toyota Camry", "Lease a 2027 Camry LE (model 2559) for $199 per month for 36 months with $7,239 due at signing. 12,000 miles per year. $0 security deposit. Excludes a $799 dealer doc fee. Offer expires 1/4/2027. Fictional offer.")}
    ${banner("0% APR on the 2027 Toyota RAV4", "0% APR financing for 60 months on a new 2027 RAV4 LE, $16.67 per month per $1,000 financed. Not available with lease offers. Fictional offer.")}
    ${banner("No payments for 90 days on a 2027 Toyota Camry", "No payments for 90 days on a new 2027 Camry when you finance with approved credit, from $25,000. Not compatible with lease. Fictional offer.")}`),
};

// ---- eproc.test: per-model offer pages, each card twice
const eCard = (name, mo, das, extra = "") => `<div class="incentive-card"><h4>${name}</h4><p>Lease for $${mo}/mo for 36 months. $${das} due at signing. 10,000 miles per year.</p>${extra}</div>`;
const eModelPage = (model, cards) => html(`${model} Lease Deals | Pinewhistle Honda`, `<section class="top">${cards.map(([n, m, d]) => eCard(n, m, d)).join("")}</section>
  <section class="all">${cards.map(([n, m, d]) => eCard(n, m, d, "<p>Offer details and disclosures available at the dealership.</p>")).join("")}</section>`);
const OTHER = ["pilot", "odyssey", "hr-v", "cr-v", "passport", "ridgeline"];
const EPROC = {
  "/": html("Pinewhistle Honda (fictional)", `<nav><a href="/incentives/">Incentives</a>
    ${OTHER.map((m, i) => `<a href="/incentives/honda-${m}-lease-deals-finance-offers-pinewhistle/?md=${20 + i}">See All Offers</a>`).join(" ")}
    <a href="/incentives/honda-civic-lease-deals-finance-offers-pinewhistle/?md=11">See All Offers</a>
    <a href="/incentives/honda-accord-lease-deals-finance-offers-pinewhistle/?md=12">See All Offers</a></nav><p>A fictional dealer.</p>`),
  "/incentives/": html("Incentives | Pinewhistle Honda", `<p>Choose a model to see its offers. A fictional page.</p>`),
  "/incentives/honda-civic-lease-deals-finance-offers-pinewhistle/": eModelPage("Civic", [["2026 Honda Civic Sport AWD", 289, "3,999"], ["2026 Honda Civic EX FWD", 289, "3,999"], ["2026 Honda Civic LX", 259, "3,999"]]),
  "/incentives/honda-accord-lease-deals-finance-offers-pinewhistle/": eModelPage("Accord", [["2026 Honda Accord SE", 319, "3,999"]]),
  ...Object.fromEntries(OTHER.map((m) => [`/incentives/honda-${m}-lease-deals-finance-offers-pinewhistle/`, eModelPage(m, [[`2026 Honda ${m} EX`, 399, "3,999"]])])),
};

// ---- xwidget.test + vendor.test: cross-origin specials frame (the page builds the frame URL from its own port)
const XWIDGET = {
  "/": html("Lindencroft Mazda (fictional)", `<nav><a href="/new-vehicle-specials.html">New Vehicle Specials</a></nav><p>A fictional dealer.</p>`),
  "/new-vehicle-specials.html": (port) => html("New Vehicle Specials | Lindencroft Mazda", `<h1>Current Specials</h1>
    <iframe src="http://vendor.test:${port}/list?mode=specials_iframe" width="1000" height="700" style="border:0"></iframe>
    <p class="legal">Prices exclude tax, title and license. All prices exclude a $999.00 dealer doc fee and a $399.87 electronic filing fee. Fictional disclaimer.</p>`),
};
const XWIDGET2 = { "/": XWIDGET["/"], "/new-vehicle-specials.html": (port) => XWIDGET["/new-vehicle-specials.html"](port).replace("vendor.test", "vendor-deny.test") };
// the card structure of a real specials widget: two lease options and an APR finance option per vehicle (the finance
// payment "$511 / mo." must NOT count as a lease payment), then many other models: the list is taller than the frame
const vCard = ([n, a, at, ad, b, bt, fin]) => `<div class="offer-card" style="border:1px solid #999;margin:10px;padding:10px;font:18px sans-serif">
  <h3>New ${n}</h3><div><span>LEASE</span> <b>$${a} mo.</b> <a href="#">Vehicle Details</a> <span>${at} mos.</span> <span>$${ad} due at signing</span> <span>$0 security deposit</span> <span>Lowest Monthly Payment</span> <button>Get Offer</button></div>
  <div><span>LEASE</span> <b>$${b} mo.</b> <a href="#">Vehicle Details</a> <span>${bt} mos.</span> <span>$0 due at signing</span> <span>$0 Down Lease Special</span> <button>Get Offer</button></div>
  <div><span>2.9% APR</span> <span>48 mos.</span> <span>$0 down payment</span> <b>$${fin} / mo.</b> <span>Low APR Finance Special</span> <button>Get Offer</button></div></div>`;
export const VENDOR_CARDS = [["2026 Mazda CX-5 2.5 S", 219, 36, "8,117", 381, 36, 511], ["2026 Mazda CX-30 2.5 S", 166, 33, "8,764", 434, 36, 549],
  ...["MX-5 Sport", "CX-50 Select", "CX-70 Turbo", "CX-90 Select", "Mazda3 Select", "CX-50 Hybrid", "CX-90 PHEV", "Mazda3 Hatch", "CX-70 PHEV", "MX-5 RF"]
    .map((m, i) => [`2027 Mazda ${m}`, 300 + i * 10, 36, "2,999", 400 + i * 10, 36, 600 + i * 10])];
const VENDOR = { "/list": html("specials", VENDOR_CARDS.map(vCard).join("")) };

// ---- anymix.test: lease, new and used offers on one page
const ANYMIX = {
  "/": html("Quillmarsh Honda (fictional)", `<nav><a href="/specials/">Specials</a></nav><p>A fictional dealer.</p>`),
  "/specials/": html("Specials | Quillmarsh Honda", `
    <div class="offer"><h3>2027 Honda Civic LX Sedan</h3><p>Lease for $189/mo for 36 months, $3,499 due at signing. 10,000 miles per year. Fictional offer.</p></div>
    <div class="offer"><h3>New 2027 Honda Civic Sport</h3><p>Sale price $27,450. MSRP $28,950. Plus tax, title and license. Fictional offer.</p></div>
    <div class="offer"><h3>Used 2022 Honda Civic EX</h3><p>Sale price $21,990. 31,200 miles. Stock U4410. Plus tax, title and license. Fictional offer.</p></div>
    <div class="offer"><h3>New 2027 Honda Pilot EX-L</h3><p>Sale price $46,300. Fictional offer.</p></div>`),
};

const SITES = { "anymix.test": ANYMIX, "xwidget.test": XWIDGET, "xwidget2.test": XWIDGET2, "vendor.test": VENDOR, "vendor-deny.test": VENDOR, "widget.test": WIDGET, "nolease.test": NOLEASE, "banner.test": BANNER, "eproc.test": EPROC };

/** Start the server. hits: "host/path" in request order. */
export function platformSites() {
  const hits = [];
  const srv = http.createServer((req, res) => {
    const host = String(req.headers["x-host"] ?? req.headers.host).split(":")[0];
    const p = req.url.split("?")[0];
    hits.push(host + req.url);
    if (p === "/robots.txt") { res.writeHead(200, { "content-type": "text/plain" }); return res.end(host === "vendor-deny.test" ? "User-agent: *\nDisallow: /\n" : "User-agent: *\nDisallow: /cart\n"); }
    const page = SITES[host]?.[p];
    const body = typeof page === "function" ? page(String(req.headers.host).split(":")[1]) : page;
    if (!body) { res.writeHead(404); return res.end("nf"); }
    res.writeHead(200, { "content-type": "text/html" }); res.end(body);
  });
  return new Promise((r) => srv.listen(0, "127.0.0.1", () => r({ port: srv.address().port, hits, close: () => srv.close() })));
}
