# Car-tographer: architecture

How the system is built, what's tested, and what isn't yet. The HTTP API is documented in [API.md](API.md).

## Real-world runs

**In short:** this engine has been tested on real dealer sites in small runs only (up to 3 dealers per search; about 35 searches against real dealer sites during development and testing). The demo's fictional searches are generated (simulated). Its one "real" search is anonymized data from a hand-run collection made before this engine existed.

- **Where the method came from (before this engine).** The approach was first run by hand with Claude agents, outside this engine, on a real lease search: 127 California Honda dealer sites, 8 parallel agents, about 15 minutes, about 830 advertised offers collected. The engine did not run that search, and its directory discovery has never run at that scale.
- **The California demo search** is that data, anonymized (real December 2026 numbers, fictional dealer names). After checks and the exclusions, it keeps 658 offers from 110 dealers. Its true monthly cost runs **$103–$423 above the advertised payment, with a median of about $197**.
- **This engine, end to end.** A real search ran through this engine on 3 Los Angeles-area dealer sites (supplied by URL), with 3 agents in about 2 minutes. It found 30 offers, none of the sites blocked it, and the results matched hand-checked numbers.
- **Cost baseline.** That run used the **thorough** mode (agent sessions, the default): about 1.28M input and 27k output tokens, roughly 425k input tokens per dealer, about 2% of a 5-hour plan window.
- **Fast mode (beta), latest measurement on the same 3 real dealers** (one run, n=1, so treat it as indicative):
  - **Cost:** about **7.6% of thorough mode's input tokens** (97k in / 44k out).
  - **Recall:** it found **87% of thorough mode's offers** (26 of 30), with no agent fallbacks.
  - **Misses:** two hybrid offers at one dealer, and two national offers at another.
  - **History:** the run before the content-cap fix found 53% (16 of 30) with about 6% of the tokens; see "Fast mode: the content-cap fix" below.
  - **Local fixture:** on a fictional dealer built like the failing site, it finds 16 of 16.

## Architecture

```mermaid
flowchart LR
  UI["Web UI (web/)"] -- "POST /api/intake, /api/search" --> S["Local server 127.0.0.1<br/>pipeline.mjs: our orchestrator"]
  S -- "SSE: stage / progress / usage / tool / done" --> UI
  S -- "discovery" --> DIR[("Dealer directory<br/>directory/ (open data)")]
  S -- "efficient scan: code extraction" --> BR
  S -- "complete(): one call per dealer" --> P{{"Provider adapter"}}
  S -- "runAgent(brief, toolset): fallback / agent mode" --> P
  P -- "claude-code: claude -p + MCP stdio" --> MCP["MCP transport"]
  P -- "openai-compatible: in-process tool loop" --> REG
  MCP --> REG["Tool registry<br/>JSON Schema tools"]
  REG --> POL
  POL["Policy engine<br/>robots, delay, cap, block, denylist,<br/>opt-out, private-network guard"] --> BR["Playwright + installed Chrome<br/>fresh signed-out profile, GET only"] --> WEB[("Public dealer pages")]
  BR --> POL
  REG --> ST["Schema validator + store"] --> RUNS[("runs/ (local, git-ignored)")]
  S -- "rank.mjs (deterministic)" --> RES[("results.json")]
  UI -- "POST /api/chat, /api/import" --> S
```

**Run flow:**
1. **Discover.** If the user supplied dealer URLs, those are the dealers. Otherwise the public dealer directory (`directory/`) is filtered by ZIP radius and make in plain code, with no model call. A maker-locator agent is the fallback, and asking the user to paste dealer URLs is the last resort.
2. **Batch** the dealers (`lib/store.makeBatches`, 4 workers by default).
3. **Scan.** Thorough mode (default) uses agent sessions. Fast mode (beta) uses code extraction plus one small-model call per dealer, with agent fallbacks.
4. **Rank**, then write `results.json`.

The server reads plan-usage utilization from the provider stream, projects the run's total after 2 dealers, and stops cleanly at a cap (default 90%), ranking whatever it has.

