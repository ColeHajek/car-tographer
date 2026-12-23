 (returns  too when  is set)# Car-tographer: local engine API (v1)

The engine is a small HTTP server that runs on the user's own computer (`node engine/server`, default `http://127.0.0.1:4317`). It serves the web UI and the JSON API below. How it works inside is described in [ARCHITECTURE.md](ARCHITECTURE.md).

## Modes

The web UI runs in one of three modes, decided by `GET /api/health`:

| Mode | How the UI knows | Behaviour |
|---|---|---|
| **Demo** (GitHub Pages or any static host) | `/api/health` fails, isn't 200, or returns HTML | Recorded searches with fictional (or anonymized) data; a replayed run animation; canned chat answers. The UI never calls `/api/search`. |
| **Local** | health JSON with `engine: "car-tographer"` and `mode: "local"` | Real searches with the user's own AI. If `ok` is false, the UI shows `problems` as a setup checklist. |
| **Dry run** | health JSON with `mode: "dry-run"` (engine started with `--dry-run`) | The local flow, but the engine replays fictional demo data and never calls a model. |

Checking the `engine` field, rather than just "the request succeeded", keeps an unrelated local server from switching the UI into local mode.

## Rules for every endpoint

- **Local origin only.** The API answers only requests whose Host and Origin are the local engine (`127.0.0.1` / `localhost` on its own port). Anything else gets `403`. The hosted demo can never start a run.
- **JSON bodies.** Malformed JSON, or a body that isn't a JSON object, gets `400`. A body over the endpoint's limit gets `413`.

  | Endpoint | Body limit |
  |---|---|
  | `/api/search` | 64 KB |
  | `/api/parse` | 16 KB |
  | `/api/intake`, `/api/chat` | 128 KB |
  | `/api/import` | 12 MB |

- **Model and provider are allow-listed** on every endpoint. Bad values get `400` before any model or process is started.
  - Provider `claude-code` (the default) accepts models `haiku`, `sonnet`, `opus`, `default`, `opusplan` or a `claude-…` model id.
  - The `openai-compatible` provider is experimental and refused unless the engine is started with `CAR_TOGRAPHER_EXPERIMENTAL=1`.
  - `browser` accepts only `neutral`, the engine's own browser, where every rule is enforced in code.
- **Errors** are `{ "error": "<plain sentence>" }`.

  | Status | Meaning |
  |---|---|
  | `400` | Invalid input |
  | `403` | Not from the local page |
  | `404` | Unknown |
  | `409` | A search is already running |
  | `413` | Body too large |
  | `422` | Nothing valid could be read (import) |
  | `500` | Internal error |

- **Environment variables** use `CAR_TOGRAPHER_*`.

## `GET /api/health`

```json
{ "engine": "car-tographer", "api_version": 1, "mode": "local", "ok": true, "problems": [],
  "provider": "claude-code", "providers": ["claude-code", "openai-compatible"], "web": true, "node": "v20.12.1",
  "claude": "2.1.356 (Claude Code)", "loggedIn": true, "authMethod": "claude.ai", "subscription": "max" }
```
`problems` are sentences written for users, for example "Not signed in. Open a terminal, run `claude`, and sign in…". The engine never signs in for the user and never returns account details beyond these fields.

## `POST /api/search` → `202 { id, events, results }`

Starts a search.

| Field | Required | Notes |
|---|---|---|
| `mode` | yes | `lease`, `new`, `used` or `any`. `any` means the shopper is open to leasing or buying, new or used: every kind of offer is read, each row keeps its own mode, and all are ranked together by true monthly cost. |
| `area` | yes* | Where to search: `{ include: [AreaPart], exclude: [AreaPart], text }`. See **Search areas** below. |
| `zip`, `radius_miles` | | The older form of a ZIP-plus-radius area, still accepted when `area` is absent. `radius_miles` is 1–200 and defaults to 50. |
| `dealer_ids` | | **Picked on the map.** 1–150 directory ids such as `osm-n123` or `ct-1234`. Searches exactly those directory dealers that have a website; there is no make filter and no locator. Unknown ids get `400`. |
| `exclude_dealer_ids` | | Directory ids that are never searched, whether they come from the area or from `dealer_ids`. |
| `vehicles` | yes | 1–6 `"Make Model"` strings, e.g. `["Honda Civic", "Honda Accord"]` |
| `tax_rate` | yes | A fraction, e.g. `0.08625` |
| `area_label` | | Display text. Defaults to `area.text`, or to a description of the area. |
| `miles_per_year` | | Default 10,000 |
| `max_dealers` | | Default 40 |
| `agents` | | Parallel workers, default 4. Above 4 needs `confirm_many_agents: true`; 8 at most. |
| `eligible_for` | | Programs the shopper qualifies for (`loyalty`, `conquest`, `college_grad`, `military`, `first_responder`). Offers that need them then rank with the open-to-anyone offers instead of after them. |
| `credit_tier` | | `800+`, `740-799`, `680-739`, `below_680`, `building`, `no_history` or `skip`. `building` and `no_history` add the catch "Advertised specials assume top-tier credit…". The two lower tiers add the catch "advertised payment/APR assumes top-tier credit". |
| `money_down` | | `minimum`, `some` or `any`. `minimum` flags offers needing $3,000 or more at signing. |
| `max_due`, `max_monthly`, `max_price` | | `max_due` flags offers over it. All three are stored for result filters. |
| `dealer_urls` | | **"Search these dealer sites."** 1–40 http(s) URLs, one per dealer. Discovery is skipped. Each host becomes a dealer, and a URL with a path is that dealer's first page. Workers may open only these hosts. Denylisted, proxy/cache, opted-out or private-network URLs get `400`. |
| `discovery` | | `auto` (default), `directory` or `locator`; used when there are no `dealer_urls` or `dealer_ids`. `auto` tries the open-data dealer directory first (filtered by the area and the makes, with no model call), then the maker-locator agent, which searches around the area's center. If both find nothing, the run ends asking for dealer URLs. Directory dealers are taken nearest the area's center first, up to `max_dealers`. |
| `scan_mode` | | `thorough` (default): one agent session per batch reads the pages. `fast` (beta): code extracts each dealer's offer content and makes one short small-model call, with agent fallback when it reads nothing or the rows fail checks. On 3 real dealers (one run, n=1) fast mode used about 7.6% of thorough's input tokens and found 87% of its offers (26 of 30), with no agent fallbacks. An earlier run, before a content-cap fix, found 53%. Known gap: some national-offer pages. Fast mode is implemented in `engine/scan/efficient.mjs`. |
| `scan_model` | | Model for fast mode's extraction calls (default `haiku`). |
| `model`, `provider` | | Model and provider for agent sessions (discovery and fallbacks). |
| `demo_id` | | Dry run only: which demo search to replay. |

