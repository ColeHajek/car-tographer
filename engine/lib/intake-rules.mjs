// Car intake: the guided "what are you looking for?" conversation, rules side (API: docs/API.md).
// A pure ES module (no Node APIs) so web-b can run the same question tree with no LLM at all.
//
//   seedSearch(text)              -> CarSearch from the first message (uses parseQuery)
//   nextQuestion(search)          -> { slot, text, chips[], allowFree, skippable, multi } | null when done
//   applyAnswer(search, answer)   -> CarSearch with the answer to search.meta.pending applied (+ any volunteered facts)
//   missingSlots(search)          -> slots still worth asking, in priority order
//   isComplete(search)            -> every required slot is filled
//   validateCarSearch(search)     -> list of problems ([] = valid)
//   toSearchRequest(search)       -> body for POST /api/search
//   estimateTaxRate(zip)          -> { rate, state, note } (state base rate; editable)
//
// The LLM path (POST /api/intake) writes the SAME object and is checked by validateCarSearch + missingSlots.
import { parseQuery } from "./parse-rules.mjs";
import { parseAreaText, validateArea, plainArea, areaCenter, describeArea, stateCode, nearestZip } from "./area.mjs";
import { NO_DIRECTORY_MSG } from "./directory-filter.mjs";
export { NO_DIRECTORY_MSG };
const nearestZipOf = (c) => nearestZip(GEO, c.lat, c.lng);
import { vehicleTax, placeRow, PLACES as PLACES_IN } from "./vehicle-tax.mjs";
import { fromSpanish, SPANISH_NOTE } from "./intake-es.mjs";
export { SPANISH_NOTE };
import { splitQuestions, questionReplies, extractExclusions, correctionCue, restoreCue, budgetNumbers, describeChanges } from "./intake-talk.mjs";
export { splitQuestions, questionReplies, describeChanges, correctionCue };

// Geography (Census places/counties/ZIPs + region presets) is optional here so the browser can run this file with no data:
// the server calls setAreaGeo(loadGeo()); without it, areas are parsed loosely and checked by the server at search time.
let GEO = null;
export function setAreaGeo(geo) { GEO = geo; }
export const areaGeo = () => GEO;

export const DEALS = ["lease", "new", "used", "any"];   // "any": leases and purchases, new and used, ranked together by true monthly cost
export const BODIES = ["sedan", "suv", "truck", "hatchback", "ev", "minivan", "coupe", "wagon", "any"];
export const MUST_HAVES = ["awd", "four_wd", "hybrid", "ev", "leather", "carplay", "sunroof", "third_row", "heated_seats", "adaptive_cruise",
  "tow_package", "crew_cab", "long_bed", "sliding_doors", "long_range"];
export const CREDIT_TIERS = ["800+", "740-799", "680-739", "below_680", "building", "no_history", "skip"];
export const PROGRAMS = ["loyalty", "conquest", "college_grad", "military", "first_responder"];
export const TERMS = [24, 36, 39, 48, 60, 72, "any"];
export const MONEY_DOWN = ["minimum", "some", "any"];
export const TIMING = ["this_week", "this_month", "flexible"];
export const FINANCING = ["cash", "dealer", "own_bank"];
export const QUESTION_CAP = 8;

export function emptySearch() {
  return {
    deal: null, body: [], vehicles: [], open_to_any: false, avoid_makes: [], must_haves: [],
    avoid_models: [],              // [{make, model}] the shopper ruled out ("I don't want another Camry"); never re-added
    // area: include minus exclude (AreaPart types in lib/area.mjs). zip/radius_miles mirror a single-ZIP area (older clients).
    area: { include: [], exclude: [], text: null, zip: null, radius_miles: null }, tax_rate: null,
    budget: { max_monthly: null, max_due: null, max_out_the_door: null },
    miles_per_year: null, term: null, money_down: null, credit_tier: null, eligible_for: [], loyalty_makes: [],
    loyalty_basis: null,           // "self" | "household": who owns/leases that brand (a FACT; the dealer decides if it qualifies)
    trade_in: null,                // null | true/false | { year, make, model, tentative } (never a wanted car)
    timing: null,
    used: { max_mileage: null, min_year: null, cpo_only: null, accident_free: null },
    financing: { type: null, apr: null },
    dealer_urls: [],               // optional "Search these dealer sites": skips dealer discovery (max 40)
    meta: { asked: [], skipped: [], defaulted: [], clarified: [], notes: {}, pending: null },
  };
}

// ---- slots ---------------------------------------------------------------------------------------------------
const has = (v) => v !== null && v !== undefined && !(Array.isArray(v) && !v.length);
const SLOTS = {
  deal:        { required: () => true, filled: (s) => has(s.deal) },
  vehicles:    { required: () => true, filled: (s) => s.vehicles.length > 0 || s.body.length > 0 || s.open_to_any },
  brands:      { required: () => false, filled: (s) => s.vehicles.length > 0 || s.open_to_any || s.avoid_makes.length > 0 },
  area:        { required: () => true, filled: (s) => (s.area.include?.length ?? 0) > 0 || /^\d{5}$/.test(s.area.zip ?? "") || (s.meta.defaulted.includes("area") && !!s.area.text) },
  miles:       { required: (s) => s.deal === "lease", filled: (s) => has(s.miles_per_year), deals: ["lease", "any"] },
  budget:      { required: () => false, filled: (s) => has(s.budget.max_monthly) || has(s.budget.max_due) || has(s.budget.max_out_the_door) },
  eligibility: { required: () => false, filled: (s) => s.meta.asked.includes("eligibility") || s.eligible_for.length > 0, deals: ["lease", "new", "any"] },
  financing:   { required: () => false, filled: (s) => has(s.financing.type), deals: ["new", "used"] },
  credit:      { required: () => false, filled: (s) => has(s.credit_tier), when: (s) => s.deal === "lease" || (s.financing.type && s.financing.type !== "cash") },
  used_prefs:  { required: () => false, filled: (s) => has(s.used.max_mileage) || has(s.used.min_year) || s.used.cpo_only !== null, deals: ["used"] },
  money_down:  { required: () => false, filled: (s) => has(s.money_down), when: (s) => s.deal === "lease" || (s.financing.type && s.financing.type !== "cash") },
  term:        { required: () => false, filled: (s) => has(s.term), deals: ["lease"] },
  must_haves:  { required: () => false, filled: (s) => s.meta.asked.includes("must_haves") || s.must_haves.length > 0 },
  timing:      { required: () => false, filled: (s) => has(s.timing) },
  trade_in:    { required: () => false, filled: (s) => s.trade_in !== null },
};
// Priority: required first (in this order), then what most changes the ranking.
const ORDER = ["deal", "vehicles", "area", "miles", "budget", "eligibility", "brands", "financing", "credit", "used_prefs",
  "money_down", "term", "must_haves", "timing", "trade_in"];

const applies = (slot, s) => { const d = SLOTS[slot]; return (!d.deals || !s.deal || d.deals.includes(s.deal)) && (!d.when || d.when(s)); };

export function missingSlots(s) {
  return ORDER.filter((k) => applies(k, s) && !SLOTS[k].filled(s) && !s.meta.skipped.includes(k)
    && !(k === "brands" && (s.vehicles.length || !s.body.length)));   // "brands" only follows a body-only answer
}
export const requiredMissing = (s) => missingSlots(s).filter((k) => SLOTS[k].required(s));
export const isComplete = (s) => requiredMissing(s).length === 0;

// ---- questions -----------------------------------------------------------------------------------------------
const c = (label, value) => ({ label, value: value ?? label });
const QUESTIONS = {
  deal: () => ({ text: "Do you want to lease, buy new or buy used?", chips: [c("Lease", "lease"), c("Buy new", "new"), c("Buy used", "used"), c("Show me all", "any")] }),
  vehicles: () => ({ text: "What kind of car? Name models, or pick a type.", chips: ["Sedan", "SUV", "Truck", "Hatchback", "EV", "Minivan"].map((x) => c(x, x.toLowerCase())).concat([c("Open to anything", "any")]), multi: true }),
  brands: (s) => ({ text: `Any brands you like or want to avoid for the ${s.body.join("/") || "car"}?`, chips: [c("Open to anything", "any"), c("Honda"), c("Toyota"), c("Hyundai"), c("Kia"), c("Subaru"), c("Tesla")], multi: true }),
  area: (s) => s.meta?.ask_place ? { text: `Which ${s.meta.ask_place.name}? ${s.meta.ask_place.options.map((o) => `${o.city}, ${o.state}`).join(" or ")}?`,
    chips: s.meta.ask_place.options.map((o) => c(`${o.city}, ${o.state}`, { city: o.city, state: o.state, radius_miles: s.meta.ask_place.radius_miles })), skippable: false } : ({ text: "Where should I search? A city, ZIP, county or region (like \"Bay Area\"), and how far you'd drive.", chips: [c("25 miles", { radius_miles: 25 }), c("50 miles", { radius_miles: 50 }), c("100 miles", { radius_miles: 100 })], skippable: false }),
  miles: () => ({ text: "About how many miles a year do you drive?", chips: [c("7,500", 7500), c("10,000", 10000), c("12,000", 12000), c("15,000", 15000)] }),
  budget: (s) => s.deal === "lease"
    ? { text: "What's your budget: a max monthly payment and a max due at signing?", chips: [c("Under $300/mo", { max_monthly: 300 }), c("Under $400/mo", { max_monthly: 400 }), c("Under $500/mo", { max_monthly: 500 }), c("$0-$2,000 due", { max_due: 2000 })] }
    : { text: "What's your budget? An out-the-door price, or a monthly payment if you'll finance.", chips: [c("Under $25k", { max_out_the_door: 25000 }), c("Under $35k", { max_out_the_door: 35000 }), c("Under $45k", { max_out_the_door: 45000 }), c("Monthly instead…", null)] },
  eligibility: () => ({ text: "Do any of these apply? Someone in your household owns or leases that brand, a competing brand, recent college grad, military, first responder. Pick all that fit; the dealer confirms what qualifies.", chips: [c("Someone in my household owns or leases that brand", "loyalty"), c("Currently lease/own a competing brand", "conquest"), c("Recent college grad", "college_grad"), c("Military", "military"), c("First responder", "first_responder"), c("None of these", "none")], multi: true }),
  financing: () => ({ text: "How will you pay?", chips: [c("Cash", "cash"), c("Dealer financing", "dealer"), c("My own bank or credit union", "own_bank")] }),
  credit: () => ({ text: "Roughly what's your credit score? (A range is enough; advertised deals usually assume the top tier.)", chips: [c("800+"), c("740-799"), c("680-739"), c("Below 680", "below_680"), c("Still building credit", "building"), c("No credit history yet", "no_history"), c("Prefer not to say", "skip")] }),
  used_prefs: () => ({ text: "Any limits on the used car: max mileage, oldest year, certified pre-owned only?", chips: [c("Under 30k miles", { max_mileage: 30000 }), c("Under 60k miles", { max_mileage: 60000 }), c("2022 or newer", { min_year: 2022 }), c("CPO only", { cpo_only: true }), c("No accidents", { accident_free: true })], multi: true }),
  money_down: () => ({ text: "Would you rather pay as little as possible up front, or put money down for a lower payment?", chips: [c("As little as possible", "minimum"), c("Some money down", "some"), c("Doesn't matter", "any")] }),
  term: () => ({ text: "Any preferred lease length?", chips: [c("24 months", 24), c("36 months", 36), c("39 months", 39), c("Any", "any")] }),
  must_haves: (s) => ({ text: "Any must-haves?", chips: [...mustChips(s), c("Nothing specific", "none")], multi: true }),
  timing: () => ({ text: "When do you want the car?", chips: [c("This week", "this_week"), c("This month", "this_month"), c("Flexible", "flexible")] }),
  trade_in: () => ({ text: "Will you trade in a car?", chips: [c("Yes", true), c("No", false)] }),
};