### Fast mode (beta, `scan_mode: "fast"`)
The default is **thorough** (`scan_mode: "thorough"`): one agent session per batch reads each dealer's pages with the tools. **Fast** is opt-in. The earlier names `agent` and `efficient` are accepted as aliases.
For each dealer:
1. **Code reads the pages** through the same browser and policy engine. It opens the given page and the home page, then up to 6 offer pages found by link text on any page visited so far. Links are scored: national/current offers and lease pages first, then specials, with a bonus for pages naming a searched model. Used, service, parts, finance and lease-return pages are skipped, and so are filtered variants of a page already read. Before extracting, it waits for the page to settle and scrolls it, so lazy-loaded tiles appear. robots.txt is checked in code before any model call.
2. **Code extracts the offer cards.**
   - A card is the rendered element around a price and payment words, grown to include its heading. Several price boxes inside one card (lease, sale price, fee table) merge into one block, as long as the card names only one vehicle. The card's hidden fine print comes along.
   - It also takes schema.org JSON-LD and any remaining hidden disclaimers.
   - Only blocks that mention the searched models are kept.
   - The result is capped at about 8k tokens; raw HTML never reaches the model.
   - The dealer's own name comes from schema.org Organization/AutoDealer data, `og:site_name`, or the page title.
3. **One short `complete()` call** (`prompts/extract.md`; a small model by default, `scan_model`, default Haiku) returns JSON rows. Rows are validated *before* anything is written.
   - If they're rejected, the model gets one repair call with the validator's errors.
   - If monthly payments printed in the searched-model blocks have no row, one coverage call lists them.
   - Rows are written only once accepted, so a later fallback can't duplicate them.
   - Code guards fix two mistakes seen on real pages. A "cash down" figure is never kept as `customer_cash_due`, which is only for credits the customer doesn't pay, so ranking always uses the total due at signing. Credit wording ("well-qualified buyers", "approved credit") is never an eligibility condition.
4. **Exceptions:**
   - A blocked dealer gets a BLOCKED row and no model call.
   - The dealer goes to the **agent path** (one `runAgent` session over the same tools, in an extra batch after the efficient pass) when:
     - extraction finds nothing;
     - the rows still fail validation;
     - the model finds no matching offers although the pages show payment or lease text;
     - more than 30% of the printed payments are still unread.
   - `scan_mode: "agent"` uses the agent path for every dealer.
5. **Fast mode: the content-cap fix (2026-12-22).**
   - **What went wrong:** on an earlier real run (53% recall), all three dealers' extracted content hit the about-8k-token cap. Sections are packed in page order, so inventory tiles from the specials and per-model pages (sale price only, but naming the searched models) filled the cap. The national-offers page was read but cut off before it reached the model: all 14 missed offers were its loyalty/non-loyalty pairs.
   - **The fix:** lease searches now drop blocks with no monthly payment or lease wording.
   - **Result:** the next real run reached 87% (26 of 30) with no fallbacks.
   - **Remaining misses (4):** two hybrids at one dealer and two national offers at another. Carousels or widgets on national-offer pages are a likely cause.
   - **The default:** fast mode stays opt-in (beta) and thorough stays the default until more runs confirm the numbers.
6. **Measuring recall:** `node engine/test/fixture-recall.mjs` runs a real small-model scan on a local fictional dealer site (16 known offers) and scores it. With Haiku: 16/16, about 9k input and 8k output tokens.
7. **Comparing two runs:** `node engine/tools/compare-runs.mjs <reference run> <candidate run>` compares two runs of the same dealers, dealer by dealer, and reports offers matched, recall, and tokens (stored in `results.json` as `run.tokens`).

| Layer | Path | Responsibility |
|---|---|---|
| Orchestrator | `engine/server/pipeline.mjs` | Discovery, worker pool, efficient scan and fallback, stop/abort, usage cap, SSE events |
| Fast scan ("fast" mode; internal name "efficient") | `engine/scan/efficient.mjs`, `prompts/extract.md` | Page selection, content building and cap, one model call plus one repair, fallback decision |
| HTTP | `engine/server/index.js` | JSON API, size limits, model/provider allow-lists, local-origin check, static UI |
| Providers | `engine/providers/` | `claude-code` (default); `openai-compatible` (written, experimental, off by default) |
| Tools | `engine/tools/registry.mjs`, `tools/mcp-server.mjs` | `open_page`, `get_text`, `list_links`, `screenshot`, `add_rows`, `add_dealers`, `get_dealers` |
| Policy | `engine/browser/policy.mjs` | robots.txt, rate limit, page cap, block detection, denylist, opt-out, private-network guard, host matching |
| Browser | `engine/browser/playwright.mjs` | Installed Chrome via Playwright; CDP Fetch interception on every request; offer-content extraction |
| Discovery | `engine/lib/directory.mjs`, `directory/` | Radius and make filter over the open-data directory, merged at run time |
| Data | `engine/lib/schema.mjs`, `lib/store.mjs` | Validation, append-only run storage, no personal-information fields |
| Math | `engine/rank/rank.mjs` | True monthly cost, ranking, catches as sentences (browser-safe) |
| Intake | `engine/lib/intake-rules.mjs`, `server/intake.mjs` | Question tree (no LLM) and LLM-guided intake, same output object |
| UI | `web/` | Search, live run, results, compare, chat; also runs as the hosted demo |