\* An area is required unless `dealer_ids` or `dealer_urls` is given. In that case an area only labels the results and sets the tax state.

### Search areas

A dealer is in the area if it is inside **any** `include` part and **no** `exclude` part. An AreaPart is one of:

| AreaPart | Matches | Example |
|---|---|---|
| `{ zip, radius_miles? }` | Within the radius of the ZIP's center (default 50 mi) | `{ "zip": "94103", "radius_miles": 30 }` |
| `{ city, state?, radius_miles? }` | Within the radius of the city's center (default 25 mi). Without a state, the largest place with that name is used. | `{ "city": "Fresno", "state": "CA" }` |
| `{ county, state }` | Dealers in that county (by ZIP, or the nearest ZIP to their position) | `{ "county": "San Diego", "state": "CA" }` |
| `{ state }` | Dealers in that state | `{ "state": "CA" }` |
| `{ region }` | A named list of counties from `engine/geo/regions.json`: `socal`, `norcal`, `bay_area`, `greater_sacramento`, `central_valley`, `inland_empire`, `greater_los_angeles`, `central_coast`, `nyc`, `long_island`, `dfw`, `chicagoland`, `puget_sound` | `{ "region": "socal" }` |
| `{ polygon: [[lat, lng], ...] }` | Inside the shape (3–500 points, point-in-polygon). For several shapes, use several parts. | A shape drawn on the map |

Example, "Southern California excluding San Diego":
```json
{ "include": [{ "region": "socal" }], "exclude": [{ "county": "San Diego", "state": "CA" }], "text": "Southern California excluding San Diego" }
```
- Every part is checked against the Census lists. An unknown city, county, ZIP or region gets `400` with the reason, for example `area.include[0]: unknown city Nowhereville, CA`.
- An area with only `text` is placed by the rules parser (`parseAreaText`). It handles text like "94103", "Oakland", "Fresno, CA", "Los Angeles County", "within 30 miles of Fresno", "Bay Area and Sacramento" and "SoCal but not San Diego".
- Results carry `search.area: { label, text, zip, radius_miles, include, exclude }`. The title says "in" for regions, counties, states and drawn areas ("in Southern California, excluding San Diego County, CA"), and "near" for a city or ZIP with a radius. `zip` is the area's ZIP, or the ZIP nearest its center.
- The geography is offline public-domain Census data (places, counties, ZIP to county) in `engine/geo/`. Its sources are listed in that folder's README.

The engine also accepts `body`, `open_to_any`, `avoid_makes`, `must_haves`, `term`, `used`, `financing` and `timing` (all from the intake).

**Responses:**
- `202 { "id": "<run id>", "events": "/api/runs/<id>/events", "results": "/api/runs/<id>" }`
- `400 { error }`: an invalid field.
- `409 { error, id }`: another real search is already running.

## `POST /api/estimate`: projected usage before a search

**Request:** the same body as `/api/search`. Every field is optional here, nothing starts, and no model is called. The dealer count comes from the first of these that is present:
- `dealer_count`;
- `dealer_urls`;
- `dealer_ids` (only those with a website);
- the directory, for `area` (or `zip`) plus the makes in `vehicles`, capped at `max_dealers`.

If the directory has none, the maker's locator would find them; the count is then unknown and 10 is assumed.