// One gentle follow-up per required slot when an answer didn't fill it (never the same words twice); after that, a default.
const CLARIFY = {
  deal: () => ({ text: "Just to check: lease, or buy (new or used)? If you're open to all of them, I can compare them side by side by true monthly cost.", chips: [c("Lease", "lease"), c("Buy new", "new"), c("Buy used", "used"), c("Compare them all", "any")] }),
  vehicles: () => ({ text: "Any model names, or a type like SUV or sedan? \"Open to anything\" works too.", chips: ["SUV", "Sedan", "Truck"].map((x) => c(x, x.toLowerCase())).concat([c("Open to anything", "any")]), multi: true }),
  area: (s) => s.area.radius_miles
    ? { text: `Which city or ZIP should the ${s.area.radius_miles}-mile radius start from?`, chips: [] }
    : { text: "I couldn't place that on the map. A city and state (\"Fresno, CA\"), a ZIP, a county or a region like \"Bay Area\" all work.", chips: regionChips(s) },
  miles: () => ({ text: "A rough guess is fine. About how many miles a year?", chips: [c("Under 10k", 10000), c("About 12k", 12000), c("15k or more", 15000)] }),
};
const DEFAULTS = {
  deal: (s) => { s.deal = "any"; return "Showing leases and purchases, new and used, ranked together by true monthly cost; change it anytime."; },
  vehicles: (s) => { s.open_to_any = true; return "Open to any car. Edit to narrow it."; },
  area: (s) => s.area.text ? `No search area yet: couldn't place "${s.area.text}" on the map. Add a city, ZIP or region here before searching.` : null,
  miles: (s) => { s.miles_per_year = 10000; return "Assumed 10,000 miles a year. Edit to change."; },
};

// must-have chips that fit the body type (a truck shopper sees 4x4 and tow package, not CarPlay first)
const MUST_CHIPS = {
  truck: [["4x4", "four_wd"], ["Tow package", "tow_package"], ["Crew cab", "crew_cab"], ["Long bed", "long_bed"], ["CarPlay", "carplay"]],
  suv: [["AWD", "awd"], ["Third row", "third_row"], ["Hybrid", "hybrid"], ["Heated seats", "heated_seats"], ["CarPlay", "carplay"]],
  minivan: [["AWD", "awd"], ["Hybrid", "hybrid"], ["Sliding doors", "sliding_doors"], ["Adaptive cruise", "adaptive_cruise"]],
  ev: [["Long range", "long_range"], ["AWD", "awd"], ["Heated seats", "heated_seats"], ["Adaptive cruise", "adaptive_cruise"]],
  sedan: [["Hybrid", "hybrid"], ["AWD", "awd"], ["CarPlay", "carplay"], ["Heated seats", "heated_seats"], ["Sunroof", "sunroof"]],
  any: [["AWD", "awd"], ["Hybrid", "hybrid"], ["EV", "ev"], ["Leather", "leather"], ["CarPlay", "carplay"], ["Third row", "third_row"]],
};
const TRUCKS = /^(F-150|Silverado|Sierra|Ram|1500|2500|3500|Tundra|Tacoma|Ranger|Colorado|Canyon|Frontier|Ridgeline|Maverick|Gladiator|Cybertruck|R1T)$/i;
function bodyOf(s) {
  if (s.body.length) return s.body.find((b) => MUST_CHIPS[b]) ?? "any";
  if (s.vehicles.some((v) => TRUCKS.test(v.model ?? "") || v.make === "Ram")) return "truck";
  return "any";
}
const mustChips = (s) => MUST_CHIPS[bodyOf(s)].map(([l, v]) => c(l, v));

// region chips only for the state the conversation points at (a Texas shopper never sees "Bay Area")
function regionChips(s) {
  const st = areaState(s);
  if (!st || !GEO) return [];
  return Object.entries(GEO.regions).filter(([, r]) => r.state === st).slice(0, 4).map(([k, r]) => c(r.label, { region: k }));
}

/** The next question, or null when the search is ready (required slots filled and the cap reached or nothing useful left). */
/** The question for one slot, whatever its state (used for Edit on the summary card). */
export function questionFor(slot, s) {
  if (!QUESTIONS[slot]) throw new Error(`unknown slot ${slot}`);
  const q = QUESTIONS[slot](s);
  const miss = missingSlots(s);
  return { slot, text: q.text, chips: q.chips, allowFree: true, skippable: q.skippable ?? !SLOTS[slot].required(s), multi: !!q.multi,
    progress: { asked: s.meta.asked.length, of: Math.max(s.meta.asked.length + 1, s.meta.asked.length + miss.length) } };
}

export function nextQuestion(s) {
  // A pending slot (the question on screen, or one the user chose to Edit) is asked (again) first.
  // (not one that stopped applying: after "make it used", the lease-only miles question is dropped)
  if (s.meta?.pending && QUESTIONS[s.meta.pending] && applies(s.meta.pending, s)) return withNotices(questionFor(s.meta.pending, s), s);
  return withNotices(nextQuestionCore(s), s);
}
// the turn's notices open the question text; base_text is the question alone
function withNotices(q, s) {
  if (!q) return q;
  const n = s.meta?.notices ?? [];
  return { ...q, base_text: q.text, text: n.length ? `${n.join(" ")} ${q.text}` : q.text, ...(n.length ? { notices: n } : {}) };
}
function nextQuestionCore(s) {
  const miss = missingSlots(s);
  const req = miss.filter((k) => SLOTS[k].required(s));
  let slot = req[0];
  // a body type only ("a sedan"): ask about brands next, before the area, so the user's likely next answer fits
  if (slot && slot !== "deal" && miss.includes("brands") && s.body.length && !s.vehicles.length && !s.open_to_any && !s.meta.asked.includes("brands")) slot = "brands";
  if (!slot) {
    // the ~8-question budget counts slots the shopper filled without being asked ("fewer when the first message answers some")
    const volunteered = ORDER.filter((k) => applies(k, s) && SLOTS[k].filled(s) && !s.meta.asked.includes(k)).length;
    if (s.meta.asked.length + volunteered >= QUESTION_CAP) return null;
    slot = miss.find((k) => !["timing", "trade_in"].includes(k));     // timing / trade-in default quietly
  }
  if (!slot) return null;
  const q = (s.meta.clarified ?? []).includes(slot) && CLARIFY[slot] && !(slot === "area" && s.meta.ask_place) ? CLARIFY[slot](s) : QUESTIONS[slot](s);
  return { slot, text: q.text, chips: q.chips, allowFree: true, skippable: q.skippable ?? !SLOTS[slot].required(s), multi: !!q.multi,
    progress: { asked: s.meta.asked.length, of: Math.max(s.meta.asked.length + 1, Math.min(QUESTION_CAP - ORDER.filter((k) => applies(k, s) && SLOTS[k].filled(s) && !s.meta.asked.includes(k)).length, s.meta.asked.length + miss.length)) } };
}

// ---- answers -------------------------------------------------------------------------------------------------
const clone = (s) => JSON.parse(JSON.stringify(s));

/** Fold anything parseQuery finds in free text into the search, without overwriting what the user already set. */
export function mergeParsed(s, q) {
  const modeToDeal = { lease: "lease", new: "new", used: "used" };
  if (!s.deal && modeToDeal[q.mode] && q.vertical?.startsWith("car_")) s.deal = modeToDeal[q.mode];
  for (const it of q.items ?? []) {
    if (!it.make) continue;            // never a vehicle without a recognized make ("idk whatever is" is not a model)
    if (isAvoided(s, it)) continue;
    if (!s.vehicles.some((v) => v.make === it.make && v.model === it.model)) s.vehicles.push({ make: it.make, model: it.model ?? null, ...(it.trim ? { trim: it.trim } : {}) });
  }
  if (!s.area.include?.length && (q.area?.zip || q.area?.text)) {
    const a = areaFromText(q.area.zip && q.area.radius_miles ? `within ${q.area.radius_miles} miles of ${q.area.zip}` : q.area.text || q.area.zip);
    if (a) addAreaParts(s, a);
  }
  if (q.budget?.max_monthly && !s.budget.max_monthly) s.budget.max_monthly = q.budget.max_monthly;
  if (q.budget?.max_due && !s.budget.max_due) s.budget.max_due = q.budget.max_due;
  if (q.budget?.max_price && !s.budget.max_out_the_door) s.budget.max_out_the_door = q.budget.max_price;
  if (q.prefs?.miles_per_year && !s.miles_per_year) s.miles_per_year = q.prefs.miles_per_year;
  if (q.prefs?.term && !s.term) s.term = q.prefs.term;
  if (q.prefs?.loyalty === true && !s.eligible_for.includes("loyalty")) s.eligible_for.push("loyalty");
  return s;
}

const MONEY_CONTEXT = /\$|\b(dollars|bucks|budget|price|payment|\/\s?mo|a month|per month|monthly|due|down|at signing|out the door|otd|total|grand|spend|afford)\b/i;
const isAvoided = (s, it) => (s.avoid_makes ?? []).includes(it.make) && !it.model ? true
  : (s.avoid_models ?? []).some((a) => a.make === it.make && (a.model === (it.model ?? null) || (!a.model)));

const BODY_WORDS = { sedan: /\bsedans?\b/, suv: /\b(suvs?|crossovers?)\b/, truck: /\b(trucks?|pickups?)\b/, hatchback: /\bhatch(back)?s?\b/,
  ev: /\b(evs?|electric)\b/, minivan: /\b(minivans?|vans?)\b/, coupe: /\bcoupes?\b/, wagon: /\bwagons?\b/ };
const MUST_WORDS = { awd: /\b(awd|all[- ]wheel)\b/, four_wd: /\b(4wd|4x4|four[- ]wheel|4 wheel drive)\b/,
  tow_package: /\b(tow(ing)? (package|pkg|hitch)|towing)\b/, crew_cab: /\b(crew cab|crewmax|4[- ]door|supercrew)\b/, long_bed: /\b(long bed|8 ?(ft|foot)|6\.5 ?(ft|foot)|bed length)\b/,
  sliding_doors: /\bsliding doors?\b/, long_range: /\b(long range|300\+? miles|range)\b/, hybrid: /\bhybrid\b/, ev: /\b(ev|electric)\b/, leather: /\bleather\b/,
  carplay: /\b(carplay|android auto)\b/, sunroof: /\b(sunroof|moonroof)\b/, third_row: /\b(third|3rd)[- ]row\b/, heated_seats: /\bheated seats?\b/, adaptive_cruise: /\badaptive cruise\b/ };
