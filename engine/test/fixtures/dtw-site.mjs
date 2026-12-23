// A fictional dealer site shaped like a common dealer-website layout that the efficient scan once misread:
// per-car tiles with several price boxes, a "cash down" figure inside the due-at-signing fine print, credit wording,
// per-model pages full of inventory tiles (sale price only), and the national offers on a separate page with loyalty
// twins. Every name and number here is invented. 16 lease offers in total (EXPECTED below).
import http from "node:http";

const tile = (head, mo, das, down, sale) => `<div class="vehicle-card"><div class="title"><h3>${head}</h3><p>Lifetime Powertrain Limited Warranty included.</p><p>TSRP: $${sale} | Model# Z9</p></div>
  <div class="lease-box"><span>Lease for</span><b>$${mo}/mo.</b><span>plus tax for 36 mos w/$${das} due at signing</span></div>
  <div class="price-box"><span>Sale Price</span><b>$${sale}</b><span>Plus Tax, Title Lic. Prices and Payments Include Dealer Admin Fees.</span></div>
  <table class="fees"><tr><td>Document Processing Charge</td><td>$85</td></tr><tr><td>Electronic Vehicle Registration</td><td>$37</td></tr><tr><td>Total Sale Price</td><td>$${sale}</td></tr></table>
  <a href="#">CHECK AVAILABILITY</a>
  <div class="disclosure" style="display:none">For well-qualified buyers. Lease $${mo}/mo for 36 mos, $${das} due at signing. 10,000 mi/yr. $${down} cash down at signing. $${das} due at signing includes money down, first month's payment and fees. Approved above-average credit required. Offer ends 01/04/2027.</div></div>`;
const inv = (head, sale) => `<div class="vehicle-card"><h3>${head}</h3><p>Sale Price $${sale}. Plus Tax, Title Lic. Prices include dealer admin fees.</p><table><tr><td>Document Processing Charge</td><td>$85</td></tr></table><a href="#">CHECK AVAILABILITY</a></div>`;
const nat = (head, loyMo, mo, das) => `<div class="offer"><h3>${head}</h3>
  <div class="loyalty"><p>Honda Loyalty Lease: $${loyMo}/month for 36 months, $${das} due at signing.</p><p class="small">Loyalty offer: current owners of a 2012 or newer Honda in the household.</p></div>
  <div class="standard"><p>Lease: $${mo}/month for 36 months, $${das} due at signing.</p></div>
  <p class="small">National offer through Honda Financial Services. Expires 01/04/2027.</p></div>`;