**Response:**
```
{ "dealers": n | null, "dealer_source": "dealer_count" | "dealer_urls" | "dealer_ids" | "directory" | "maker_locator",
  "scan_mode": "thorough" | "fast", "agents": 1-8,
  "tokens_in_est": {low, mid, high}, "tokens_out_est": {low, mid, high}, "tokens": {low, high},
  "minutes_est": {low, mid, high}, "minutes": {low, high}, "seconds_est": {low, mid, high},
  "plan_pct_est": {low, mid, high} | null,
  "plan": { window_hours: 5, used_pct: n | null, projected_low_pct, projected_high_pct } | null,
  "basis": "no history yet" | "your own history (N past searches)", "assumptions": {...}, "needs_confirmation"?,
  "coverage"?: { with_website, without_website, thin, message? }, "agents_capped"? }
```

- **Coverage is reported honestly.** When fewer than 5 dealer websites match, `coverage.message` says, for example, "Our directory has only 1 dealer website for Honda/Toyota here (9 more dealers nearby have no website on file). Add dealer websites you know, or widen the area." New York's state list has no websites, so Brooklyn is thin.
- **Agents are capped at the dealer count.** `agents_capped` says so when the cap applies.

**Per-dealer priors** (from measured runs):

| Mode | Input tokens | Output tokens | Time per dealer |
|---|---|---|---|
| Thorough | about 425k | about 9k | about 40 s, plus 8 pages × 5 s politeness delay |
| Fast | about 32k | about 15k | about 15 s, plus 4 pages × 5 s politeness delay |

- **Blocked dealers** cost about nothing, so the low, mid and high cases assume 50%, 30% and 0% of dealers are blocked.
- **Fast-mode high case** adds an agent fallback for 20% of dealers.
- **Minutes:**
  - Low and mid = (dealers read ÷ agents) × per-dealer time + 30 s start-up. Dealers read = dealers × (1 − blocked share); blocked dealers end almost at once.
  - High = the slowest agent's whole batch (⌈dealers ÷ agents⌉ dealers) × per-dealer time × 1.5 + 30 s start-up.
  - Add 2 min when the maker's locator has to find the dealers.
  - `minutes_est` is rounded to 0.1 min and is at least 1. `seconds_est` has the unrounded seconds.
  - More agents never take longer. With more dealers than agents, the low and mid cases always take less. The high case can stay level while the slowest agent's batch size is unchanged (8 dealers on 4 or 6 agents: 2 each at most).
- **Plan %** comes only from this user's own runs. Each real run records its tokens and the change in its plan's 5-hour utilization in the local, git-ignored file `runs/calibration.jsonl`. The estimate uses the median %-per-token. With no history, `plan_pct_est` and `plan` are `null`.
- `used_pct` is the last reading, if it is from the current 5-hour window.

