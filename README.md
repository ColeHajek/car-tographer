
# Car-tographer

**Maps car deals by true cost.** Tell it what you want in plain English. AI agents read local dealers' offers, fine print included, and rank every lease or purchase by what you'd actually pay each month.

**[▶ Try the live demo](https://REPO_OWNER.github.io/car-tographer/)** · [How it works](#how-it-works) · [Quick start](#quick-start) · [Architecture](docs/ARCHITECTURE.md) · [Responsible use](docs/RESPONSIBLE_USE.md)

> **Status: early, working prototype.** Tested on real dealer websites in small runs of a few dealers at a time. Expect rough edges, and always confirm numbers with the dealer.

![Demo: a guided search, agents reading dealer sites on a live map, then results ranked by true monthly cost](docs/media/demo.gif)

- **Ranks by what you'd actually pay.** Money down, taxes, fees, registration and mileage penalties are folded into one comparable monthly number, and the catches are spelled out in plain English.
- **Shows its work.** A live map and agent log show every dealer being read, and every offer links back to its source.
- **Runs on your machine, with your AI.** It uses your own Claude plan through Claude Code (other providers are planned). The hosted demo replays example searches: three simulated ones (fictional dealers and prices) and one built from real advertised numbers with every dealer anonymized.

| Describe what you want | Watch the agents work | Compare by true cost |
|---|---|---|
| ![Guided search](docs/media/search.jpg) | ![Live run with map and agent log](docs/media/live-run.jpg) | ![Results ranked by true monthly cost](docs/media/results.jpg) |

---

## Why I built this

A car ad says "$199/mo". Then the fine print adds money due at signing, an acquisition fee, a doc fee, sales tax, registration, a mileage cap and sometimes a loyalty requirement. Working out the real monthly cost means reading dozens of dealer sites one by one.

Dealers and lenders do this math every day. Most shoppers do it once every few years, by hand, under time pressure. That **information asymmetry** makes the market worse for everyone: when it's hard to compare honestly, the honest offer doesn't win. I wanted a tool that does the tedious reading and the math, shows its work, and lets the shopper decide.

The demo includes a search built from **real December 2026 California lease numbers, with every dealer anonymized**. Across its 658 offers, the true monthly cost ran **$103–$423 above the advertised payment, with a median of about $197 a month**.

---

## How it works

1. **A short interview.** You type something loose, like "cheapest Civic or Accord lease near 94103, under $350 all-in". The assistant asks only what changes the answer: miles per year, money down, credit range, and loyalty or other programs. It asks one question at a time, with quick-reply buttons and a summary card you can edit. It never asks for an SSN, income or date of birth.
2. **Agents read dealer sites in parallel.** Dealers come from an open-data directory or from links you paste in. Several agents each take a batch and read the dealers' offer pages in a fresh, signed-out browser at a slow, polite pace, fine print included.
3. **True monthly cost.** Plain, tested code computes the cost; the AI never does the math. It folds in money down, taxes, fees, registration and any mileage penalty, and accounts for the time value of money. That puts a "$199/mo with $4,999 down" ad and a "$279/mo with $0 down" ad on equal footing.
4. **Ranked, with the catches in plain English.** "One car at this price." "Acquisition fee not in the advertised payment." Offers open to anyone rank first; offers with conditions follow unless you qualify.
5. **Ask your AI about the results**, for example "Is the Sport worth $20 more than the LX?"
6. **Add a quote you found elsewhere.** Paste it, upload it, or type the numbers. Car-tographer reads only what you give it and never contacts the source.

**Two search modes.** *Thorough* (the default) has AI agents read each dealer's site page by page, each agent working through its own small batch of dealers. *Fast (beta)* has code pull out the offer text and makes one short model call per dealer. In two small real tests it found 26 of 30, then 18 of 18, of the offers thorough mode found, with every number matching. How much usage it saves depends on the site, so thorough stays the default.

**Scope today:** cars only (lease, new and used), with leases the most polished.

---

## Quick start

You need Google Chrome, [Node.js](https://nodejs.org/) 20 or newer, and a Claude Pro or Max plan (or an Anthropic API key).

1. **Install Claude Code**, following [Anthropic's setup guide](https://code.claude.com/docs/en/setup). Then run `claude` once and **sign in yourself**. Car-tographer never sees your sign-in.
2. **Get the code:**
   ```bash
   git clone https://github.com/REPO_OWNER/car-tographer.git
   cd car-tographer
   (cd engine && npm install)        # uses your installed Chrome; no browser download
   (cd web && npm install && npm run build)
   ```
3. **Try it for free** on demo data, with no AI calls:
   ```bash
   node engine/server --dry-run      # then open http://127.0.0.1:4317
   ```
4. **Run a real search:**
   ```bash
   node engine/bin/car-tographer.mjs # checks setup, starts the local server, opens your browser
   ```

Searches use your own plan's usage. The engine tracks usage as it goes and stops cleanly before your limit (90% by default). To use an API key instead, set `ANTHROPIC_API_KEY` in your own environment; Car-tographer reads it from there and never stores it.

---

## Responsible use

Car-tographer reads public pages the way a careful shopper would, and the rules are **enforced in code**:
- It's read-only: no logins, forms or chats.
- It obeys robots.txt, including rules aimed at AI agents, and stops at the first block or CAPTCHA.
- It loads at most one page every 5 seconds per site.
- It never visits a built-in list of marketplaces and listing sites whose terms forbid automated access.
- Results stay on your computer.

It's built for your own shopping research on the public websites of individual businesses. See [RESPONSIBLE_USE.md](docs/RESPONSIBLE_USE.md).

**Dealerships:** to be removed from the directory or never visited, see [DEALERS.md](docs/DEALERS.md).

---

## Under the hood

The engine is provider-neutral, with tools defined once in JSON Schema. A safety-policy layer sits *below* the model, so a confused or prompt-injected model can't get past it: it checks every request, including redirects and frames. The cost math is deterministic and covered by tests. Read the full write-up, with the diagram, design decisions and known gaps, in **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

```bash
cd engine && npm test                # unit, parser, policy, intake, import and browser tests (offline)
```

**Built with** Node.js, Playwright (driving your installed Chrome), Claude Code, Vite, Leaflet and OpenStreetMap.

**Data and credits:** map tiles © OpenStreetMap contributors; the fallback outline map uses US Census Bureau boundaries (public domain) via us-atlas and topojson-client (ISC); dealer directory sources and licenses are in [directory/SOURCES.md](directory/SOURCES.md); fonts are Barlow Semi Condensed (SIL Open Font License).

---

## Disclaimer

Car-tographer is an independent, experimental open-source project. **It is not financial, legal or tax advice.** Every figure is an estimate from advertised offers and may be wrong or out of date, so confirm everything with the dealer in writing. It is not affiliated with Anthropic or with any vehicle manufacturer, dealership or website platform, and trademarks belong to their owners. Demo data is fictional or anonymized. If you run it, you're responsible for following each site's terms and the law. Provided "as is", without warranty. **[Full disclaimer](docs/DISCLAIMER.md)**

## License

[MIT](LICENSE)