const PAGES = {
  "/": `<html><head><title>New Honda Specials | Ashgrove Motors</title><meta property="og:site_name" content="Ashgrove Motors"></head><body><nav>
    <a href="/honda-specials/">Specials</a> <a href="/honda-manager-specials/">Manager Specials</a> <a href="/honda-lease-return/">Honda Lease Return</a>
    <a href="/current-offers/">National Offers</a> <a href="/used-car-specials/">Used Offers</a> <a href="/service-coupons/">Service & Parts Offers</a>
    <a href="/finance/">Finance Department</a> <a href="/honda-civic-sedan-specials/">Civic Sedan Specials</a> <a href="/honda-accord-specials/">Accord Specials</a>
    <a href="/honda-civic-sedan-specials/?model=Civic+Sedan">Civic (filtered)</a></nav><p>A fictional dealer.</p></body></html>`,
  "/honda-specials/": `<html><head><title>Specials | Ashgrove Motors</title></head><body><div class="grid">
    ${tile("New 2027 Honda Civic LX Sedan", 171, "3,999", "3,791", "26,512")}${tile("New 2026 Honda Accord LX", 191, "3,999", "3,771", "29,912")}
    ${tile("New 2027 Honda Civic Hybrid Sport", 221, "3,999", "3,741", "31,212")}${tile("New 2026 Honda Accord Hybrid Sport", 271, "3,999", "3,728", "34,912")}
    ${tile("New 2026 Honda CR-V LX", 301, "3,999", "3,690", "31,550")}</div></body></html>`,
  "/honda-civic-sedan-specials/": `<html><head><title>Civic Sedan Specials | Ashgrove Motors</title></head><body>
    ${tile("New 2027 Honda Civic LX Sedan", 171, "3,999", "3,791", "26,512")}${inv("New 2026 Honda Civic LX CVT", "26,112")}${inv("New 2027 Honda Civic LX CVT", "26,412")}${inv("New 2027 Honda Civic Sport", "28,190")}</body></html>`,
  "/honda-accord-specials/": `<html><head><title>Accord Specials | Ashgrove Motors</title></head><body>
    ${tile("New 2026 Honda Accord LX", 191, "3,999", "3,771", "29,912")}${inv("New 2026 Honda Accord SE", "31,890")}</body></html>`,
  "/honda-manager-specials/": `<html><head><title>Manager Specials | Ashgrove Motors</title></head><body><p>Manager specials change daily. Call for details, a fictional page with no numbers.</p></body></html>`,
  "/current-offers/": `<html><head><title>National Offers | Ashgrove Motors</title></head><body>
    ${nat("2026 Accord LX", 211, 231, "3,999")}${nat("2027 Civic Sedan LX", 221, 231, "4,099")}${nat("2027 Civic Sedan Hybrid Sport", 251, 261, "4,199")}
    ${nat("2027 Civic Hatchback Sport", 241, 251, "4,299")}${nat("2027 Civic Hatchback Hybrid", 291, 301, "4,399")}${nat("2026 Accord Hybrid Sport", 281, 301, "4,399")}</body></html>`,
  "/honda-lease-return/": `<html><body>Lease return info $0/mo nothing here</body></html>`,
  "/used-car-specials/": `<html><body>Used 2021 Civic $19,990</body></html>`,
  "/service-coupons/": `<html><body>Oil change $49</body></html>`,
  "/finance/": `<html><body>Apply for financing</body></html>`,
};

// model, trim-ish, monthly, due at signing (the TOTAL), loyalty
export const EXPECTED = [
  ["Civic", "LX", 171, 3999, false], ["Accord", "LX", 191, 3999, false], ["Civic", "Sport Hybrid", 221, 3999, false], ["Accord", "Sport Hybrid", 271, 3999, false],
  ["Accord", "LX", 211, 3999, true], ["Accord", "LX", 231, 3999, false], ["Civic", "LX", 221, 4099, true], ["Civic", "LX", 231, 4099, false],
  ["Civic", "Sport Hybrid", 251, 4199, true], ["Civic", "Sport Hybrid", 261, 4199, false], ["Civic", "Sport", 241, 4299, true], ["Civic", "Sport", 251, 4299, false],
  ["Civic", "Hybrid", 291, 4399, true], ["Civic", "Hybrid", 301, 4399, false], ["Accord", "Sport Hybrid", 281, 4399, true], ["Accord", "Sport Hybrid", 301, 4399, false],
];

/** Start the site. Every host name the test maps here gets the same pages; hits are logged. */
export function dtwSite() {
  const hits = [];
  const srv = http.createServer((req, res) => {
    const host = String(req.headers["x-host"] ?? req.headers.host).split(":")[0];
    const p = req.url.split("?")[0];
    hits.push(host + p);
    if (p === "/robots.txt") { res.writeHead(200, { "content-type": "text/plain" }); return res.end("User-agent: *\nDisallow: /cart\n"); }
    const body = PAGES[p.endsWith("/") ? p : p + "/"] ?? PAGES[p];
    if (!body) { res.writeHead(404); return res.end("nf"); }
    res.writeHead(200, { "content-type": "text/html" }); res.end(body);
  });
  return new Promise((r) => srv.listen(0, "127.0.0.1", () => r({ port: srv.address().port, hits, close: () => srv.close() })));
}