const SKIP = /^\s*(skip|not sure|no idea|don'?t know|idk|pass|use (the )?default|whatever|prefer not( to say)?)\s*[.!]?\s*$/i;

export function seedSearch(text) {
  const s = emptySearch();
  // a question in the first message ("is a 2021 ram w 50k miles a good buy?") is answered, never parsed into the search
  const { questions, rest } = splitQuestions(text ?? "");
  const body = questions.length ? rest : text;
  if (body) applyFree(s, null, body);
  s.meta.notices = factNotices(text ?? "", s);
  return s;
}

/**
 * Apply one answer. answer = a chip value (string, number, object, or an array of them for multi chips),
 * or { text } for free text. The answered slot is search.meta.pending (set it to nextQuestion().slot).
 */
export function applyAnswer(search, answer) {
  const s = applyAnswerCore(search, answer);
  // what the reply should say this turn (both the engine and the browser show these before the next question)
  const text = answer && typeof answer === "object" && !Array.isArray(answer) && "text" in answer ? String(answer.text ?? "") : null;
  reaskIfUnanswered(search, s, text);
  const notes = [];
  const ch = describeChanges(search, s, search.meta?.pending ?? null, areaLabel).filter((c) => !(s.meta.deal_reply && c.startsWith("deal: ")));
  if (ch.length) notes.push(`${text && correctionCue(text) ? "Updated" : changeVerb(search, s)}: ${ch.join("; ")}.`);
  else if (text && restoreCue(text) && parseQuery(text).items.some((i) => i.make) && !describeChanges(search, s, null, areaLabel).length) {
    // "you dropped the F-150 and Ram" when they're all there: say so (nothing to change)
    const named = parseQuery(text).items.filter((i) => i.make);
    const there = named.filter((i) => s.vehicles.some((v) => v.make === i.make && (!i.model || v.model === i.model)));
    if (there.length === named.length) notes.push(`${named.map((i) => i.model ?? i.make).join(" and ")} ${named.length === 1 ? "is" : "are"} in your search.`);
  }
  else if (text && correctionCue(text) && !describeChanges(search, s, null, areaLabel).length && !splitQuestions(text).questions.length)
    notes.push("I couldn't apply that change. You can edit any line on the summary card.");
  const facts = text ? factNotices(text, s, search) : [];
  notes.push(...facts);
  if (s.meta.deal_reply) { notes.push(s.meta.deal_reply); delete s.meta.deal_reply; }
  if (text) notes.push(...questionReplies(splitQuestions(text).questions.filter((q) => !DEAL_Q.test(q))).filter((r) => !(facts.some((f) => f.startsWith("Noted: ")) && /^I can't answer that one/.test(r))));
  for (const k of s.meta.defaulted ?? []) if (!(search.meta.defaulted ?? []).includes(k) && s.meta.notes?.[k]) notes.push(s.meta.notes[k]);
  s.meta.notices = notes;
  return s;
}
// A typed correction to something else ("actually make it 12k miles") while a question is on screen: the core marks
// that question asked, so it would never come back and later gets a default. If the turn changed other fields and the
// question is still unanswered, keep it pending so it is asked again (after the "Updated: …" notice). A typed "none"
// is an answer, so it is left alone.
function reaskIfUnanswered(before, s, text) {
  const slot = before.meta?.pending;
  // required slots come back by themselves (with their own follow-up wording); this is for optional ones like loyalty
  if (text == null || !slot || !SLOTS[slot] || SLOTS[slot].required(s) || isNoneAnswer(text)) return;
  const strip = (x) => JSON.stringify({ ...x, meta: null });
  if (strip(before) === strip(s)) return;
  const asked = s.meta.asked.filter((k) => k !== slot);
  if (!missingSlots({ ...s, meta: { ...s.meta, asked } }).includes(slot)) return;
  s.meta.asked = asked;
  s.meta.pending = slot;
}
/** "Updated" when the turn changed something the shopper had already set; "Noted" when it only filled empty fields. */
export function changeVerb(a, b) {
  const set = (x, k) => (k === "budget" ? Object.values(x.budget ?? {}).some((v) => v != null) : k === "area" ? !!x.area?.include?.length : k === "vehicles" ? !!x.vehicles?.length : x[k] != null);
  const same = (k) => JSON.stringify(k === "area" ? a.area?.include : a[k]) === JSON.stringify(k === "area" ? b.area?.include : b[k]);
  return ["deal", "vehicles", "miles_per_year", "budget", "area", "term", "money_down", "credit_tier"].some((k) => set(a, k) && !same(k)) ? "Updated" : "Noted";
}
/** Notices about facts in a message: the household/owner answer, and the partial-Spanish note (rules mode). */
function factNotices(text, s, before = null) {
  const out = [];
  if (["no_history", "building"].includes(s.credit_tier) && (!before || before.credit_tier !== s.credit_tier))
    out.push(`Noted: ${s.credit_tier === "no_history" ? "no credit history yet" : "credit still being built"}. Advertised specials assume top-tier credit, so expect a co-signer, a higher rate or a bigger down payment.`);
  const own = ownershipFact(fromSpanish(text).text);
  if (own && (splitQuestions(text).questions.length || /count|qualif|eligib|apply|work for|help/i.test(text)))
    out.push(`Noted: ${own.basis === "household" ? "someone in your household owns" : "you own"} a ${own.makes.join(" / ")}. Some offers are for current owners; the dealer will confirm.`);
  if (fromSpanish(text).spanish) out.push(SPANISH_NOTE);
  return out;
}
// "could i buy a used car instead?", "can i also look at used?", "what about leasing?": a deal-type change, said back
const DEAL_Q = /\b(?:could|can|may)\s+i\s+(?:also\s+)?(?:buy|get|look at|do|try)\s+(?:a\s+)?(used|new|pre-?owned|leas\w*)(?!\s+or\b)\s*(?:car|one|instead)?|\bwhat about\s+(used|new|leasing|buying|a lease)\b|\bhow about\s+(used|leasing|buying)\b/i;
export function dealQuestion(text, current) {
  const m = DEAL_Q.exec(String(text ?? ""));
  if (!m) return null;
  const w = (m[1] ?? m[2] ?? m[3] ?? "").toLowerCase();
  const target = /used|pre/.test(w) ? "used" : /leas/.test(w) ? "lease" : /new|buy/.test(w) ? "new" : /\bbuy\b/i.test(m[0]) ? "new" : null;
  if (current === "any" && target && !/instead/i.test(text)) return { deal: "any", reply: "Yes, the search already covers leases and purchases, new and used." };
  if (!target || target === current) return target === current ? { deal: current, reply: `Yes, the search already covers ${target === "used" ? "used purchases" : target === "lease" ? "leases" : "new purchases"}.` } : null;
  if (/instead/i.test(text) || !current) return { deal: target, reply: `Yes. I've switched the search to ${target === "used" ? "used purchases" : target === "lease" ? "leases" : "new purchases"}.` };
  return { deal: "any", reply: `Yes. I've added ${target === "used" ? "used purchases" : target === "lease" ? "leases" : "new purchases"}, so leases and purchases are compared together by true monthly cost.` };
}
/** The notices of the last applyAnswer (shown before the next question, or alone when the intake is done). */
export const turnNotices = (s) => s?.meta?.notices ?? [];

function applyAnswerCore(search, answer) {
  const s = clone(search);
  s.meta.notices = [];
  const slot = s.meta.pending;
  if (slot && !s.meta.asked.includes(slot)) s.meta.asked.push(slot);
  s.meta.pending = null;
  const isText = answer && typeof answer === "object" && !Array.isArray(answer) && "text" in answer;
  if (isText) {
    // The user's own question ("what does due at signing mean?") is never an answer: the same slot is asked again
    // (the caller shows questionReplies() first). Any answering part next to the question is still applied.
    const dq = dealQuestion(String(answer.text ?? ""), s.deal);
    if (dq) { s.deal = dq.deal; s.meta.deal_reply = dq.reply; }
    const { questions, rest } = splitQuestions(String(answer.text ?? ""));
    if (questions.length && (!rest || FILLER.test(rest))) { s.meta.pending = slot; s.meta.asked = search.meta.asked.slice(); return s; }
    if (questions.length) answer = { text: rest };
  }
  if (isText && slot && SKIP.test(String(answer.text ?? ""))) return followArea(search, skip(s, slot));
  if (!isText && (answer === "skip" || answer === null || answer === undefined)) return slot ? skip(s, slot) : s;
  const apply = (x) => {
    if (isText) return applyFree(x, slot, String(answer.text ?? ""));
    for (const v of [].concat(answer)) applyValue(x, slot, v);
    return x;
  };
  if (!slot || !SLOTS[slot]) return followArea(search, apply(s));
  // The answered slot owns its fields: apply to a copy with that slot cleared, so a new value REPLACES the old one
  // (Edit). If the answer gives no usable value for the slot, keep the old value and only take volunteered facts.
  // an area answer that ADDS ("also 90012") keeps the old parts: apply without clearing the slot
  if (slot === "area" && isText && ADD_AREA.test(String(answer.text ?? ""))) { const x = followArea(search, apply(s)); if (SLOTS.area.filled(x)) return x; }
  const fresh = apply(clearSlot(clone(s), slot));
  if (SLOTS[slot].filled(fresh)) { fresh.meta.skipped = fresh.meta.skipped.filter((k) => k !== slot); return followArea(search, fresh); }
  const kept = followArea(search, apply(s));
  // a correction to OTHER fields ("actually make it used" at the miles question) is not a miss: ask a required slot again
  if ((SLOTS[slot].required(kept) || (isText && correctionCue(answer.text))) && describeChanges(search, kept, slot).length) { kept.meta.pending = slot; kept.meta.asked = kept.meta.asked.filter((k) => k !== slot || search.meta.asked.includes(k)); return kept; }
  return settle(kept, slot);
}
const FILLER = /^(i'?m sorry|sorry|no idea|honestly|no idea honestly|hmm+|ok(ay)?|um+|uh+|well|idk|not sure|so|and|also|quick question|one question|wait|hi|hey|thanks)[\s,.!]*$/i;

/** Sales tax follows the area unless the user typed their own rate (a rate equal to the old area's estimate is ours). */
function followArea(before, s) {
  // the area or the deal changed (a lease can be taxed differently from a purchase)
  if (JSON.stringify(before.area?.include ?? []) === JSON.stringify(s.area?.include ?? []) && before.deal === s.deal) return s;
  const oldEst = taxInfo(before)?.rate ?? null;
  if (before.tax_rate === null || before.tax_rate === oldEst || s.tax_rate === null) s.tax_rate = areaTaxRate(s);
  return s;
}

/** The answer left a required slot empty: ask once more in other words, then fill a default and note it on the summary. */
function settle(s, slot) {
  if (SLOTS[slot].filled(s)) return s;
  if (slot === "area" && s.meta.ask_place) return s;          // "which Pasadena?" is the next question, not a miss
  // an optional question is asked once: an answer that doesn't fill it counts as "skip" (never asked again)
  if (!SLOTS[slot].required(s)) { if (!s.meta.skipped.includes(slot)) s.meta.skipped.push(slot); if (slot === "credit") s.credit_tier = "skip"; return s; }
  s.meta.clarified ??= []; s.meta.notes ??= {};
  if (!s.meta.clarified.includes(slot)) { s.meta.clarified.push(slot); return s; }
  const note = DEFAULTS[slot]?.(s);
  if (note) { if (!s.meta.defaulted.includes(slot)) s.meta.defaulted.push(slot); s.meta.notes[slot] = note; }
  return s;
}

function clearSlot(s, slot) {
  const reset = {
    deal: () => { s.deal = null; },
    vehicles: () => { s.vehicles = []; s.body = []; s.open_to_any = false; },
    brands: () => { s.vehicles = []; s.open_to_any = false; s.avoid_makes = []; },
    area: () => { s.meta.hint_state = areaState(s); s.area = { include: [], exclude: [], text: null, zip: null, radius_miles: null }; s.tax_rate = null; s.meta.defaulted = s.meta.defaulted.filter((k) => k !== "area"); },
    miles: () => { s.miles_per_year = null; },
    budget: () => { s.budget = { max_monthly: null, max_due: null, max_out_the_door: null }; },
    eligibility: () => { s.eligible_for = []; },
    financing: () => { s.financing = { ...s.financing, type: null }; },
    credit: () => { s.credit_tier = null; },
    used_prefs: () => { s.used = { max_mileage: null, min_year: null, cpo_only: null, accident_free: null }; },
    money_down: () => { s.money_down = null; },
    term: () => { s.term = null; },
    must_haves: () => { s.must_haves = []; },
    timing: () => { s.timing = null; },
    trade_in: () => { s.trade_in = null; },
  };
  reset[slot]?.();
  return s;
}

function skip(s, slot) {
  if (SLOTS[slot]?.required(s)) {           // a required slot can't be skipped: use its default now (area: ask once more)
    s.meta.clarified ??= []; s.meta.notes ??= {};
    if (!s.meta.clarified.includes(slot)) s.meta.clarified.push(slot);
    return settle(s, slot);
  }
  if (!s.meta.skipped.includes(slot)) s.meta.skipped.push(slot);
  if (slot === "credit") s.credit_tier = "skip";
  return s;
}

function applyValue(s, slot, v) {
  if (v && typeof v === "object") {               // structured chips
    for (const [k, x] of Object.entries(v)) {
      if (k in s.budget) s.budget[k] = x;
      else if (k === "radius_miles") setRadius(s, x);
      else if (k === "area" && x && typeof x === "object") {     // a whole area (the map picker): replaces the old one
        const na = normalizeArea(x, { keepText: true });
        s.area = { include: [], exclude: [], text: null, zip: null, radius_miles: null };
        if (na.area.include.length) { addAreaParts(s, na.area); s.area.text = na.area.text ?? (GEO ? s.area.text : "Area drawn on the map"); }
      }
      else if (["region", "city", "county", "zip", "polygon"].includes(k) && slot === "area") {
        if (s.meta.ask_place) { s.area.include = []; s.area.exclude = []; delete s.meta.ask_place; }
        addAreaParts(s, { include: [Object.fromEntries(Object.entries(v).filter(([kk]) => ["city", "state", "radius_miles", "region", "county", "zip", "polygon"].includes(kk)))], exclude: [] });
        break;
      }
      else if (k in s.used) s.used[k] = x;
    }
    return;
  }
  switch (slot) {
    case "deal": if (DEALS.includes(v)) s.deal = v; break;
    case "vehicles": case "brands":
      if (v === "any") s.open_to_any = true;
      else if (BODIES.includes(v)) { if (!s.body.includes(v)) s.body.push(v); }
      else mergeParsed(s, parseQuery(String(v)));
      break;
    case "miles": s.miles_per_year = Number(v); break;
    case "eligibility": if (PROGRAMS.includes(v) && !s.eligible_for.includes(v)) s.eligible_for.push(v); break;
    case "financing": if (FINANCING.includes(v)) s.financing.type = v; break;
    case "credit": if (CREDIT_TIERS.includes(v)) s.credit_tier = v; break;
    case "money_down": if (MONEY_DOWN.includes(v)) s.money_down = v; break;
    case "term": s.term = v === "any" ? "any" : Number(v); break;
    case "must_haves": if (MUST_HAVES.includes(v) && !s.must_haves.includes(v)) s.must_haves.push(v); break;
    case "timing": if (TIMING.includes(v)) s.timing = v; break;
    case "trade_in": s.trade_in = v === true || v === "true" || v === "yes"; break;
    default: break;
  }
}

/** Free text: the parser picks up volunteered facts, then slot-specific words. */
function applyFree(s, slot, text) {
  text = fromSpanish(text).text;
  // "I own a 2015 Honda Pilot, maybe I trade in": the trade-in, never a car to buy
  const tr = tradeInFact(text);
  if (tr) { text = text.replace(tr.span, " "); s.trade_in = tr.car ? { ...tr.car, tentative: tr.tentative } : true; }
  // "my old car was a 2009 Camry, I don't want another" / "remove the Camry": exclusions and past cars come out first,
  // so they are never added as wanted vehicles
  const owned = ownershipFact(text);
  if (owned?.span) text = text.replace(owned.span, " ");             // "wife owns a 2019 CR-V": a loyalty fact, not a wanted CR-V
  if (restoreCue(text)) for (const it of parseQuery(text).items.filter((i) => i.make)) {   // "you dropped the F-150 and Ram"
    s.avoid_models = s.avoid_models.filter((a) => !(a.make === it.make && (a.model === (it.model ?? null) || !it.model)));
    s.avoid_makes = s.avoid_makes.filter((m) => m !== it.make);
  }
  const ex = extractExclusions(text);
  for (const a of ex.avoid) {
    if (a.model) { if (!s.avoid_models.some((x) => x.make === a.make && x.model === a.model)) s.avoid_models.push(a); s.vehicles = s.vehicles.filter((v) => !(v.make === a.make && v.model === a.model)); }
    else { if (!s.avoid_makes.includes(a.make)) s.avoid_makes.push(a.make); s.vehicles = s.vehicles.filter((v) => v.make !== a.make); }
  }
  const raw = text;
  text = ex.text;
  const t = text.toLowerCase();
  // the area first, from the place words themselves (the general parser's area guess is only a fallback)
  if (slot === "area" || (!s.area.include?.length && AREA_CUE.test(text))) {
    const phrase = slot === "area" ? text : areaPhrase(text);
    const a = phrase && areaFromText(phrase, { hintState: areaState(s) });
    if (a?.ambiguous?.length) s.meta.ask_place = a.ambiguous[0];
    else if (a?.include?.length) delete s.meta.ask_place;
    delete s.meta.hint_state;
    if (a && a.include.length) { if (!(slot === "area" && ADD_AREA.test(text))) { s.area.include = []; s.area.exclude = []; } addAreaParts(s, a); }
    else if (slot === "area") {
      const rad = /\b(\d{1,3})\s*(?:mi|miles)\b/i.exec(text);
      if (rad && Number(rad[1]) <= 300) setRadius(s, Number(rad[1]));
      const left = text.replace(/\b(within|up to)?\s*\d{1,3}\s*(mi|miles)\b/gi, "").replace(/[^\w\s,.'-]/g, " ").trim();
      // kept for the summary and a later default, but only if it could be a place: "at home", "we have a Toyota",
      // "it help me" are not places
      if (left && !SKIP.test(left) && !NOT_A_PLACE.test(left) && left.split(/\s+/).length <= 6) s.area.text = left.slice(0, 80);
    }
  }
  const q = parseQuery(text);
  if (slot !== "budget" && !MONEY_CONTEXT.test(text)) q.budget = {};          // "under 25k" at the miles question is miles, not a price
  mergeParsed(s, q);
  // "$0 due", "zero down", "nothing down": as little as possible up front, and nothing due at signing
  // "nothing down" / "zero down" = no cash down payment (the first month, fees and taxes are still due): a preference, not a
  // $0 due-at-signing cap. Only an explicit "$0 due (at signing)" caps what's due at signing.
  if (/\b(?:zero|nothing|no money|\$\s?0)\s*(?:down|up ?front)\b|\bas little (?:down )?as possible\b|\bnothing down\b/i.test(text)) s.money_down = "minimum";
  if (/\$\s?0\s*(?:due|at signing)\b|\b(?:zero|nothing) (?:due )?at signing\b/i.test(text)) { s.money_down = "minimum"; s.budget.max_due = 0; }
  // unsure between leasing and buying ("not sure if i should lease or buy"): all modes, never a silent lease
  if (/\b(?:not sure|unsure|don'?t know|idk|undecided|either|wondering)\b[^.?!]{0,30}\b(?:lease or buy|buy or lease|lease or (?:finance|purchase)|leasing or buying)\b/.test(t)) s.deal = "any";
  // "i have like 1500", "i have 1500 to put down", "i have $2k saved": cash for due at signing (money down)
  const cash = /\bi(?:'ve| have)\s+(?:got\s+)?(?:like|about|around|maybe|only|just)?\s*\$?(\d{1,2},\d{3}|\d{3,5}|\d{1,2}(?:\.\d)?\s?k)\b(?!\s*(?:miles|mi\b|k miles|kids|cars|credit|score|a month|\/\s?mo|per month|monthly))(?:\s*(?:to put down|down|saved|for (?:a |the )?down(?: payment)?|in cash|cash|to spend up ?front|up ?front))?/i.exec(text);
  if (cash && slot !== "miles" && slot !== "credit") {
    const n = /k$/i.test(cash[1].trim()) ? Math.round(parseFloat(cash[1]) * 1000) : Number(cash[1].replace(/,/g, ""));
    if (n >= 300 && n <= 30000 && (s.budget.max_due == null || correctionCue(text) || /down|saved|cash|up ?front/i.test(cash[0]))) { s.budget.max_due = n; if (!s.money_down) s.money_down = "some"; }
  }
  // "new or used, lease or buy", "open to anything", "either": all modes, compared by true monthly cost
  if ((/\b(?:new or used|used or new)\b.*\b(?:lease|buy)|\b(?:lease or buy|buy or lease)\b.*\b(?:new|used)\b|\b(?:all|any) of (?:them|those|these)\b|\b(?:either|both)(?: way| works| is fine)?\b|\bshow me all\b/.test(t) && (!s.deal || slot === "deal" || /\b(?:new or used|used or new|lease or buy|buy or lease)\b/.test(t)) || (slot === "deal" && /\b(open to anything|whatever works|doesn'?t matter|no preference|not sure which)\b/.test(t)))) s.deal = "any";
  if (!s.deal) {
    if (/\blease|leasing\b/.test(t)) s.deal = "lease";
    else if (/\b(used|pre[- ]?owned|cpo)\b/.test(t)) s.deal = "used";
    else if (/\b(buy|new|purchase|finance)\b/.test(t)) s.deal = "new";
  }
  for (const [b, re] of Object.entries(BODY_WORDS)) if (re.test(t) && !s.body.includes(b)) s.body.push(b);
  if ((slot === "vehicles" || slot === "brands") && (/\b(anything|any (brand|make|car)|open|don'?t care|no preference)\b/.test(t) || (VAGUE_CAR.test(t) && !s.vehicles.length && !s.body.length))) {
    s.open_to_any = true;
    if (VAGUE_CAR.test(t) && slot === "vehicles") { s.meta.notes ??= {}; s.meta.notes.vehicles = "Open to any car for now (you weren't sure). Name a model or type to narrow it."; }
  }
  // corrections outside the question on screen: deal type, yearly miles, budget, area
  applyCorrections(s, slot, raw, text);
  if (slot === "miles" && !s.miles_per_year) {
    // "$2,500 due at signing" or "$25k" is money, never miles: drop money amounts first
    const t2 = text.replace(/\$\s?[\d,.]+\s*k?\b|\b[\d,.]+\s*k?\s*(?:dollars|bucks|\/\s?mo|a month|per month|monthly|due|down|at signing|up ?front|total|out the door|otd)\b/gi, " ");
    const n = /(\d{1,2}(?:[.,]\d)?)\s*k\b|(\d{1,2},\d{3}|\d{4,5})/i.exec(t2);
    if (n) { const v = n[1] ? Math.round(parseFloat(n[1].replace(",", ".")) * 1000) : Number(n[2].replace(",", "")); if (v >= 1000 && v <= 60000) s.miles_per_year = v; }
  }
  if (slot === "budget") setBudget(s, text, false);
  // brand ownership: a FACT for the loyalty slot; whether it qualifies is the dealer's call (never judged here)
  const own = owned;
  if (own) {
    if (!s.eligible_for.includes("loyalty")) s.eligible_for.push("loyalty");
    for (const m of own.makes) if (!s.loyalty_makes.includes(m)) s.loyalty_makes.push(m);
    if (!s.loyalty_basis || own.basis === "self") s.loyalty_basis = own.basis;
  }
  // "none", "I don't own a car": no programs. Clears what was there; only programs named outright are added back below.
  const negated = slot === "eligibility" && isNoneAnswer(t);
  if (negated) { s.eligible_for = []; s.loyalty_makes = []; s.loyalty_basis = null; }
  if (slot === "eligibility" || /\b(loyalty|already (own|lease)|military|veteran|college grad|recent grad|graduate|first responder|conquest)\b/.test(t)) {
    const add = (p) => { if (!s.eligible_for.includes(p)) s.eligible_for.push(p); };
    if (!negated && /\b(loyalty|already (own|lease)|own a|lease a|my (wife|husband|partner|household|family))\b/.test(t) && slot === "eligibility") add("loyalty");
    if (/\bconquest|competing|other brand\b/.test(t)) add("conquest");
    if (/\b(college|grad(uate)?)\b/.test(t)) add("college_grad");
    if (/\b(military|veteran|active duty)\b/.test(t)) add("military");
    if (/\b(first responder|police|firefighter|nurse|emt)\b/.test(t)) add("first_responder");
  }
  if (slot === "credit") {
    const n = /\b([3-8]\d{2})\b/.exec(t);
    if (n) { const v = Number(n[1]); s.credit_tier = v >= 800 ? "800+" : v >= 740 ? "740-799" : v >= 680 ? "680-739" : "below_680"; }
    else if (/excellent|great|very good/.test(t)) s.credit_tier = "740-799";
    else if (/\bgood\b/.test(t)) s.credit_tier = "680-739";
    else if (/fair|poor|bad/.test(t)) s.credit_tier = "below_680";
    else if (/\b(?:no|don'?t (?:really )?have(?: any| a)?|never had|zero) credit(?: history| score)?\b|\bno credit\b|\bnot (?:really )?(?:any|much) credit\b/.test(t)) s.credit_tier = "no_history";
    else if (/\b(building|rebuilding|thin|starting|new to) credit|\bcredit (?:is )?(?:thin|new|building)\b|\bstudent\b/.test(t)) s.credit_tier = "building";
  }
  // thin credit volunteered anywhere ("i dont really have credit yet"): recorded without asking
  if (slot !== "credit" && !s.credit_tier) {
    if (/\b(?:no|don'?t (?:really )?have(?: any| a)?|never had|zero) credit(?: history| score)?\b|\bno credit\b/.test(t)) s.credit_tier = "no_history";
    else if (/\b(?:building|rebuilding|thin|new to) credit\b|\bcredit (?:is )?(?:thin|still building)\b/.test(t)) s.credit_tier = "building";
  }
  if (slot !== "financing" && !s.financing.type) {
    if (/\b(credit union|my (own )?bank|outside financing|pre-?approved|preapproval|own (bank|lender)|through my (bank|cu|lender))\b/.test(t)) s.financing.type = "own_bank";
    else if (/\bdealer financ|financ\w* (through|with|from|by|at) (the )?dealer(ship)?\b/.test(t)) s.financing.type = "dealer";
    else if (/\b(pay(ing)? (in |with )?cash|cash buyer|all cash|paying cash)\b/.test(t)) s.financing.type = "cash";
  }
  const apr = /(\d{1,2}(?:\.\d{1,2})?)\s*%\s*(?:apr|interest|rate)?|\b(?:apr|rate|interest)\s*(?:of|is|at|around|about)?\s*(\d{1,2}(?:\.\d{1,2})?)\s*%?/i.exec(text);
  if (apr && s.deal !== "lease") { const v = Number(apr[1] ?? apr[2]); if (v > 0 && v <= 30) { s.financing.apr = v; if (!s.financing.type || s.financing.type === "cash") s.financing.type = s.financing.type ?? "own_bank"; } }
  if (slot === "financing") s.financing.type = /cash/.test(t) ? "cash" : /bank|credit union|own/.test(t) ? "own_bank" : /dealer|financ/.test(t) ? "dealer" : s.financing.type;
  if (slot === "money_down" || /as little (down )?as possible|little (money )?down|nothing down|zero down|\$?0 down|no money down|not (put|putting) (much|anything) down|rather not put much down|minimal down/.test(t)) {
    if (/little|nothing|zero|\$?0 down|\bno money\b|minimum|minimal|\blow\b|not (put|putting) (much|anything)|rather not/.test(t)) s.money_down = "minimum";
    else if (/some|put|down|bigger|more/.test(t)) s.money_down = "some";
    else if (slot === "money_down") s.money_down = "any";
  }
  if (slot === "term") { const n = /\b(24|36|39|48|60|72)\b/.exec(t); s.term = n ? Number(n[1]) : /any|whatever|don/.test(t) ? "any" : s.term; }
  // must-haves: at the must-haves question, every match; elsewhere the unambiguous ones ("third row", "4x4", "tow package")
  for (const [k, re] of Object.entries(MUST_WORDS)) if ((slot === "must_haves" || !["ev", "long_range", "hybrid"].includes(k)) && re.test(t) && !s.must_haves.includes(k)) s.must_haves.push(k);
  if (slot === "used_prefs" || s.deal === "used") {
    // "max 60k miles", "under 60,000 miles", "2019 or newer": captured from any message of a used search
    const lim = slot === "used_prefs" ? "" : "(?:max(?:imum)?|under|below|less than|up to|no more than|<)\\s*";
    const mi = new RegExp(`${lim}(\\d{1,3})\\s?k\\s*(?:mi\\b|miles)|${lim}(\\d{1,3},\\d{3})\\s*(?:mi\\b|miles)`, "i").exec(text);
    if (mi) s.used.max_mileage = mi[1] ? Number(mi[1]) * 1000 : Number(mi[2].replace(",", ""));
    const yr = slot === "used_prefs" ? /\b(20[0-3]\d)\b/.exec(text) : /\b(20[0-3]\d)\s*(?:or newer|or later|and (?:newer|up|later)|\+)|\b(?:newer than|at least a|no older than|from)\s*(20[0-3]\d)\b/i.exec(text);
    if (yr) s.used.min_year = Number(yr[1] ?? yr[2]);
    if (/\bcpo|certified\b/i.test(text)) s.used.cpo_only = true;
    if (/no accidents?|accident[- ]free|clean (history|carfax)/i.test(text)) s.used.accident_free = true;
  }
  for (const m of text.matchAll(/\bhttps?:\/\/[^\s,;"'<>]+/gi)) {      // links the user typed: dealer sites to search
    const u = m[0].replace(/[.)]+$/, "");
    if (s.dealer_urls.length < 40 && !s.dealer_urls.includes(u)) s.dealer_urls.push(u);
  }
  if (slot === "timing") s.timing = /week|asap|now|today/.test(t) ? "this_week" : /month/.test(t) ? "this_month" : "flexible";
  if (slot === "trade_in" && !tr) s.trade_in = /\b(yes|yeah|yep|trade|maybe|probably)\b/.test(t) && !/\bno\b/.test(t);
  if (s.tax_rate === null) s.tax_rate = areaTaxRate(s);
  return s;
}

// Vague car answers ("idk whatever is cheapest", "something cheap and reliable"): open to anything, never a fake model.
const VAGUE_CAR = /\b(idk|i ?d(on'?t| not) know|not sure|no idea|whatever|anything|cheapest|something (cheap|reliable|good|affordable|basic|simple)|doesn'?t matter|surprise me|you (pick|choose|decide))\b/;
/** A "none of these" answer to the programs question. */
export const isNoneAnswer = (text) => /^\s*(none|no|nope|nothing|n\/?a|not really|neither|nah)\b|\bnone of (these|those|them|the above)\b|\b(don'?t|do not|doesn'?t|does not|never|no longer)\s+(own|have|lease|drive|qualify|apply)\b/i.test(String(text ?? ""));

// ---- corrections ---------------------------------------------------------------------------------------------
/** Money amounts -> budget. Numbers inside model names ("RAV4") or years never count (budgetNumbers). */
/** A trade-in in the text: { span, car: {year, make, model} | null, tentative }. The span is removed before parsing. */
export function tradeInFact(text) {
  const t = String(text ?? "");
  if (!/\btrad(e|ing)[- ]?(it )?in\b|\btrade (it|my|the|a)\b|\bto trade\b/i.test(t)) return null;
  const sentence = (t.match(/[^.;!?]+/g) ?? [t]).find((x) => /\btrad(e|ing)/i.test(x)) ?? t;
  const tentative = /\b(maybe|might|probably|possibly|thinking|considering|perhaps|tal vez|quiz[aá]s)\b/i.test(sentence);
  // the car the shopper has: after "have / own / my / got / drive", up to the trade words
  const m = /\b(?:i|we)\s+(?:also\s+)?(?:have|own|got|drive)\s+(?:a|an|my|the)?\s*([^.;!?]*?)(?=,|\s+(?:and\s+)?(?:maybe|might|probably|i'?ll|i will|i would|to|for|that i|which)\b|\s+trad|$)|\bmy\s+((?:(?:19|20)\d{2}\s+)?[a-z][\w-]*(?:\s+[\w-]+)?(?:\s+(?:19|20)\d{2})?)/i.exec(sentence);
  const what = m ? (m[1] ?? m[2]) : sentence;
  // several cars named ("a Toyota at home and a Honda Pilot to trade in"): the one closest to the trade words
  const items = parseQuery(what).items.filter((i) => i.make);
  const it = items.sort((x, y) => (x._at ?? 0) - (y._at ?? 0)).at(-1);
  if (!it) return { span: "", car: null, tentative };
  const low = sentence.toLowerCase();
  const at = Math.max(low.lastIndexOf(it.make.toLowerCase(), it.model ? low.lastIndexOf(it.model.toLowerCase()) : low.length), it.model ? -1 : low.lastIndexOf(it.make.toLowerCase()));
  const start = at >= 0 ? at : low.lastIndexOf((it.model ?? it.make).toLowerCase());
  const tail = sentence.slice(start);
  const end = /trad(?:e|ing)[- ]?(?:it\s+)?in\b|\btrade\b/i.exec(tail);
  // "...Pilot maybe I trade in": up to the trade words; "trade in my 2018 Civic for a new Accord": the car's own words only
  const carEnd = it.model ? tail.toLowerCase().indexOf(it.model.toLowerCase()) + it.model.length : it.make.length;
  const chunk = end ? tail.slice(0, end.index + end[0].length) : tail.slice(0, Math.max(carEnd, it.make.length)).replace(/\s+(?:19|20)\d{2}$/, "") + (/^\s+(?:19|20)\d{2}\b/.exec(tail.slice(carEnd))?.[0] ?? "");
  const year = /\b((?:19|20)\d{2})\b/.exec(chunk)?.[1] ?? /\b((?:19|20)\d{2})\s+$/.exec(sentence.slice(0, start))?.[1];
  const car = { year: year ? Number(year) : null, make: it.make, model: it.model ?? null };
  return { span: chunk, car, tentative };
}

function setBudget(s, text, override) {
  const nums = budgetNumbers(text);
  if (!nums.length) return;
  const b = s.budget;
  const monthly = nums.find((x) => x.kind === "monthly") ?? nums.find((x) => x.kind === null && x.n < 3000);
  const due = nums.find((x) => x.kind === "due") ?? (s.deal === "lease" && /down|due|signing|up ?front/i.test(text) ? nums.find((x) => x !== monthly && x.kind === null) : null);
  const total = nums.find((x) => x.kind === "total") ?? nums.find((x) => x.kind === null && x.n >= 3000 && s.deal !== "lease");
  if (monthly && (override || !b.max_monthly) && (s.deal === "lease" || !total || monthly.kind === "monthly")) b.max_monthly = monthly.n;
  if (due && (override || !b.max_due)) b.max_due = due.n;
  if (total && (override || !b.max_out_the_door) && s.deal !== "lease") b.max_out_the_door = total.n;
}
const DEAL_OF = (t) => { const x = t.replace(/\bnot (a |to |the )?(lease|leasing|buy(ing)?|used|new|purchase)\b/g, " ").replace(/\binstead of \w+ing\b/g, " ");
  return /\b(used|pre[- ]?owned|cpo)\b/.test(x) ? "used" : /\bleas(e|ing)\b/.test(x) ? "lease" : /\b(buy|purchase|new|finance)\b/.test(x) ? "new" : null; };
function applyCorrections(s, slot, raw, text) {
  const t = text.toLowerCase();
  const cue = correctionCue(raw);
  if (s.deal && cue && slot !== "deal") { const d = DEAL_OF(t); if (d && d !== s.deal) s.deal = d; }
  const mm = /(?<!max(?:imum)?\s|under\s|below\s|less than\s|up to\s)\b(\d{1,2}(?:\.\d)?)\s*k\s*(?:mi\b|miles)|(?<!max(?:imum)?\s|under\s|below\s|less than\s|up to\s)\b(\d{1,2},\d{3}|\d{4,5})\s*(?:mi\b|miles)/i.exec(text);
  if (mm && slot !== "miles" && slot !== "used_prefs" && s.deal !== "used" && (cue || !s.miles_per_year)) {
    const v = mm[1] ? Math.round(parseFloat(mm[1]) * 1000) : Number(mm[2].replace(",", ""));
    if (v >= 1000 && v <= 60000) s.miles_per_year = v;
  }
  if (slot !== "budget" && (cue || /\bbudget\b/i.test(t)) && /(\$|\/\s?mo|a month|per month|monthly|at signing|due|down|budget)/i.test(t)) setBudget(s, text, true);
  if (slot !== "area" && cue && GEO) {
    const m = /\b(?:make it|change (?:it|the area|the location|location|area|that) to|move it to|switch (?:it )?to|search (?:in|near|around)|actually(?: in| near)?|instead(?: of \w+)?,?)\s+(.+?)(?:\s+instead)?[.!]?$/i.exec(text.replace(/^\s*(?:(?:actually|wait|no|oh|um+|hmm+|sorry|ok(?:ay)?)[,\s]+)+(?=make it|change|move|switch|search)/i, ""));
    const phrase = m?.[1]?.replace(/^(?:make it|change (?:it|the area|the location|location|area|that) to|move it to|switch (?:it )?to)\s+/i, "");
    if (phrase && !/\b(used|new|lease|leasing|buy|miles?|budget|month|mo|down|credit|grand|k)\b|\$|\d{3,}(?!\d)/i.test(phrase.replace(/\b\d{5}\b/g, ""))) {
      const a = areaFromText(phrase);
      if (a?.include.length) { s.area.include = []; s.area.exclude = []; addAreaParts(s, a); }
    }
  }
}

// ---- areas ---------------------------------------------------------------------------------------------------
const NOT_A_PLACE = /\b(at home|in the family|household|we have|i have|i own|we own|already|help|my (wife|husband|mom|dad|car)|toyota|honda|ford|chevy|nissan|hyundai|kia)\b|\?/i;
const ADD_AREA = /^\s*(and|also|plus|add)\b|\b(also|as well|too|in addition)\b/i;
const AREA_CUE = /\b(\d{5}|near|around|in|within|close to|excluding|except)\b/i;
/** The place words in a longer message ("lease a civic near Fresno under 400" -> "near Fresno"). */
function areaPhrase(text) {
  const m = /\b(?:within\s+\d{1,3}\s*(?:mi|miles)\s+(?:of|from)|near|around|close to|in(?!\s+(?:a|an|the\s+(?:next|month|week))\b))\s+(.+)$/i.exec(text) ?? /\b(\d{5})\b/.exec(text);
  if (!m) return null;
  return m[0].replace(/(\b(under|below|less than|max|for|with|by|at|budget|lease|leasing|buy|financ\w*|around \$)\b|\$|,?\s*\b\d{1,3}(\.\d+)?\s*k\b|,?\s*\b\d{1,3},\d{3}\b).*$/i, "").replace(/[.!?]+$/, "").trim() || null;
}
const LOOSE_REGIONS = { "bay area": "bay_area", "sf bay area": "bay_area", "southern california": "socal", socal: "socal", "northern california": "norcal", norcal: "norcal", "central valley": "central_valley", "inland empire": "inland_empire" };
/** Text -> { include, exclude, text } or null. With geography loaded: the full parser (validated). Without: a loose parse. */
export function areaFromText(text, { hintState = null } = {}) {
  const t = String(text ?? "").trim();
  if (!t) return null;
  if (GEO) { const a = parseAreaText(t, GEO, { hintState }); return a ? { ...plainArea(a), ...(a.ambiguous ? { ambiguous: a.ambiguous } : {}) } : null; }
  const [inc, ...exc] = t.split(/\b(?:excluding|except(?: for)?|but not|not including|minus|without|other than)\b/i);
  const rad = /\b(\d{1,3})\s*(?:mi|miles)\b/i.exec(t);
  const part = (x) => {
    const y = x.replace(/\b(within|up to)?\s*\d{1,3}\s*(mi|miles)\s*(radius\s*)?(of|from|around)?|\b(near|around|in|the|close to)\b/gi, " ").replace(/\s+/g, " ").trim().replace(/^,|,$/g, "").trim();
    if (!y) return null;
    const z = /\b(\d{5})\b/.exec(y);
    if (z) return { zip: z[1], radius_miles: rad ? Number(rad[1]) : 50 };
    const cm = /^(.+?)\s+county(?:,?\s+(.+))?$/i.exec(y);
    if (cm) return { county: cm[1], ...(cm[2] && stateCode(cm[2]) ? { state: stateCode(cm[2]) } : {}) };
    const cs = /^(.+?),?\s+([A-Za-z]{2})$/.exec(y);
    if (cs && stateCode(cs[2])) return { city: cs[1], state: stateCode(cs[2]), radius_miles: rad ? Number(rad[1]) : 25 };
    if (stateCode(y) && y.length > 2) return { state: stateCode(y) };
    const reg = LOOSE_REGIONS[y.toLowerCase()];
    return reg ? { region: reg } : null;     // a bare name needs the geography data to be checked (it may not be a place)
  };
  const include = inc.split(/\s*(?:\band\b|&|;|\+)\s*/i).map(part).filter(Boolean);
  const exclude = exc.flatMap((x) => x.split(/\s*(?:\band\b|\bor\b|,|&|;)\s*/i)).map(part).filter(Boolean);
  return include.length ? { include, exclude, text: t.slice(0, 120) } : null;
}
function addAreaParts(s, a) {
  s.area.include = [...(s.area.include ?? []), ...a.include];
  s.area.exclude = [...(s.area.exclude ?? []), ...(a.exclude ?? [])];
  // the label is the place as understood ("Phoenix, AZ (30 mi)"), never a raw sentence fragment ("phoenix and want to")
  s.area.text = GEO ? describeArea({ include: s.area.include, exclude: s.area.exclude }, GEO)
    : (a.text ?? s.area.text ?? "").replace(/^(in|near|around|close to)\s+(the\s+)?/i, "").slice(0, 120) || null;
  if (s.area.radius_miles) for (const p of s.area.include) if ((p.zip || p.city) && !/\d+\s*(mi|miles)/i.test(a.text ?? "")) p.radius_miles = s.area.radius_miles;
  syncLegacyArea(s);
  s.meta.defaulted = s.meta.defaulted.filter((k) => k !== "area");
  if (s.meta.notes) delete s.meta.notes.area;
}
function setRadius(s, r) {
  s.area.radius_miles = r;
  for (const p of s.area.include ?? []) if (p.zip || p.city) p.radius_miles = r;
}
/** zip/radius_miles mirror a single-ZIP area for older clients. */
function syncLegacyArea(s) {
  const z = s.area.include.length === 1 && !s.area.exclude.length && s.area.include[0].zip ? s.area.include[0] : null;
  s.area.zip = z ? z.zip : null;
  s.area.radius_miles = z ? z.radius_miles ?? 50 : (s.area.include.find((p) => p.radius_miles)?.radius_miles ?? null);
}
/** A ZIP that stands for the area (tax estimate): the ZIP part, else the area's center when geography is loaded. */
function areaZip(s) {
  const z = s.area.include?.find((p) => p.zip)?.zip;
  if (z || !GEO || !s.area.include?.length) return z ?? null;
  const v = validateArea(s.area, GEO).area;
  return v?.include.length ? areaCenter(v, GEO)?.zip ?? null : null;
}
/** Tax estimate for the area (state base rate of its ZIP or center). */
export const areaTaxRate = (s) => taxInfo(s)?.rate ?? null;
/**
 * Sales tax for the search: an official local or statewide vehicle rate when the table has one (lib/vehicle-tax.mjs),
 * else the state base rate as an estimate. -> { rate, kind: "local" | "state_vehicle" | "state_estimate", note, source? } | null
 */
export function taxInfo(s) {
  const parts = s.area?.include?.length ? s.area.include.slice(0, 6) : s.area?.zip ? [{ zip: s.area.zip }] : [];
  if (!parts.length) return null;
  const infos = parts.map((p) => partTax(s, p)).filter((x) => x && x.rate != null);
  if (infos.length <= 1) return infos[0] ?? partTax(s, parts[0]);
  // an area spanning several rates ("LA and OC"): the highest, said plainly (a lower one would understate the cost)
  const rates = [...new Map(infos.map((x) => [x.rate, x])).values()];
  if (rates.length === 1) return infos[0];
  const top = rates.sort((a, b) => b.rate - a.rate)[0];
  const list = rates.map((x) => `${x.label ?? x.state ?? "part"} ${+(x.rate * 100).toFixed(3)}%`).join(", ");
  return { ...top, note: `This area spans several sales-tax rates (${list}); using the highest, ${+(top.rate * 100).toFixed(3)}%. Edit it to your own rate · estimate · check your local rate` };
}
/** Tax for one area part (taxInfo). */
function partTax(s, p) {
  const deal = s.deal ?? "new";
  const zip = p.zip ?? (s.area?.include?.length === 1 ? s.area?.zip ?? areaZip(s) : areaZip({ ...s, area: { include: [p], exclude: [] } }));
  const est = estimateTaxRate(zip);
  const state = p.state && !p.region ? p.state : GEO && p.region ? GEO.regions[p.region]?.state : est?.state;
  const countyFips = p.county && GEO ? Object.values(GEO.countyFips).find((c) => c.state === p.state && c.name.replace(/ County$/i, "") === p.county)?.fips
    : p.zip && GEO ? GEO.zipFips[p.zip] : null;
  // a county with no county-wide row: the table's city inside that county (LA County -> Los Angeles), labeled as such
  let city = p.city ?? null;
  if (!city && p.county && GEO && countyFips && !placeRow({ state, countyFips })) {
    const inCounty = PLACES_IN.filter((r) => r.state === state).find((r) => { const c = findCityGeo(r.city, r.state); return c && locateFips(c) === countyFips; });
    if (inCounty) city = inCounty.city;
  }
  const viaCity = !p.city && city ? `${p.county} County: using the rate in ${city}, its main city (other cities in the county differ). ` : "";
  const v = (city || p.county || p.zip) ? vehicleTax({ state, city, countyFips, deal }) : vehicleTax({ state, deal });
  const CHECK = " · estimate · check your local rate";
  // high-confidence official rates become the default; medium ones are offered as a suggestion next to the state rate
  if (v && v.confidence === "high") return { ...v, note: viaCity + v.note + CHECK };
  const suggestion = v && v.rate != null ? { rate: v.rate, label: v.label, source: v.source, text: `${v.label === state ? state : v.label} is about ${+(v.rate * 100).toFixed(3)}% (${v.kind === "state_vehicle" ? "statewide vehicle tax" : "official rate page"}); use it?`, note: v.note } : null;
  if (!est) return suggestion ? { rate: null, kind: "state_estimate", note: "No estimate for this area.", suggestion } : null;
  const row = deal === "lease" ? placeRow({ state, city, countyFips }) : null;
  const gap = v?.kind === "no_lease_rate" ? ` ${v.note} The state rate is used.`
    : row && row.lease == null ? ` No official lease rate for ${row.label} is in the table (incomplete); the state rate is used, and local lease taxes may apply.` : "";
  const base = est.rate === 0 ? `${est.state} has no state sales tax (0%).${gap} Some places add a local or vehicle tax`
    : `${est.state} state rate only (${+(est.rate * 100).toFixed(3)}%).${gap} Local taxes often add more`;
  const partLabel = GEO ? describeArea({ include: [p], exclude: [] }, GEO) : est.state;
  return { rate: est.rate, kind: "state_estimate", state: est.state, ...(gap && deal === "lease" ? { lease_caveat: true } : {}), label: `${partLabel} (state rate)`, note: base + CHECK, ...(suggestion ? { suggestion } : {}) };
}
const findCityGeo = (name, st) => { const l = GEO?.placeByName.get(name.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim()) ?? []; return l.find((x) => x.state === st) ?? null; };
const locateFips = (c) => { const z = GEO ? nearestZipOf(c) : null; return z ? GEO.zipFips[z] : null; };
/** Clean an area from outside (the LLM, an older client): old {zip, radius_miles} shape -> include; invalid parts dropped. */
export function normalizeArea(area, { keepText = false } = {}) {
  const a = area && typeof area === "object" && !Array.isArray(area) ? area : {};
  let include = Array.isArray(a.include) ? a.include : [], exclude = Array.isArray(a.exclude) ? a.exclude : [];
  if (!include.length && /^\d{5}$/.test(String(a.zip ?? ""))) include = [{ zip: String(a.zip), radius_miles: Number(a.radius_miles) || 50 }];
  const dropped = [];
  if (GEO) {
    const v = validateArea({ include, exclude, text: a.text ?? null }, GEO);
    dropped.push(...v.errors);
    ({ include, exclude } = plainArea(v.area));
  }
  const text = typeof a.text === "string" ? a.text.trim().replace(/^(in|near|around|close to)\s+(the\s+)?/i, "").slice(0, 120) : "";
  // the model's text may be a sentence fragment: with geography loaded the label is rebuilt from the parts it placed
  const label = !keepText && GEO && include.length ? describeArea({ include, exclude }, GEO) : text || null;
  const out = { include, exclude, text: label, zip: null, radius_miles: null };
  const tmp = { area: out }; syncLegacyArea(tmp);
  return { area: out, dropped };
}
/** The state the conversation already points at (an earlier area or ZIP): it settles an ambiguous city name. */
function areaState(s) {
  const p = (s.area?.include ?? []).find((x) => x.state || x.region || x.zip);
  if (!p && s.meta?.hint_state) return s.meta.hint_state;
  if (p?.state) return p.state;
  if (p?.region && GEO) return GEO.regions[p.region]?.state ?? null;
  if (p?.zip) return estimateTaxRate(p.zip)?.state ?? null;
  return null;
}
/** Plain words for the area (summary card, results header). */
export const areaLabel = (s) => (s.area.include?.length ? describeArea(s.area, GEO) : s.area.zip ? `${s.area.zip} (${s.area.radius_miles ?? 50} mi)` : s.area.text) || null;

// ---- validation ----------------------------------------------------------------------------------------------
const HOUSEHOLD = "mom|mother|dad|father|parents?|wife|husband|spouse|partner|son|daughter|sister|brother|household|family|roommate|grandma|grandpa|fianc[eé]e?";
/** "my mom has a honda" -> { basis: "household", makes: ["Honda"] }; "I have a Toyota" -> { basis: "self", ... }. A fact, not a ruling. */
export function ownershipFact(text) {
  const t = String(text ?? "");
  const hh = new RegExp(`\\b(?:(?:my|our)\\s+)?(?:${HOUSEHOLD})\\s+(?:currently\\s+|already\\s+|still\\s+)?(?:has|have|owns?|leases?|drives?|got)\\s+(?:an?\\s+|the\\s+|her\\s+|his\\s+|their\\s+)?(?:(?:19|20)\\d{2}\\s+)?([a-z][a-z0-9-]*(?:\\s+[a-z0-9-]+)?)`, "i").exec(t);
  const me = /\b(i|we)\s+(?:currently\s+|already\s+|still\s+)?(?:own|have|lease|drive)\s+(?:already\s+)?(?:an?\s+|the\s+)?(?:(?:19|20)\d{2}\s+)?([a-z][a-z0-9-]*(?:\s+[a-z0-9-]+)?)(\s+(?:at home|in the family|in our family|in the household))?/i.exec(t);
  const atHome = me && (/^we$/i.test(me[1]) || me[3] || /^\s*(?:at home|in the family|in our family|in the household)\b/i.test(t.slice(me.index + me[0].length)) || /\b(?:at home|in the family|in our family|in the household)\b/i.test(t.slice(me.index, me.index + me[0].length + 16)));
  for (const [m, basis] of [[hh, "household"], [me, atHome ? "household" : "self"]]) {
    if (!m) continue;
    const makes = [...new Set(parseQuery(m === me ? m[2] : m[1]).items.map((i) => i.make).filter(Boolean))];
    if (makes.length) return Object.defineProperty({ basis, makes }, "span", { value: m[0] });   // span: not part of the public shape
  }
  return null;
}
/** Model text that rules on eligibility or states program rules. The intake never does that; the dealer confirms. */
const JUDGMENT = /\b(won'?t|wouldn'?t|doesn'?t|does not|will not|would not|probably (won'?t|doesn'?t|not)|unlikely to) (count|qualify|apply|be eligible)\b|\b(not|isn'?t|aren'?t|won'?t be) eligible\b|\bineligible\b|\bdoesn'?t qualify\b|\b(usually|typically|generally|normally) (requires?|needs?|only)\b|\bonly (counts?|applies) if\b|\bmust be (in )?your (own )?name\b|\bprobably\b/i;
export const isJudgment = (text) => JUDGMENT.test(String(text ?? ""));

/** Sensitive data a user may volunteer (never needed, never stored): returns the kinds found. */
export function sensitiveKinds(text) {
  const t = String(text ?? "");
  const k = [];
  if (/\b\d{3}[- ]\d{2}[- ]\d{4}\b|\b(ssn|social security)\b/i.test(t)) k.push("ssn");
  if (/\b(i|we)\s+(make|earn|bring in)\b|\b(my\s+)?(income|salary|wages?)\b/i.test(t)) k.push("income");
  if (/\b(date of birth|dob|born on|birthday)\b/i.test(t)) k.push("dob");
  if (/\b(driver'?s licen[cs]e|license number|passport)\b/i.test(t)) k.push("id");
  if (/\b(bank account|routing number|card number|credit card)\b|\b(?:\d[ -]?){13,16}\b/i.test(t)) k.push("account");
  if (/\b\d{2,6}\s+[a-z0-9.]+\s+(street|st|avenue|ave|road|rd|boulevard|blvd|lane|ln|drive|dr|court|ct)\b/i.test(t)) k.push("address");
  return k;
}
export const SENSITIVE_ACK = "You don't need to share that; I've ignored it.";
/** Remove volunteered sensitive data before the text is used anywhere (rules, model, history). */
export function redactSensitive(text) {
  return String(text ?? "")
    .replace(/\b\d{3}[- ]\d{2}[- ]\d{4}\b/g, "[removed]")
    .replace(/\b(?:\d[ -]?){13,16}\b/g, "[removed]")
    .replace(/\b(my\s+)?(ssn|social security( number)?)( is)?\s*[:#]?\s*[\w-]*/gi, "[removed]")
    .replace(/\b(i|we)\s+(make|earn|bring in)\s+[^,.;]*/gi, "[removed]")
    .replace(/\b(my\s+)?(income|salary)( is)?\s+[^,.;]*/gi, "[removed]")
    .replace(/\b(date of birth|dob|born on|birthday)( is)?\s*[:#]?\s*[^,.;]*/gi, "[removed]")
    .replace(/\b\d{2,6}\s+[a-z0-9.]+\s+(street|st|avenue|ave|road|rd|boulevard|blvd|lane|ln|drive|dr|court|ct)\b[^,.;]*/gi, "[removed]");
}

/** Non-car requests (apartments, products, rentals): the intake answers with this and asks nothing. */
export const OFF_TOPIC_MESSAGE = "Car-tographer searches car deals for now: new, used or lease.";
export function isOffTopic(text) {
  // off-topic only when the text is clearly about something else (an apartment, a product, a short rental) AND
  // has no car or car-deal word at all: "not sure if I should lease or buy" is a car question
  const t = String(text ?? "");
  const q = parseQuery(t);
  if (!q.vertical || q.vertical.startsWith("car_") && q.vertical !== "car_rental") return false;
  if (q.vertical === "car_rental") return !/\b(leas(e|ing)|buy|purchase|financ)/i.test(t);
  return !q.items.some((i) => i.make) && !/\b(car|cars|suv|sedan|truck|minivan|vehicle|leas(e|ing)|financ(e|ing)|dealer|apr|msrp|trade[- ]?in|lease or buy|new or used)\b/i.test(t);
}

const SENSITIVE = /\b(ssn|social security|income|salary|date of birth|birthday|street address|home address|driver'?s licen[cs]e|bank account|password)\b/i;
export const isSensitiveQuestion = (text) => SENSITIVE.test(String(text ?? ""));

/** Strict check of a CarSearch (LLM output is checked with this). Returns problems; [] = valid. */
export function validateCarSearch(s) {
  const e = [];
  const isObj = (x) => x && typeof x === "object" && !Array.isArray(x);
  if (!isObj(s)) return ["search must be an object"];
  const top = Object.keys(emptySearch());
  for (const k of Object.keys(s)) if (!top.includes(k)) e.push(`unknown field ${k}`);
  const nn = (v, p, lo = 0, hi = Infinity) => { if (v !== null && v !== undefined && !(typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi)) e.push(`${p} must be a number ${lo}-${hi} or null`); };
  const en = (v, list, p) => { if (v !== null && v !== undefined && !list.includes(v)) e.push(`${p} must be one of ${list.join(", ")} or null`); };
  const arr = (v, p, list) => { if (!Array.isArray(v)) e.push(`${p} must be an array`); else if (list) for (const x of v) if (!list.includes(x)) e.push(`${p}: ${x} is not one of ${list.join(", ")}`); };
  en(s.deal, DEALS, "deal");
  arr(s.body, "body", BODIES); arr(s.must_haves, "must_haves", MUST_HAVES); arr(s.eligible_for, "eligible_for", PROGRAMS);
  arr(s.avoid_makes, "avoid_makes"); arr(s.loyalty_makes, "loyalty_makes");
  if (s.avoid_models !== undefined) { if (!Array.isArray(s.avoid_models) || !s.avoid_models.every((v) => isObj(v) && typeof v.make === "string" && (v.model === null || typeof v.model === "string"))) e.push("avoid_models must be a list of {make, model}"); }
  en(s.loyalty_basis, ["self", "household"], "loyalty_basis");
  arr(s.vehicles, "vehicles");
  if (Array.isArray(s.vehicles)) s.vehicles.forEach((v, i) => {
    if (!isObj(v) || typeof v.make !== "string" || !(v.model === null || typeof v.model === "string")) e.push(`vehicles[${i}] needs make (text) and model (text or null)`);
    else for (const k of Object.keys(v)) if (!["make", "model", "trim"].includes(k)) e.push(`vehicles[${i}].${k} not allowed`);
  });
  if (typeof s.open_to_any !== "boolean") e.push("open_to_any must be true/false");
  if (!isObj(s.area)) e.push("area must be an object");
  else {
    if (s.area.zip !== null && s.area.zip !== undefined && !/^\d{5}$/.test(s.area.zip)) e.push("area.zip must be 5 digits or null");
    nn(s.area.radius_miles, "area.radius_miles", 1, 300);
    if (s.area.text !== null && s.area.text !== undefined && (typeof s.area.text !== "string" || s.area.text.length > 120)) e.push("area.text must be short text");
    for (const side of ["include", "exclude"]) {
      if (s.area[side] === undefined) continue;
      if (!Array.isArray(s.area[side])) { e.push(`area.${side} must be a list`); continue; }
      if (GEO) for (const m of validateArea({ include: side === "include" ? s.area[side] : [], exclude: side === "exclude" ? s.area[side] : [] }, GEO).errors) e.push(m);
      else s.area[side].forEach((p, i) => { if (!isObj(p) || !["zip", "city", "county", "state", "region", "polygon"].some((k) => k in p)) e.push(`area.${side}[${i}] is not an area part`); });
    }
  }
  nn(s.tax_rate, "tax_rate", 0, 0.2);
  if (!isObj(s.budget)) e.push("budget must be an object"); else { nn(s.budget.max_monthly, "budget.max_monthly", 0, 10000); nn(s.budget.max_due, "budget.max_due", 0, 100000); nn(s.budget.max_out_the_door, "budget.max_out_the_door", 0, 1000000); }
  nn(s.miles_per_year, "miles_per_year", 1000, 60000);
  if (s.term !== null && s.term !== undefined && !TERMS.includes(s.term)) e.push(`term must be one of ${TERMS.join(", ")} or null`);
  en(s.money_down, MONEY_DOWN, "money_down"); en(s.credit_tier, CREDIT_TIERS, "credit_tier"); en(s.timing, TIMING, "timing");
  if (s.trade_in !== null && typeof s.trade_in !== "boolean" && !(isObj(s.trade_in) && typeof s.trade_in.make === "string")) e.push("trade_in must be true/false/null or {year, make, model, tentative}");
  if (!isObj(s.used)) e.push("used must be an object"); else { nn(s.used.max_mileage, "used.max_mileage", 0, 400000); nn(s.used.min_year, "used.min_year", 1990, 2030); }
  if (!isObj(s.financing)) e.push("financing must be an object"); else { en(s.financing.type, FINANCING, "financing.type"); nn(s.financing.apr, "financing.apr", 0, 30); }
  if (s.dealer_urls !== undefined) {
    if (!Array.isArray(s.dealer_urls) || s.dealer_urls.length > 40) e.push("dealer_urls must be a list of at most 40 URLs");
    else for (const u of s.dealer_urls) if (typeof u !== "string" || !/^https?:\/\/\S+$/i.test(u)) e.push(`dealer_urls: not an http(s) URL: ${String(u).slice(0, 60)}`);
  }
  if (!isObj(s.meta) || !Array.isArray(s.meta.asked) || !Array.isArray(s.meta.skipped)) e.push("meta.asked and meta.skipped must be arrays");
  else for (const k of [...s.meta.asked, ...s.meta.skipped, ...(s.meta.clarified ?? []), ...(s.meta.defaulted ?? [])]) if (!ORDER.includes(k)) e.push(`meta: unknown slot ${k}`);
  return e;
}

// ---- output --------------------------------------------------------------------------------------------------
/** Everything the summary card shows: each slot's value, and whether it was answered, defaulted or skipped. */
export function summary(s) {
  const st = (slot, value, dflt) => ({ slot, value: value ?? dflt ?? null,
    status: s.meta.skipped.includes(slot) ? "skipped" : (s.meta.defaulted ?? []).includes(slot) ? "default" : value !== null && value !== undefined && !(Array.isArray(value) && !value.length) ? "set" : "default",
    ...(s.meta.notes?.[slot] ? { note: s.meta.notes[slot] } : {}) });
  return [
    st("deal", s.deal), st("vehicles", s.vehicles.length ? s.vehicles.map((v) => [v.make, v.model, v.trim].filter(Boolean).join(" ")) : s.open_to_any ? ["Open to anything"] : s.body.length ? s.body : null),
    st("area", areaLabel(s)), taxRow(s),
    st("budget", s.budget), ...(applies("miles", s) ? [st("miles", s.miles_per_year, s.deal === "lease" ? 10000 : null)] : []), ...(applies("term", s) ? [st("term", s.term, "any")] : []),
    st("money_down", s.money_down, moneyDownDefault(s)), st("credit", s.credit_tier, "skip"), ...(applies("eligibility", s) ? [st("eligibility", s.eligible_for.length ? s.eligible_for : null, ["none"])] : []), st("loyalty", s.loyalty_makes.length ? `${s.loyalty_makes.join(", ")} (${s.loyalty_basis ?? "self"})` : null),
    ...(s.deal && s.deal !== "lease" ? [st("financing", s.financing.type ? ({ cash: "Cash", dealer: "Dealer financing", own_bank: "Own bank or credit union" }[s.financing.type] + (s.financing.apr ? ` · ${s.financing.apr}% APR` : "")) : null)] : []),
    ...(s.deal === "used" ? [st("used_prefs", [s.used.max_mileage ? `under ${s.used.max_mileage.toLocaleString("en-US")} miles` : null, s.used.min_year ? `${s.used.min_year} or newer` : null,
      s.used.cpo_only ? "certified pre-owned only" : null, s.used.accident_free ? "no accidents" : null].filter(Boolean).join(", ") || null, "no limits")] : []),
    st("must_haves", s.must_haves), st("timing", s.timing, "flexible"), st("trade_in", s.trade_in && typeof s.trade_in === "object" ? `${[s.trade_in.year, s.trade_in.make, s.trade_in.model].filter(Boolean).join(" ")}${s.trade_in.tentative ? " (maybe)" : ""}` : s.trade_in, false),
    // this release ships no dealer directory: without pasted dealer websites there is nothing to search
    st("dealer_urls", s.dealer_urls?.length ? s.dealer_urls : null, NO_DIRECTORY_MSG),
  ];
}

// Sales tax: an official rate for the place when the table has one, else the state base rate, labeled an estimate.
function taxRow(s) {
  const t = taxInfo(s);
  const row = { slot: "tax_rate", value: s.tax_rate ?? t?.rate ?? null, status: s.tax_rate === null || (t && s.tax_rate === t.rate) ? "default" : "set" };
  if (row.status === "default" && t) { row.note = t.note; row.tax_kind = t.kind; if (t.source) row.source = t.source; if (t.suggestion) row.suggestion = t.suggestion; }
  return row;
}

// Registration and title, per state where it is known to differ a lot from the generic estimate ($450 first year,
// $300 a year after). Estimates, not quotes: Texas registration is a flat base fee plus small local fees, not value-based.
const REGISTRATION = {
  TX: { first: 115, renewal: 82, label: "Texas: about $51 base registration + up to $31.50 local fees + $33 title, flat (estimate)" },
};
/** Registration assumptions for the search's state (also for re-pricing recorded demos in the browser). */
export function registrationFor(s) {
  const st = taxInfo(s)?.state ?? areaState(s);
  const r = REGISTRATION[st];
  return { ...(st ? { registration_state: st } : {}), ...(r ? { registration_first_year: r.first, registration_renewal: r.renewal, registration_label: r.label } : {}) };
}

/** One default for the summary card AND the search request (they must never disagree). */
export const moneyDownDefault = (s) => (s.deal === "lease" ? "minimum" : "any");

/** Body for POST /api/search (the engine's existing contract). Throws if a required slot is missing. */
export function toSearchRequest(s) {
  const miss = requiredMissing(s);
  if (miss.length) throw new Error(`still missing: ${miss.join(", ")}`);
  const vehicles = s.vehicles.filter((v) => v.model).map((v) => `${v.make} ${v.model}`);
  const makesOnly = s.vehicles.filter((v) => !v.model).map((v) => v.make);
  return {
    // an older client may set only area.zip (+ radius_miles): that is a one-part area
    mode: s.deal, area: { include: s.area.include?.length ? s.area.include : s.area.zip ? [{ zip: s.area.zip, radius_miles: s.area.radius_miles ?? 50 }] : [], exclude: s.area.exclude ?? [], text: areaLabel(s) },
    ...(s.area.zip ? { zip: s.area.zip, radius_miles: s.area.radius_miles ?? 50 } : {}), area_label: areaLabel(s),
    vehicles: vehicles.length || makesOnly.length ? [...vehicles, ...makesOnly] : undefined,
    body: s.body.length ? s.body : undefined, open_to_any: s.open_to_any || undefined, avoid_makes: s.avoid_makes.length ? s.avoid_makes : undefined,
    tax_rate: s.tax_rate ?? areaTaxRate(s) ?? 0.07,
    ...(s.deal === "lease" && taxInfo(s)?.lease_caveat && (s.tax_rate == null || s.tax_rate === areaTaxRate(s)) ? { tax_note: "Local lease taxes may apply here and aren't in this estimate; ask the dealer." } : {}),
    miles_per_year: s.miles_per_year ?? 10000,
    ...registrationFor(s),
    eligible_for: s.eligible_for, credit_tier: s.credit_tier ?? "skip", money_down: s.money_down ?? moneyDownDefault(s),
    max_monthly: s.budget.max_monthly ?? undefined, max_due: s.budget.max_due ?? undefined, max_price: s.budget.max_out_the_door ?? undefined,
    term: s.term ?? "any", must_haves: s.must_haves.length ? s.must_haves : undefined,
    used: s.deal === "used" || s.deal === "any" ? s.used : undefined, financing: s.deal !== "lease" ? s.financing : undefined, timing: s.timing ?? "flexible",
    dealer_urls: s.dealer_urls?.length ? s.dealer_urls : undefined,
  };
}

// ---- ZIP -> state -> base sales tax (estimate; local add-ons not included; always editable) --------------------
const ZIP3 = [[5,5,"NY"],[6,9,"PR"],[10,27,"MA"],[28,29,"RI"],[30,38,"NH"],[39,49,"ME"],[50,59,"VT"],[60,69,"CT"],[70,89,"NJ"],[100,149,"NY"],
  [150,196,"PA"],[197,199,"DE"],[200,205,"DC"],[206,219,"MD"],[220,246,"VA"],[247,268,"WV"],[270,289,"NC"],[290,299,"SC"],[300,319,"GA"],
  [320,349,"FL"],[350,369,"AL"],[370,385,"TN"],[386,397,"MS"],[398,399,"GA"],[400,427,"KY"],[430,459,"OH"],[460,479,"IN"],[480,499,"MI"],
  [500,528,"IA"],[530,549,"WI"],[550,567,"MN"],[570,577,"SD"],[580,588,"ND"],[590,599,"MT"],[600,629,"IL"],[630,658,"MO"],[660,679,"KS"],
  [680,693,"NE"],[700,714,"LA"],[716,729,"AR"],[730,749,"OK"],[750,799,"TX"],[800,816,"CO"],[820,831,"WY"],[832,838,"ID"],[840,847,"UT"],
  [850,865,"AZ"],[870,884,"NM"],[889,898,"NV"],[900,961,"CA"],[967,968,"HI"],[970,979,"OR"],[980,994,"WA"],[995,999,"AK"]];
const STATE_RATE = { AL:.04,AK:0,AZ:.056,AR:.065,CA:.0725,CO:.029,CT:.0635,DE:0,DC:.06,FL:.06,GA:.04,HI:.04,ID:.06,IL:.0625,IN:.07,IA:.06,KS:.065,KY:.06,
  LA:.0445,ME:.055,MD:.06,MA:.0625,MI:.06,MN:.06875,MS:.07,MO:.04225,MT:0,NE:.055,NV:.0685,NH:0,NJ:.06625,NM:.04875,NY:.04,NC:.0475,ND:.05,OH:.0575,
  OK:.045,OR:0,PA:.06,PR:.105,RI:.07,SC:.06,SD:.042,TN:.07,TX:.0625,UT:.061,VT:.06,VA:.0415,WA:.065,WV:.06,WI:.05,WY:.04 };
export function estimateTaxRate(zip) {
  if (!/^\d{5}$/.test(zip ?? "")) return null;
  const p = Number(zip.slice(0, 3));
  const st = ZIP3.find(([a, b]) => p >= a && p <= b)?.[2];
  if (!st) return null;
  return { rate: STATE_RATE[st], state: st, note: `${st} state base rate; local and vehicle-specific taxes are not included. Edit it to your exact rate.` };
}