**During a run:**
- `usage` events keep coming.
- After 2 dealers are done, `progress` adds `usage_projected_5h` (the projected 5-hour utilization at the end) and `tokens_projected` (the run's total).
- The scan `stage` event lists each agent's batch as `{ letter, dealer_ids, dealer_count }`. Dealers are split evenly across 1–8 agents, largest expected work first.

## `GET /api/runs/:id/events` (Server-Sent Events)

Each message has a named `event:` and a `data:` JSON object that always includes `type` and `at` (ISO time).
- On connect, all past events are replayed, so reconnecting is safe.
- The stream closes after `done` or `error`.
- A `: ping` comment is sent every 15 s.

| Event | Data (besides `type`, `at`) |
|---|---|
| `start` | `id, dry_run, params` |
| `stage` | `stage: "discover" \| "scan" \| "rank"`. Discover may carry `skipped: true` with a `reason` (`"dealer_urls given"` or `"dealer directory"`), `found` and `nearby_without_website`. Scan carries `dealers: [{id, name, city, lat, lng, website}]`, `batches: [{letter, dealer_ids}]` and the progress fields. |
| `progress` | `dealers_total, dealers_done, dealers_blocked, offers_found, done_ids[], blocked_ids[], usage_projected_5h?` |
| `tool` | `who` (`"discovery"`, `"batch A"`…, `"fallback I"`…), `tool` (`open_page`, `get_text`, `list_links`, `screenshot`, `add_rows`, `add_dealers`), `url?`, `dealer_id?`, `dealer?`, `result?` |
| `usage` | `five_hour, seven_day` (0–1, Claude plans only), `tokens_in, tokens_out`, `status`, `resets_at` (Unix seconds) |
| `log` | `who, message`: model text, workers finishing, "agent fallback for N dealer(s): …", "not ranked: …", stopping |
| `done` | `id, offers, dealers, stopped` (`null`, or a reason such as "5-hour usage reached 90%" or "stopped by user") |
| `error` | `message` |

**Stopping.** `POST /api/runs/:id/stop` returns `{ ok: true }`. The run then ranks what it has and sends `done` with `stopped` set. It also stops by itself when the 5-hour plan usage reaches 90%.

## `GET /api/runs/:id`

| Status | Body |
|---|---|
| `200` | `{ search, dealers, offers }` when finished |
| `202` | `{ id, state: "running", stage, progress, usage }` while running |
| `500` | `{ state: "error", error }` |
| `404` | Unknown id |

The `200` body uses the same shapes as the demo data files:
- `search` is a `searches.json` entry, plus `run.dry_run`, `run.stopped` and `run.provider`.
- `search.run.outcome` explains empty or thin results: `{ reason, message, dealers_total, dealers_blocked, dealers_no_offers, offers_total, over_budget: { max_monthly, count, cheapest_all_in } | null, nearby_without_website }`. `reason` is `null` (offers to show), `all_blocked`, `no_matching_offers`, `not_priceable`, `over_budget` (every offer's all-in monthly cost is over `max_monthly`), `stopped` or `no_dealers`. `message` is a plain sentence with next steps.
- **Blocked means stop, cheaply.** In fast mode, when code meets robots.txt, a CAPTCHA or an access check at any page of a dealer, that dealer is recorded `BLOCKED` with no model call and no agent fallback.
- `dealers` are dealer records.
- `offers` are offer records, ranked, each with `true_cost`, `flags`, `catches`, `fine_print` and `source_url`.

Demo search ids also work (for example `/api/runs/lease-civic-accord-sf`), so chat and deep links share one id space.

## `GET /api/runs` → `{ runs: ["<id>", ...], summaries: [{ id, title, started }], unfinished: [{ id, state, started, title, error? }] }`

`runs` lists finished local runs, newest first; `summaries` lists the same runs as `[{ id, title, started }]`.

`unfinished` lists runs that will never finish. `state` is `interrupted` when the engine stopped mid-run, or `error`. Each run keeps its state in its folder's `status.json`, along with the engine process that owns it. An engine never marks a run owned by another live engine, such as a test server on another port. A dry-run server (`--dry-run`) keeps its runs in `engine/runs/dry/`. On start, the engine marks runs cut off by the last stop as `interrupted`. `GET /api/runs/:id` for such a run returns `410` (interrupted) or `500` (error), with the same fields plus a plain `error` message.

## `POST /api/parse`: the "What are you looking for?" bar

**Request:** `{ "text": "<what the user typed>", "use_llm"?: bool, "model"?, "provider"? }`

**Response:** `{ "query": Query, "source": "llm" | "rules", "follow_up"?: "<one short question>", "llm_error"? }`

```json
{ "vertical": "car_lease" | "car_buy" | "car_used" | "car_rental" | "apartment" | "product" | null,
  "mode": "lease" | "new" | "used" | "rent" | "buy" | null,
  "items": [{ "make": "Honda", "model": "Civic", "trim": "Hybrid" }],
  "area": { "text": "Oakland", "zip": "94607", "radius_miles": 40 },
  "budget": { "max_monthly": 350, "max_due": 3000, "max_price": 30000 },
  "prefs": { "miles_per_year": 12000, "term": 36, "loyalty": true },
  "unknown": ["area"], "confidence": 0.9 }
```
- **Local engine:** the model reads the text first (cars only), and its JSON is checked against the same schema (`QUERY_SCHEMA` in `engine/lib/parse-rules.mjs`). On any failure (no model, timeout, bad JSON, a schema violation) the rule-based parser answers instead.
- **Dry run:** rules only, unless `use_llm: true`.
- **No engine:** the UI calls `parseQuery(text)` and `followUp(query)` from `parse-rules.mjs` directly.
- **Searches run for cars only** (lease, new, used). Other verticals parse but don't run.

## `POST /api/intake`: the guided conversation

**Request:**
```
{ "search": CarSearch | null, "message"?: "free text", "answer"?: chipValue | [chipValues] | "skip",
  "history"?: [{role, content}], "use_llm"?: bool, "model"? }
```
- Start with `{ search: null, message: "<first message>" }`.
- Send chip clicks as `answer` and typed text as `message`.
- The client keeps the `CarSearch` and sends it back on every turn.

**Response:**
```
{ "search": CarSearch,
  "question": { slot, text, chips: [{label, value}], allowFree, skippable, multi, progress: {asked, of} } | null,
  "chips": [...], "done": bool, "source": "llm" | "rules",
  "summary": [{ slot, value, status: "set" | "default" | "skipped", note? }],
  "search_request"?: { ...body for POST /api/search }, "notices"?: ["..."], "message"?: "...",
  "off_topic"?: true, "llm_dropped"?: ["field"], "repaired"?: ["field"], "llm_error"? }
```

**How a turn works:**
- The rule engine always decides which slot is still missing, in this order: deal → vehicles → area → miles (lease) → budget → eligibility → brands → financing (new/used) → credit → used preferences (used) → money down → term → must-haves.
- About 8 questions at most, counting what the first message already answered. Required slots (deal, vehicles, area, and miles for a lease) can't be skipped.
- Chip answers use the rules only (instant).
- Free text goes to the model, which may reword the next question and pick up facts the user volunteered. Its output is validated and merged with the rules' reading; it can add facts but never drop them. Any failure falls back to the rules.
- **No repeated questions.** An answer that only partly fills a slot is kept. For example, "25 miles" with no place keeps the radius and then asks "Which city or ZIP should the 25-mile radius start from?". If a required slot is still empty after an answer, it is asked once more in different words (`meta.clarified`). After a second miss, a default fills it (`meta.defaulted`), and the summary row gets `status: "default"` and a `note` saying what was assumed. The defaults are: deal "new", vehicles "open to anything" and miles 10,000. An area can't be guessed, so its note asks for a city, ZIP or region before searching, and the search request then gets a 400 that names the problem. The model can't reword a follow-up question, can't repeat its last question word for word, and can't ask for a ZIP.
- **A city is a full area answer.** "Fresno", "LA and Orange County", "Bay Area but not San Jose" or "within 30 miles of 94103" become `area.include` and `area.exclude` parts. The model's area parts are checked against the Census lists, and unknown ones are dropped (listed in `llm_dropped`).
- To edit a slot, set `meta.pending` to it. The next answer replaces that slot's old value.
- **The model's output is normalized** before it is checked: "Leasing" becomes lease, "as little as possible" or "0 down" becomes minimum, and "780" becomes `740-799`. A field that is still invalid is replaced with the rules' value (listed in `llm_dropped`); the rest of the turn is kept.
- **Eligibility is never judged.** The intake records facts only. "My mom has a Honda" becomes `eligible_for: ["loyalty"]`, `loyalty_makes: ["Honda"]` and `loyalty_basis: "household"`; "I have a Toyota" gives `loyalty_basis: "self"`. If the user asks whether it counts, the reply says the dealer will confirm. Model wording that rules on eligibility ("won't count", "not eligible", "usually requires") is refused, and the eligibility question always keeps the household wording.
- **Sensitive data is removed, never stored.** An SSN, income, date of birth, ID or account numbers, or a street address that the user volunteers are removed before the text reaches the rules, the model or the history. The next question then starts with "You don't need to share that; I've ignored it."
- **Never stuck.** A CarSearch sent back that no longer validates is repaired field by field (the bad fields reset, listed in `repaired`) instead of failing every later turn; only a body that isn't an object gets `400`. A vehicle always has a recognized make: a vague answer ("idk whatever is cheapest") becomes `open_to_any` with a summary note, and a model-only name ("Civic") gets its make or is dropped.
- **The user's questions are answered, never taken as answers.** "What does due at signing mean?", "whats normal for a rav4 lease?" or "Is this going to check my credit?" get short fixed answers (definitions only: no prices, no advice). For the credit question the answer is "No. Car-tographer only reads public dealer websites; it never runs a credit check or contacts a dealer." The answers open the next `question.text` and are listed in `notices`, and the same slot is asked again. Any answering part next to a question ("under 350, is that normal?") is still applied. Helpers: `splitQuestions`, `questionReplies` (browser-safe, in `intake-rules.mjs`).
- **Corrections are applied and confirmed.** At any question, "actually make it used, not lease", "actually 10k miles", "add the honda crv", "budget is NOT $4, i meant under $400 a month" or "actually make it Portland, Oregon instead" change those fields, and the reply starts with "Updated: deal: buy used; miles: 10,000 a year." (`describeChanges`). A correction to another field doesn't count as an answer to the question on screen, so that question is asked again. A correction that couldn't be applied says "I couldn't apply that change. You can edit any line on the summary card." The model's wording is refused if it claims something the search doesn't hold (for example "a used RAV4" while `deal` is lease).
- **Exclusions.** "I don't want another Camry", "no Camry", "Remove the Camry" or "take it off" remove that model and add it to `avoid_models: [{make, model}]`. It is never added again by the rules or the model. A past car ("my old car was a 2009 Camry") is never added as a wanted car.
- **Budget numbers are money only.** Digits inside model names (RAV4, CX-5, Q5, F-150, 3 Series, 4Runner) and model years are never read as a budget. A budget needs a $ sign, a "k", a money word (a month, /mo, down, due, total), or a value of 100 or more. "Not $4" is ignored.
- **Area labels are the place as understood**, for example "Phoenix, AZ (30 mi)" or "Brooklyn, NY (Kings County)". They are never a sentence fragment, and the default radius is visible. NYC boroughs resolve to their counties, with any spelling of the state.
- **Sales tax sources.** The tax row carries `tax_kind`, a `note` ending "estimate · check your local rate", and `source` (an official URL) when it has one:
  - `local` is an official city or county rate.
  - `state_vehicle` is a statewide vehicle tax (for example Texas 6.25%).
  - `state_estimate` is the state base rate.
  - Only rates the research rated high confidence become the default. The rest are offered as `suggestion: { rate, label, text: "Denver, CO is about 9.15% (official rate page); use it?", source }` next to the state rate.
  - A place with no official lease rate (Chicago, Nashville, Portland) uses the state rate, with a note saying so.
  - Lease quirks (Texas taxes the price, not the payments; NYC, Ohio and Minnesota collect lease tax up front) are notes only. The cost model doesn't change for them.
  - The table and its sources: `engine/lib/vehicle-tax.mjs`, `engine/geo/README.md`.
- **Ambiguous city names.** A city name found in several states, given without a state, resolves to the clearly most populous place (3 times the next one, from Census 2023 estimates); "Portland" gives Portland, OR. Otherwise the area question asks once, for example "Which Pasadena? Pasadena, TX or Pasadena, CA?", with one chip per place. A state from earlier in the conversation (an area or a ZIP) decides first. `/api/search` returns a 400 "ambiguous city … Add the state" for such a part.
- **Trade-ins.** "I own a 2015 Honda Pilot, maybe I trade in" sets `trade_in: { year: 2015, make: "Honda", model: "Pilot", tentative: true }` (otherwise `true`, `false` or `null`). The trade-in car is never a wanted car, from the rules or the model.
- **Other languages.** With a model, any language is understood: field values stay canonical, and the question comes back in the user's language. In rules-only mode (the browser demo), a small Spanish lexicon covers words such as minivan, tercera fila, arrendar, comprar, nuevo/usado, millas, pago mensual, enganche and financiar. The reply then includes "I understand Spanish partly in this mode; for full Spanish, run Car-tographer with your AI."
- **Household facts are answered.** "We have already Toyota at home. It help me?" records household Toyota loyalty and replies "Noted: someone in your household owns a Toyota. Some offers are for current owners; the dealer will confirm." This works in both paths.
- **Areas with several tax rates** ("LA and OC"): the highest rate is used, with the note "This area spans several sales-tax rates (Los Angeles, CA 10.25%, Orange County, CA (state rate) 7.25%); using the highest, 10.25%…". A county without a county-wide row uses its main city's official rate, and the note says so.
- **"Nothing down"** (also "zero down", "as little down as possible") is a down-payment preference, `money_down: "minimum"`. It is not a cap on due at signing, because the first month, fees and taxes are still due then. Only an explicit "$0 due at signing" sets `max_due: 0`.
- **Sales tax follows the area** when the area changes (Seattle to Portland, OR gives 0%), unless the user typed their own rate.
- **Deal "any".** "New or used, lease or buy", "either" or the "Show me all" chip sets `deal: "any"`. After two unclear answers, the deal also defaults to `any`, with the note "Showing leases and purchases, new and used, ranked together by true monthly cost; change it anytime."
- **Fixed answers also cover** "should I lease or buy?" (what each means; no recommendation), the money factor, and EV tax credits ("Car-tographer doesn't calculate EV tax credits. Federal EV credit rules changed in 2025, so check IRS.gov and ask the dealer whether any credit or lease cash is included in an offer."). A question is never read as a correction.
- **A verb's object stops at the next verb.** "500. actually drop tesla and add ioniq 6" sets the budget to $500, removes the Tesla, adds the Ioniq 6, and confirms both changes.
- **Unsure and deal-type questions.** "not sure if i should lease or buy" sets `deal: "any"`; the model can't turn it into a lease. "could i buy a used car instead?" switches the deal ("Yes. I've switched the search to used purchases."). "could i also look at used?" adds it (deal `any`).
- **Cash on hand.** "i have like 1500" or "i have 1500 to put down" sets `max_due` to 1500 and `money_down` to `some`.
- **"does the 500 include tax?"** gets the fixed answer: "Yes. Your limit is compared with the all-in monthly cost, which includes sales tax, fees and registration spread over the term. The advertised payment usually doesn't include them."
- **Thin credit is noted once**, when it's first recorded: "Noted: no credit history yet. Advertised specials assume top-tier credit, so expect a co-signer, a higher rate or a bigger down payment."
- **Optional questions are asked once.** An answer that doesn't fill an optional slot ("no", "buy I guess" to the budget question) counts as skip.
- **"None" clears programs.** "None", "none of these" or "I don't own a car" to the programs question empties `eligible_for` and the loyalty fields, whatever the model read; programs named outright ("none, but I'm a recent grad") are kept.
- **Defaults match the request.** The summary's money-down default is the one `toSearchRequest` sends (`minimum` for a lease, `any` otherwise).
- **Tax is the state base rate.** No clean open table of combined local rates exists, so the tax row says "<state> state rate only (x%). Local taxes often add more: edit this to your local rate." until the user edits it.
- **Off-topic only when clearly off-topic:** a message counts as off-topic only when it's about something else (an apartment, a product, a short rental) and has no car or car-deal word at all. "not sure if I should lease or buy" is a car question.
- **Not a car search:** a first message about apartments, products or rentals gets `off_topic: true`, `message: "Car-tographer searches car deals for now: new, used or lease."`, no question and an empty search.
- **Notices** (the fixed sentences above) open the next question's `text`, and are also listed in `notices`. If there is no next question, they are in `message`.

**The CarSearch object** holds facts about the car search only:
- deal type, body types, vehicles, avoided makes, must-haves;
- brand-ownership facts for loyalty offers (`loyalty_makes`, `loyalty_basis`: `self` or `household`);
- `area: { include, exclude, text, zip, radius_miles }` (see **Search areas**; `zip` and `radius_miles` are filled only for a single-ZIP area) and an estimated tax rate (the state base rate of the area's ZIP or center);
- budget, miles per year, term, money-down preference, credit tier (a range), eligibility programs;
- trade-in, timing, used-car limits, financing;
- optional `dealer_urls`.

There are no fields for an SSN, income, date of birth or street address, and the validator rejects unknown fields.

## `POST /api/import`: "Add a quote or listing you found"

The user copies a quote or listing from any site themselves. The engine reads only what they give it, and **never fetches a URL found in it**: the model has no web or browser tools, and for an uploaded file it can read only that one file.

**Request**, one of:
```
{ "text": "pasted listing or quote text" }
{ "file": { "name": "quote.pdf", "mime": "application/pdf" | "text/html" | "text/plain" | "image/png" | "image/jpeg" | "image/webp", "data_base64": "..." } }   // up to 8 MB
{ "rows": [ row, ... ] }      // numbers typed into a form; no model involved
```
Optional extras:
- `search_id`: a run or demo id, for its assumptions and a `rank_if_added`;
- `assumptions`: `{ tax_rate, miles_per_year, credit_tier, money_down, max_due, eligible_for }`, range-checked;
- `dealer_name`.

**Response:**
```
{ "offers": [offer + "source": "user_added", "dealer_name"], "rows": [validated rows], "source": "llm" | "manual",
  "warnings": ["..."], "rank_if_added"?: [{ id, rank, of }] }
```
- `422 { error, problems }` when nothing valid came out.
- User-added rows use the same validator everywhere, in the browser and on the server:
  - `source_url`, `year` and `trim` are optional;
  - a missing trim becomes `"unspecified"`, and a missing year shows as "Model year not given";
  - a `new` offer needs a `sale_price`, or `monthly` + `apr` + `finance_term_months`.

## `POST /api/chat`

**Request:** `{ "question": "...", "search_id": "<run id or demo id>", "history"?: [{role, content}], "user_offers"?: [offer] }`

`user_offers` holds up to 20 quotes the shopper added in the UI: CONTRACT offers with `dealer_name` and `rank_if_added`. They are checked, reduced to their facts and listed in the chat context as "quotes the shopper added". Invalid entries are dropped and counted in `user_offers_dropped`.

**Response:** `{ "answer": "...", "provider": "claude-code" }`. In a dry run, `{ "answer": "...", "dry_run": true }` (no model is called).

The model receives the question plus a compact summary of the results and has no tools.

- **Context:** each offer line carries its mode and its true-cost breakdown (payments, due at signing, tax, fees, registration, mileage penalty), plus out the door for purchases. A legend tells the model what the true cost includes.
- **No recommendations:** chat describes facts and trade-offs and never recommends what to buy. An answer with phrasing like "I'd…", "you should…" or "I recommend…" is regenerated once. If it still recommends, those sentences are removed and a neutral line is added (`RECOMMENDS`, `neutralize` in `server/chat.mjs`). A real answer takes about 5–10 s.

## Browser-safe modules

These are pure ES modules with no Node APIs. The web UI imports them directly, so the hosted demo works with no engine and with the engine's exact rules and math.

| Module | Main exports | Used for |
|---|---|---|
| `engine/rank/rank.mjs` | `trueCost(rowOrOffer, assumptions)` (it also returns `alternative` when `own_apr` is set), `offerFromRow(row, assumptions, {id, source})`, `rankOffers(offers, assumptions)`, `DEFAULT_ASSUMPTIONS` | True monthly cost for quotes the user adds |
| `engine/lib/schema.mjs` | `validateRows(rows)`, `FIELDS` | Checking a typed-in quote |
| `engine/lib/intake-rules.mjs` | `seedSearch`, `nextQuestion`, `questionFor`, `applyAnswer`, `isComplete`, `summary`, `toSearchRequest`, `validateCarSearch`, `estimateTaxRate`, plus the slot enums | The whole guided intake without a model |
| `engine/lib/parse-rules.mjs` | `parseQuery`, `followUp`, `validateQuery`, `QUERY_SCHEMA` | The search bar without a model |
| `engine/lib/area.mjs` | `makeGeo`, `parseAreaText`, `validateArea`, `areaContains`, `pointInPolygon`, `describeArea`, `areaCenter`, `plainArea` | Search areas (the geography data is passed in) |
| `engine/lib/directory-filter.mjs` | `prepareRows(rows, geo)`, `filterRows(rows, { bbox, states, makes, area, ids, exclude_ids, has_website }, geo)` | Directory dealer pins for the map picker |

**Directory pins in the browser:**
1. Fetch `directory/dealers.json`, `directory/osm/dealers-osm.json` and `directory/zcta.json`. For county, region or state filters on rows that have no state, also fetch `engine/geo/zip-county.json`, `counties.json` and `regions.json`.
2. `geo = makeGeo({ zcta: zcta.zcta, zipCounty: zc.zip_county, counties: c.counties, regions: r.regions })`, then `rows = prepareRows([...a.dealers, ...b.dealers], geo)`.
3. `filterRows(rows, { bbox: [south, west, north, east], makes: ["Honda"], has_website: true }, geo)`. Each row keeps its directory `id`; send the chosen ids as `dealer_ids`.
- The ids are stable across rebuilds: `ct-<license>`, `ny-<facility>`, `wd-<Wikidata QID>` and `osm-<n|w|r><OSM id>`.
- To place free text ("Fresno") in the browser, add `places` to `makeGeo` (about 0.8 MB) and call `setAreaGeo(geo)` from `intake-rules.mjs`. Without it, the browser intake accepts ZIPs, "City, ST", counties and region names, and leaves a bare city name for the server to check.

**Intake without an engine:**
1. `s = seedSearch(text)`, then `q = nextQuestion(s)`.
2. On each answer: `s = applyAnswer({ ...s, meta: { ...s.meta, pending: q.slot } }, chipValue | { text })`.
3. When `nextQuestion` returns `null`: `toSearchRequest(s)`.

## Ranking notes

- **Expired offers:** an offer whose `expires` date has passed is never ranked (`rank: null`, `flags.expired: true`) and carries the catch "Expired on <date>; not ranked…". `rankOffers` checks this against `assumptions.today` (default: today). Pass the search's own date when replaying recorded demo data, or recorded offers will drop out once they expire.
- **Out the door** (purchases): `true_cost.out_the_door` = price + required add-ons + tax + doc and other dealer fees + first-year registration and title. `breakdown` keeps each part.
- **Overage rate:** a lease's own rate is used when it is known: the row's `excess_mile_fee`, `price.excess_mile_fee` on offers, or "$0.20 per mile" in the fine print. Otherwise $0.25/mi is assumed, with the catch "Overage rate not stated; assumed $0.25/mi".
- **Typed quotes** (`source: "user_added"`) never get default fees. An acquisition or doc fee the user didn't enter stays out of the cost, with the catches "Acquisition fee not stated; ask the dealer…" and "Doc fee not stated; ask the dealer".
- **Your own loan:** with `financing: { type: "own_bank", apr }` (for example a credit union at 6.5%), new and used purchase offers are also priced with that loan (the offer's term or 60 months). The cheaper of that and the dealer's APR is the true cost; the other is `true_cost.alternative: { label, apr, term_months, monthly, monthly_all_in, total }`. `price.apr` is the rate actually used.
- **First payment:** due at signing includes the first payment only when the ad says so (`das_includes_first_payment: "Y"`); then the payments cover term − 1 months. When the ad is silent, the first payment is counted separately (the conservative reading) and the offer gets the catch "Ad doesn't say if the first payment is in the $1,499 due at signing; counted separately (≈$227 more than if it is)". `flags.first_payment_included` is `true`, `false` or `null`.
- **Lease tax caveat:** where the tax table has no lease rate (for example Chicago), the search request carries `tax_note` and every lease offer gets the catch "Local lease taxes may apply here and aren't in this estimate; ask the dealer."
- **Registration and title** are estimates. The generic estimate is $450 for the first year and $300 for each later year. Texas is flat: about $115 the first year (base fee, local fees and title) and $82 a year after. `breakdown.registration` covers every year of the term or ownership (`breakdown.registration_years`), and a note says so. Out the door counts only the first year. A search request can carry `registration_first_year`, `registration_renewal`, `registration_label` and `registration_state`; `registrationFor(search)` in `intake-rules.mjs` gives them for the search's state, so the browser can re-price recorded demos. Purchases in states where registration depends on the car's value (CA, CO, WA, IA, AZ, MN, IN, MI, NV, MA, ME, WY) get the catch "Registration here depends on the car's value; this is a rough estimate."
- **Other dealer fees:** `other_dealer_fees` (a row field) is the sum of other mandatory dealer fees the advertised price leaves out, such as electronic filing, prep and admin fees. It excludes the doc fee, tax, registration and acquisition fee. These fees are added to the upfront fees like the doc fee, with the catch "$N other dealer fees (filing etc.) are not in the advertised numbers".
- **VIN year check:** when `vin_or_stock` is a 17-character VIN whose 10th character doesn't match the listed model year, the offer gets a catch (`vinYearMismatch`).
- **Loyalty and other program offers:** these rank after open offers unless `eligible_for` includes the program. If it does, they rank normally by true cost.

## Demo data fields

- `searches.json` entries carry `data_note: { kind: "real" | "fictional", text }`.
  - `kind: "real"` marks the California search, built from real December 2026 advertised numbers with every dealer anonymized. It also carries `collected: "2026-12"` and `collected_by`. `collected_by` says the data came from a hand run with Claude agents before this engine existed: 127 sites visited, about 830 offers collected, and the counts kept in the demo. It is not an engine run.
  - The other searches are generated (fictional, simulated).
  - `area.center: { lat, lng }` (the center of the shopper's area) is the hub of the run map.
- In the real search, dealer `city` values are metro labels ("LA metro", "SF Bay Area", …), and each offer's `fine_print` is a generated fictional disclaimer.

## Running it

The engine serves only a built UI (`web/dist`, or `--web <dir>` / `CAR_TOGRAPHER_WEB`, used alone). If none is built, every page shows "The engine is running, but the web UI isn't built yet" with the build command. The `web/` source is never served.


```
cd web && npm install && npm run build        # builds the UI (copies the demo data into dist/data)
cd engine && npm install                      # playwright-core (uses your installed Chrome)
node engine/server --dry-run                  # http://127.0.0.1:4317, fictional data, no model calls
node engine/server                            # real searches (needs Claude Code signed in, and Chrome)
node engine/bin/car-tographer.mjs             # setup check, start, open the browser
```
Serve a different UI folder with `--web <dir>` or `CAR_TOGRAPHER_WEB`.