## Provider-neutral design

Every provider implements one small interface (`engine/providers/index.mjs`):

```
provider = {
  name, capabilities: { planUsage, images },
  doctor()                                   -> { ok, problems[] }              // setup checks, never credentials
  complete({ system, messages }, opts)       -> { text, usage: { input, output } }
  runAgent({ brief, toolset, onEvent, signal, opts }) -> { text, stopped? }
}
```

- **Tools are defined once,** in plain JSON Schema.
  - In-process providers run the tool loop themselves.
  - Out-of-process providers (Claude Code) reach the same registry through a thin MCP stdio transport (server key `car-tographer`, so the tools appear as `mcp__car-tographer__<tool>`).
  - Same handlers, same rules, either way.
- **Prompts are plain markdown** with plain tool names: no provider-specific skills, slash commands or subagents. Parallelism is the engine's own worker pool.
- **Default provider:** the user's own, unmodified `claude` CLI on their own Pro/Max sign-in.
  - It is locked down to `--tools ""`, an explicit MCP allow-list, `--permission-mode dontAsk` and `--strict-mcp-config`, with no session persistence and no `--bare`.
  - It is never started through a shell. An npm `claude.cmd` shim is resolved to its `cli.js` (run with Node) or its `.exe`, and a shim that can't be resolved is reported by the doctor.
  - The app never logs in, never reads credential files and never handles tokens. An `ANTHROPIC_API_KEY` from the user's own environment is the fallback.
- **Untested paths are off by default.** The `openai-compatible` provider is refused unless the engine is started with `CAR_TOGRAPHER_EXPERIMENTAL=1`.
- **One browser.** Only the engine's own Playwright browser is used, and every rule is enforced in code. Claude Code's own browser integration is always turned off (`--no-chrome`), and no other browser tools are allowed.
- **Adding a provider** means one file exporting those four members. `node engine/test/agent-smoke.mjs <provider> <model>` runs one real worker against a local fictional dealer site, which makes it a cheap way to qualify a new model.

## Safety-policy engine

Politeness and legal guardrails live in code, below the LLM, so a confused or prompt-injected model can't talk its way past them. The efficient scan's code-driven page reads go through exactly the same checks.

- **robots.txt:**
  - Fetched, cached and checked before every page. Redirect hops on robots.txt itself are checked too.
  - The stricter of the `*` group, our own group (`car-tographer`) and every AI-agent group (`Claude-User`, `GPTBot` and others) wins, with the largest `Crawl-delay`.
  - A 401/403/429 or a bot challenge on robots.txt itself means *blocked*. If robots.txt is unreachable (5xx), nothing is fetched.
- **Rate and volume:** at least 5 s between loads per site (`MIN_DELAY_MS`) and at most 40 pages per site (`PAGE_CAP`). Workers: 4 by default, more than 4 needs explicit confirmation, 8 at most.
- **Block means stop:** 401/403/407/429, CAPTCHA frames, challenge titles, access-denied text or a login wall mark the site blocked for the run. No retry, no evasion, no CAPTCHA solving.
- **Every request is checked before Chrome sends it,** using Chrome's own Fetch interception over CDP: each redirect hop, JavaScript redirects, frames, subresources and the final URL. A redirect that lands on a denied or private host, or off the dealer's site, marks the site blocked. (Playwright's `route()` never sees redirect hops, so it wasn't enough.)
- **Compiled denylist** of large platforms and marketplaces, plus proxy, cache, translation and reader hosts that could fetch a denied site indirectly. Hosts match on label boundaries only. **There is no config switch to unblock;** the user's `config/blocklist.txt` can only add.
- **Dealer opt-out:** domains in `directory/optout.json` at level `never_visit` are refused exactly like the denylist, with no user override. See [DEALERS.md](DEALERS.md).
- **Private-network guard:** the engine never reaches the user's own machine or network.
  - It refuses localhost names, `.local`/`.internal`/`.lan`/`.home.arpa`, and cloud metadata names.
  - It refuses loopback, RFC 1918, link-local (including the IPv4 cloud-metadata address 169.254.169.254), CGNAT, multicast and IPv6 local addresses, including the odd forms URL parsing normalizes (`2130706433`, `[::ffff:a00:1]`).
  - Page navigations and robots.txt hops are also checked after DNS. Chrome does its own DNS lookup, so a rebinding between the two checks is narrowed, not eliminated.
