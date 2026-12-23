import { REPO_URL } from './config.js';

import { $, S, esc } from './util.js';
import { view } from './shell.js';

/* ---------------- how it works ---------------- */
/* ---------------- Disclaimer (in-app page; never the raw markdown file) ---------------- */
const DISCLAIMER_FALLBACK = `# Disclaimer

**Estimates only; not advice.** Car-tographer is an independent, open-source project. Nothing it shows, including rankings, "true monthly cost" figures and lists of catches, is financial, legal or tax advice. Every figure is an estimate built from advertised offers and assumptions you can change. Confirm the price, fees, taxes, terms and availability in writing with the dealer before you sign anything.

**Results can be wrong or out of date.** Offers are read automatically from dealer websites and can be misread, incomplete or changed since they were read.

**About this demo.** The hosted demo only shows example searches; nothing is fetched live. All dealers and offers in this demo are fictional: dealer names, locations, prices, VINs, phone numbers and ad text are invented (simulated data).

**No affiliation.** Car-tographer is not affiliated with, endorsed by or sponsored by any vehicle manufacturer, dealership or dealer-website provider, or by Anthropic. Makes, models and other trademarks belong to their owners and are used only to identify the vehicles being compared.

**If you run it yourself.** It runs on your computer with your own Claude subscription. You are responsible for how you use it: follow each website's terms of use and robots.txt rules, use it for your own shopping research, and stop using it on any site that blocks it or asks you to stop.

**Provided as is,** without warranty of any kind, under the MIT License.`;
function mdToHtml(md) {
  const inline = (t) =>
    esc(t)
      .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
      .replace(/\*(.+?)\*/g, '<em>$1</em>')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
      .replace(/\[([^\]]+)\]\(([A-Z_]+\.md)\)/g, (m, t, f) =>
        REPO_URL ? `<a href="${esc(REPO_URL)}/blob/main/docs/${f}" target="_blank" rel="noopener noreferrer">${t}</a>` : t,
      )
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  const out = [];
  let list = null;
  const flush = () => {
    if (list) {
      out.push(`<ul>${list.map((x) => `<li>${inline(x)}</li>`).join('')}</ul>`);
      list = null;
    }
  };
  // Line by line: headings, "- " list items (even right after a paragraph line), paragraphs split on blank lines.
  let para = [];
  const endPara = () => {
    if (para.length) {
      out.push(`<p>${inline(para.join(' '))}</p>`);
      para = [];
    }
  };
  for (const raw of md.replace(/\r/g, '').split('\n')) {
    const l = raw.replace(/^>\s?/, '');
    if (/^<!--.*-->$/.test(l.trim()) || /^---+$/.test(l.trim())) continue;
    if (!l.trim()) {
      endPara();
      flush();
      continue;
    }
    const h = l.match(/^(#{1,3})\s+(.*)/);
    if (h) {
      endPara();
      flush();
      out.push(`<h${h[1].length + 1}>${inline(h[2])}</h${h[1].length + 1}>`);
      continue;
    }
    const li = l.match(/^\s*[-*]\s+(.*)/);
    if (li) {
      endPara();
      (list ||= []).push(li[1]);
      continue;
    }
    if (list) flush();
    para.push(l.trim());
  }
  endPara();
  flush();
  return out.join('');
}
async function renderDisclaimer() {
  view.innerHTML = `<div class="eyebrow">Car-tographer</div><div class="disclaimer panel"><div class="panel-b" id="discBody">${mdToHtml(DISCLAIMER_FALLBACK)}</div></div><p style="margin-top:14px"><a class="btn" href="#/search">&larr; Back to Car-tographer</a></p>`;
  try {
    const r = await fetch('./DISCLAIMER.md', { cache: 'no-store' });
    const ct = r.headers.get('content-type') || '';
    if (r.ok && !ct.includes('html')) {
      const md = await r.text();
      if (md.trim() && $('#discBody')) $('#discBody').innerHTML = mdToHtml(md);
    }
  } catch {}
}

function installHTML() {
  return `<section class="panel install" id="install" tabindex="-1" aria-labelledby="installH"><div class="panel-h"><h2 id="installH">Run it on your computer</h2>${REPO_URL ? `<a class="btn sm" href="${esc(REPO_URL)}" target="_blank" rel="noopener noreferrer">View on GitHub</a>` : ''}</div><div class="panel-b">
    <p>You need <b>Node.js 20</b> or newer, <b>Google Chrome</b>, and a <b>Claude Pro or Max</b> subscription you're signed in to (Car-tographer uses your own Claude plan; nothing is sent to us).</p>
    <ol class="install-steps">
      <li><b>Install Claude Code</b> and run <code>claude</code> once to sign in yourself (Car-tographer never sees your sign-in).</li>
      <li>Get the code and install it: <pre><code>git clone ${esc(REPO_URL ? REPO_URL.replace(/\/?$/, '.git') : 'https://github.com/ColeHajek/car-tographer.git')}
cd car-tographer
cd engine
npm install
cd ../web
npm install
npm run build
cd ..</code></pre>One command per line, so it works in any terminal, PowerShell included. The engine uses the Chrome you already have.</li>
      <li>Try it free on demo data (no AI calls): <pre><code>node engine/server --dry-run      # then open http://127.0.0.1:4317</code></pre></li>
      <li>Run a real search: <pre><code>node engine/bin/car-tographer.mjs # checks setup, starts the server, opens your browser</code></pre>Before each search it shows how long it should take and how much of your Claude plan it uses.</li>
    </ol>
    <p class="hint">The full guide and troubleshooting are in the README${REPO_URL ? ` on <a href="${esc(REPO_URL)}" target="_blank" rel="noopener noreferrer">GitHub</a>` : ''}.</p></div></section>`;
}
function renderHow(anchor) {
  view.innerHTML = `<div class="eyebrow">How it works</div><h1>A team of AI agents does the legwork</h1>
  <p class="lede">You run Car-tographer on your own computer with your own Claude plan. Nothing to code. Powered by Claude today (more models coming). The agents only read public dealer pages, slowly and politely, and respect each site's robots.txt rules.</p>
  <div class="pipeline">
    <div class="pipe"><div class="ic">01 · SITES</div><h3>You pick the dealers</h3><p>Paste in the websites of the dealers you want searched. This release has no built-in dealer directory, so it only reads the sites you give it.</p></div>
    <div class="pipe"><div class="ic">02 · READ</div><h3>Read in parallel</h3><p>Several agents each take a dealer, open its specials page and read every offer. When prices are only in images, they read the images.</p></div>
    <div class="pipe"><div class="ic">03 · EXTRACT</div><h3>Pull out the fine print</h3><p>Fees, money down, loyalty rules, one-car-only deals and add-ons are turned into plain-English catches.</p></div>
    <div class="pipe"><div class="ic">04 · COST</div><h3>Work out the true cost</h3><p>Every dollar you would pay is turned into one level monthly payment with the same present value, so all offers are compared fairly.</p></div>
    <div class="pipe"><div class="ic">05 · RANK</div><h3>Rank and explain</h3><p>Offers are ranked cheapest first by true monthly cost, with every catch spelled out and offers with strings attached flagged.</p></div>
  </div>
  <div class="search-grid" style="margin-top:20px">
    <section class="panel"><div class="panel-h"><h2>The true-cost formula, in plain words</h2></div><div class="panel-b">
      <div class="formula"><b>Lease:</b> true monthly = (money due at signing + every monthly payment + sales tax + fees + registration for each year + expected mileage overage), turned into the level monthly payment, paid at the start of each month at 5% a year, that has the same present value. It is not simply the total divided by the months.<br/><br/><b>Buy new or used:</b> true monthly = (price + tax + fees + registration + loan interest), turned the same way into a level monthly payment over 60 months of ownership. (Resale value is not subtracted yet.)</div>
      <p class="muted">Why: a "$199/month" lease with $4,000 due at signing and a $650 fee is really closer to $340/month. Car-tographer shows that number first, so the advertised payment isn't the only number you see.</p></div></section>
    <section class="panel"><div class="panel-h"><h2>Good to know</h2></div><div class="panel-b"><ol class="steps-mini">
      ${!S.api ? `<li><span class="stepnum">i</span><span><b>This site is a demo.</b> It shows simulated example searches; nothing is fetched live. All dealers and offers in this demo are fictional.</span></li>` : S.apiMode === 'dry-run' ? '<li><span class="stepnum">i</span><span><b>Engine dry run.</b> The local engine is running, but it replays fictional demo data instead of reading real sites.</span></li>' : '<li><span class="stepnum">i</span><span><b>Running locally.</b> Searches read real public dealer pages.</span></li>'}
      <li><span class="stepnum">i</span><span><b>Real searches run locally.</b> The reading happens on your computer; nothing is sent to us.</span></li>
      <li><span class="stepnum">i</span><span><b>Always confirm with the dealer.</b> Offers change daily. This is not financial advice.</span></li>
    </ol><p style="margin-top:14px"><a class="btn primary" href="#/search">${S.api ? 'Start a search' : 'Try the demo'} &rarr;</a></p></div></section>
  </div>
  ${installHTML()}`;
  if (anchor === 'install')
    requestAnimationFrame(() => {
      const el = $('#install');
      el?.scrollIntoView({ block: 'start' });
      el?.focus({ preventScroll: true });
    });
}

export { DISCLAIMER_FALLBACK, mdToHtml, renderDisclaimer, installHTML, renderHow };