- **Read only by construction:** the tool set has no click, type or form tool. Non-GET navigations are aborted; popups are closed, service workers blocked and dialogs dismissed.
- **Scope pinning:** each worker can open only its own dealers' sites, which also limits prompt-injection detours. Page text that addresses an AI is treated as data and noted.
- **Local only:** the API answers only requests whose Host and Origin are the local server, so the hosted demo can never start a run. Request bodies are size-limited, and `model`/`provider` values are allow-listed.
- **Private network, after DNS, for every request:** documents, frames, scripts, images and XHR/fetch whose host resolves to a private address are refused before they're sent (DNS rebinding guard). IPv4-mapped, IPv4-compatible and NAT64 forms of private IPv6 addresses count as private. WebSockets are disabled in every frame, because a scan never needs them and they could bypass request interception.
- **One shared rate limit per host:** page loads on a host are serialized engine-wide, at least 5 s apart (or the site's Crawl-delay, up to 30 s). A site asking for more than 30 s is skipped, with the note "check by hand". Dealers on the same host always share one worker.
- **Third-party widgets (frames):** Some dealer sites show offers inside a third-party widget. Car-tographer reads that widget's text only if the widget's own robots.txt allows it. Otherwise it skips the widget, emptying it before anything on the page is read or photographed, and tells you to check that dealer by hand. In code, `enforceFrameRobots` in `browser/playwright.mjs` runs after every page load and before every text read or screenshot.
- **Honest identity:** the User-Agent is Chrome's own string, unchanged (it says "HeadlessChrome" when the browser runs headless), plus `Car-tographer/0.1 (personal car-shopping assistant; read-only; respects robots.txt)`.

## True monthly cost

The LLM extracts facts; it never does the money math. `rank/rank.mjs` handles it.
- **Lease:** cash at signing (including undisclosed acquisition and doc fees, and the tax on them), taxed payments, yearly registration and any mileage-shortfall penalty. The result is the present-value-level monthly payment (annuity-due at the user's discount rate).
- **Purchases:** price, tax, fees, required add-ons, registration and loan interest, over the loan term (or 60 months for cash). Resale is not subtracted in v1.
- **Unpriceable rows** are left out of the ranking and logged; they are never ranked with a missing value.
- **Ranking:** offers open to anyone rank ahead of conditional ones (loyalty, conquest, college grad, military, first responder) unless the shopper qualifies. The shopper's credit tier and money-down preference add catches, such as "advertised payment assumes top-tier credit".
- **Catches** are written as neutral sentences.

`rank/rank.mjs`, `lib/schema.mjs`, `lib/intake-rules.mjs` and `lib/parse-rules.mjs` are browser-safe (no Node APIs). The web UI imports them, so a quote the user adds in the hosted demo gets exactly the engine's math. The engine is also the single source of truth for the demo's numbers: a reprice step rewrites every demo offer through the same code and validator, and a second run changes nothing.

## Configuration

Environment variables use `CAR_TOGRAPHER_*` (`engine/lib/env.mjs`).
- **Engine:** `CAR_TOGRAPHER_WEB` (UI folder; also `--web`), `CAR_TOGRAPHER_PROVIDER`, `CAR_TOGRAPHER_CLAUDE` (path to the CLI), `CAR_TOGRAPHER_EXPERIMENTAL`, `CAR_TOGRAPHER_BROWSER_CHANNEL`.
- **OpenAI-compatible provider:** `CAR_TOGRAPHER_OPENAI_BASE_URL`, `_MODEL`, `_API_KEY`, `_VISION`.
- **Tests only:** `CAR_TOGRAPHER_TEST_ALLOW_LOCAL=1` lets fixture servers on 127.0.0.1 through the private-network guard.

## Tests

Each suite prints its own count when it runs. The table lists what each covers.

| Suite | Covers |
|---|---|
| `run-tests.mjs` | schema, cost math, ranking, batching, run outcome, estimate, run status, source-link pinning |
| `parse-tests.mjs` | free-text query parser and its validator |
| `policy-tests.mjs` | denylist, proxy hosts, lookalike hosts, robots redirect hops, private-network guard (incl. after DNS, IPv6 forms), shared per-host rate limit, Crawl-delay cap |
| `intake-tests.mjs` | guided intake (rules and LLM paths, validation, edits, tax) |
| `area-tests.mjs` | search areas: parser, include/exclude, polygons, ambiguous cities, map-picked dealers |
| `talk-tests.mjs` | the intake conversation, using user testers' exact wording: questions, corrections, exclusions, Spanish, trade-ins, deal type "any" |
| `import-tests.mjs` | "add a quote you found": same validator in browser and server; never fetches a URL |
| `dealer-urls-tests.mjs` | user-supplied dealer URLs, directory discovery, opt-out |
| `hardening-tests.mjs` | server limits and allow-lists, assumption ranges, CLI resolution, cost-model edge cases |
| `directory/tools/test.mjs` (+ validator) | directory schema, sources, licenses, no person fields, opt-out, stable ids |
| `browser-test.mjs` | policy + real Chrome on local fixture sites: redirects, frames, lookalikes, proxies, private network (every request), WebSockets off; offline |
| `efficient-tests.mjs` | fast scan on fixture pages with a fake model: robots before the model, one call per dealer, widgets (robots-refused frames never read or photographed), fees, coverage, repair, fallback, page choice |

```bash
cd engine
npm run test:ci      # pure Node: no browser, no network, no model (CI-safe)
npm test             # everything, including the two Chrome suites (offline, local fixtures; needs Google Chrome installed,
                     # or CAR_TOGRAPHER_BROWSER_CHANNEL set to another installed Chromium channel)
```

## Design decisions and tradeoffs

| Decision | Why | Cost |
|---|---|---|
| **Own worker pool**, not Claude subagents | Provider-neutral; per-batch restart; per-worker events for the live UI | More orchestration code to own |
| **Thorough by default, fast (beta) opt-in** | Thorough (agent sessions) has the best measured recall. Fast (code extraction + one small-model call) used about 7.6% of the tokens on 3 real dealers | Fast found 87% of thorough's offers on that single run (n=1); it stays opt-in until more runs confirm it |
| **Neutral Playwright browser**, not a browser extension in the user's real profile | Rules enforced in code; signed-out profile; works with any provider | More sites block an honest user agent in a fresh profile; those are reported as blocked, by design |
| **No form tool at all** | Read only by construction | Some dealer locators need a typed ZIP. Discovery uses the open-data directory, and the user can paste dealer URLs |
| **Open-data dealer directory** for discovery | Maker locators for several top brands refuse automated access; directory filtering is plain code | Coverage varies by state; many rows have no website on file |
| **LLM extracts, code computes** | Reproducible, testable numbers; the model can't invent math | The schema must anticipate every fee type |
| **Compiled denylist, no unblock switch** | A "click to accept the risk" switch would itself raise legal risk | Unblocking needs a reviewed code change |
| **CDP Fetch interception** | Sees every redirect hop and frame before the request is sent | Chromium-specific |
| **Local-only, user's own plan** | No shared keys, no hosted user data, within Anthropic's terms for personal use | Setup needs Claude Code, Chrome and Node; usage counts against the user's plan |
| **Guided intake with a rules fallback** | Works without an LLM; both paths write the same object | Two paths to keep in sync (tested) |

## Status and known gaps

- **Tested:**
  - The dry run.
  - The policy layer and browser on local fixtures.
  - A real scan worker against a local fictional dealer site.
  - The efficient scan on fixture pages (fake model) and once with a real small model.
  - A small real search: 3 dealer sites supplied by URL, 3 agents, agent scan; results matched hand-checked numbers.
  - Small real searches during testing, some using directory discovery: about 35 against real dealer sites, 1 to 3 dealers each.
- **Not yet run on real sites:**
  - any search larger than 3 dealers (the 127-site search above was the hand-run method, not this engine).
- **Usage:** about 425k input tokens per dealer in thorough mode. Fast mode (beta) used about 7.6% of that on the same dealers and found 87% of the offers (one run, n=1).
- **Other gaps:**
  - the OpenAI-compatible adapter has not been run against a server;
  - macOS and Linux packaging is untested;
  - the purchase resale estimate is off in v1.
