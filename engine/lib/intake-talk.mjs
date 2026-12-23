// Conversation helpers for the car intake (pure ES module, browser-safe; used by lib/intake-rules.mjs and the server):
//   splitQuestions(text)      -> { questions: [sentence], rest }   the user's own questions vs. the part that answers
//   questionReplies(qs, slot) -> [short plain answer]               fixed text: definitions only, no prices, no advice
//   extractExclusions(text)   -> { text, avoid: [{make, model}], past: [{make, model}] }   "I don't want another Camry"
//   correctionCue(text)       -> true for "actually…", "make it…", "instead", "i meant…", "change … to"
//   cleanBudgetText(text)     -> text with model names ("RAV4", "CX-5", "3 Series") and years removed
//   budgetNumbers(text)       -> [{ n, kind: "monthly" | "due" | "total" | null }] plausible money amounts only
//   describeChanges(a, b, skipSlot) -> ["deal: used", "added Honda CR-V", ...]  what changed outside the answered slot
import { parseQuery } from "./parse-rules.mjs";

// ---- the user's questions ------------------------------------------------------------------------------------
const REQUEST_Q = /^(?:(?:hi|hey|hello|ok|so)[,\s]+)?(?:can|could|would|will) (?:you|u) (?:please )?(?:find|search|look|show|get|check|help)|^(?:do|does) (?:you|u|anyone) (?:have|carry|know of)|^is there an?y? .*(?:lease|deal|offer)s? (?:on|for)/i;
const LEAD = /^\s*(?:(?:also|and|so|ok(?:ay)?|hey|hi|but|oh|wait|um+|well|btw|quick question|one more thing)[,\s]+)+/i;
// judgment asks are questions even without "?" ("also is ford or chevy more reliable")
const JUDGE = /\b(more reliable|less reliable|most reliable|is (it|this|that|the \w+) reliable|good buy|worth (it|buying)|better (car|truck|suv|choice|deal|buy)|which (one|is better)|should i (get|buy|lease))\b/i;
const QWORDS = /\b(what|whats|how|why|which|who|when|where|is (it|this|that|a|an|the)|are (they|these|those)|should|does|do (i|you)|can i|good (buy|deal|idea)|worth|normal|typical|better|mean|right|lease or buy|buy or lease|money factor)\b|reliab|recommend/i;
const INTERROGATIVE = /^(what|whats|what's|how|why|is|isn'?t|are|does|do|can|could|will|would|should|which|who|when|where)\b/i;
/** Split a message into its question sentences and the rest (the part that may answer the slot). */
export function splitQuestions(text) {
  const parts = String(text ?? "").match(/[^.?!]+[.?!]*/g) ?? [];
  const questions = [], rest = [];
  for (const raw of parts) {
    const p = raw.trim();
    if (!p) continue;
    // "no idea honestly, whats normal for a rav4 lease?" -> the clause after the comma is the question
    const sub = p.split(/,\s*/).map((x) => x.replace(LEAD, ""));
    const bare = p.replace(LEAD, "");
    const qi = sub.findIndex((x) => INTERROGATIVE.test(x.trim()));
    // a request phrased as a question ("can you find me a used F-150?") is a request, not a question
    if (REQUEST_Q.test(bare)) { rest.push(p); continue; }
    // a question: starts like one (or a clause after a comma does), or ends with "?" and asks something
    // ("...like a rav4 or crv??" is a request with a question mark, not a question)
    if (INTERROGATIVE.test(bare) || qi > 0 || (p.endsWith("?") && QWORDS.test(p)) || JUDGE.test(p)) {
      if (qi > 0) { rest.push(sub.slice(0, qi).join(", ")); questions.push(sub.slice(qi).join(", ")); }
      else questions.push(p);
    } else rest.push(p);
  }
  return { questions, rest: rest.join(" ").replace(/\s+/g, " ").trim() };
}

// Fixed answers: what a term means. Never a market number, never advice, never a judgment on eligibility.
const GLOSSARY = [
  [/\b(?:does|do|is|are)\s+(?:the|my|that|this|it|a|these)?\s*(?:\$?\d[\d,]*\s*(?:\/\s?mo|a month|limit|budget)?|budget|limit|payment|price|prices|offers?)\s+(?:include|including|with|before|after|plus|incl\.?)\s+(?:sales )?(?:tax|taxes|fees)\b|\bincludes? (?:sales )?tax\b|\b(?:before|after) tax\b/i,
    "Yes. Your limit is compared with the all-in monthly cost, which includes sales tax, fees and registration spread over the term. The advertised payment usually doesn't include them."],
  [/\b(?:lease or (?:buy|finance|purchase)|buy or lease|(?:should|do) i (?:lease|buy)|leasing (?:vs\.?|or|versus) buying|buying (?:vs\.?|or|versus) leasing)\b/i,
    "Leasing means paying for a car's use for a set term and mileage, then returning it; buying (cash or a loan) means you keep the car. Car-tographer can compare their true monthly cost side by side; it doesn't recommend one."],
  [/\b(?:ev|electric|federal|clean vehicle|tax) (?:tax )?credit|\b7,?500\b.*\bcredit|\bcredit\b.*\b(?:passed|pass) (?:through|on)/i,
    "Car-tographer doesn't calculate EV tax credits. Federal EV credit rules changed in 2025, so check IRS.gov and ask the dealer whether any credit or lease cash is included in an offer."],
  [/credit (check|pull|inquir)|check my credit|run my credit|hard pull|affect my (credit|score)/i,
    "No. Car-tographer only reads public dealer websites; it never runs a credit check or contacts a dealer."],
  [/why .*(credit|score)|need my credit|credit score for/i,
    "A rough credit range only helps flag deals whose advertised price assumes top-tier credit. You can skip it."],
  [/due at signing|drive[- ]?off|at signing|upfront|up front/i,
    "Due at signing is the money you pay on the day you sign: usually the first month's payment, fees and taxes, plus any down payment. It is more than just the down payment."],
  [/down payment|money down|cap(italized)? cost reduction/i,
    "A down payment is extra money you pay at the start to lower the monthly payment. On a lease it is usually lost if the car is totaled, so many people keep it low."],
  [/money factor/i, "The money factor is a lease's interest rate written as a small decimal. Multiplied by 2,400 it gives a rough APR."],
  [/acquisition fee|bank fee/i, "An acquisition fee is the leasing bank's fee for setting up the lease, often several hundred dollars. Car-tographer adds it to the true cost when the dealer lists it."],
  [/residual/i, "The residual is what the car is expected to be worth at the end of the lease. A higher residual usually means a lower payment."],
  [/disposition fee|turn[- ]?in fee/i, "A disposition fee is charged by some leasing banks when you return the car at the end of the lease."],
  [/mileage|miles (limit|allowance|cap)|over (my|the) miles|how many miles/i,
    "A lease includes a yearly mileage limit. Going over costs a per-mile charge when you return the car, so it helps to pick a limit close to what you drive."],
  [/\bterm\b|how long|months/i, "The term is how many months the lease or loan lasts, often 24 to 39 months for a lease."],
  [/loyalty|conquest/i, "A loyalty offer is a discount some makers give when someone in your household already owns or leases their brand; a conquest offer is for people switching from another brand. The dealer confirms who qualifies."],
  [/true cost|true monthly/i, "The true monthly cost spreads everything you'd pay (payments, due at signing, taxes, fees, registration) over the months you'd have the car, so offers can be compared fairly."],
  [/what('?s| is) a lease|how (does|do) (a )?leas|leasing work/i,
    "A lease is like a long rental: you pay for the car's use over a set term and mileage, then return it. Buying usually costs more per month, but you keep the car."],
  [/reliab|good buy|worth (it|buying)|better (car|truck|suv|choice|deal|buy|one)|best (car|truck|suv|choice|one)|which (one|car|truck|is better|should)|should i (get|buy) (a|the|this|that)\b|recommend|trust(worthy)?|hold (its|their) value|problems with|safe(st|r)?\b/i,
    "I can't judge which car is better, more reliable or a good buy; that's outside what Car-tographer does. It compares the advertised prices you'd actually pay. Owner reviews and a vehicle history report help with the rest."],
  [/normal|typical|average|good deal|reasonable|how much (is|should|does)|what should i (pay|expect)/i,
    "I can't quote typical prices. The search reads real advertised offers near you and shows each one's true monthly cost, so you can compare them."],
  [/is this (free|safe)|cost (me )?anything|do you (sell|share)|contact (me|the dealer)/i,
    "Car-tographer only reads public dealer websites. It doesn't contact dealers, sell anything or share your answers."],
];
/** Short plain answers to the user's questions (one per matched topic). Unknown questions get one honest line. */
export function questionReplies(questions) {
  const out = [];
  for (const q of questions) {
    const hits = GLOSSARY.filter(([re]) => re.test(q)).map(([, a]) => a);
    for (const a of hits) if (!out.includes(a)) out.push(a);
    if (!hits.length && !out.includes(UNKNOWN_Q)) out.push(UNKNOWN_Q);
  }
  return out.slice(0, 3);
}
const UNKNOWN_Q = "I can't answer that one here; I'm only setting up the search. The results page explains each offer's costs.";

// ---- negations and past cars ---------------------------------------------------------------------------------
const itemsIn = (s) => parseQuery(String(s ?? "")).items.filter((i) => i.make).map((i) => ({ make: i.make, model: i.model ?? null }));
/**
 * Pull "don't want / no / remove / take off" clauses and past cars ("my old car was a 2009 Camry") out of the text.
 * avoid: what to exclude and remove; past: cars mentioned as history (never added). text: what's left to parse.
 */
export function extractExclusions(text) {
  let t = String(text ?? "");
  const avoid = [], past = [];
  const PAST = /\b(?:my (?:old|previous|last|current|dead|first|late)\s+(?:car|vehicle|ride|one)\s*(?:was|is|,)?|(?:i\s+)?(?:used to (?:have|own|drive|lease)|had|traded in|totaled|sold|returned)|(?:it|that) was)\s+(?:a|an|my|the)?\s*((?:19|20)?\d{0,2}\s*[^.,;!?]*)/gi;
  t = t.replace(PAST, (m, what) => { const it = itemsIn(what); if (it.length) { past.push(...it); return " "; } return m; });
  // "My old 2009 Camry died": the car right after "my old/previous/last ..." (a few words), so the rest of the sentence stays
  const PAST2 = /\bmy (?:old|previous|last|dead|late|former|current)\s+((?:(?:19|20)\d{2}\s+)?(?:[A-Za-z][\w-]*\s+){0,2}[A-Za-z0-9][\w-]*)/gi;
  t = t.replace(PAST2, (m, what) => { const it = itemsIn(what); if (it.length) { past.push(...it); return " "; } return m; });
  const NEG = [
    /\b(?:i\s+)?(?:don'?t|do not|doesn'?t|never|no longer)\s+want\s+(?:another|a|an|the|any|one|that)?\s*([^.,;!?]*)/gi,
    /\b(?:remove|drop|delete|get rid of|scratch|forget about|take out|exclude|skip)\s+(?:the\s+)?([^.,;!?]*)/gi,
    /\btake\s+(?:the\s+)?([^.,;!?]*?)\s+(?:off|out)\b/gi,
    /\b(?:no more|not (?:a|an|the|another)|no|not(?!\s+(?:just|only|only just))|avoid|except|hate|without)\s+(?!just\b|only\b)([a-z0-9][^.,;!?]*)/gi,
  ];
  const own = (w) => String(w ?? "").split(/\s+(?:and|but|then|plus|&)\s+(?=(?:add|include|put|get|keep|want|search|also|look)\b)|,\s*(?=(?:add|include|keep)\b)/i)[0];
  for (const re of NEG) {
    t = t.replace(re, (m, whatAll) => {
      const what = own(whatAll), rest = whatAll.slice(what.length);
      let it = itemsIn(what);
      if (!it.length && /^\s*(another|one|it|that|them|those|same|that one)?\s*$/i.test(what) && past.length) it = past.slice();
      if (!it.length && /\b(another|it|that one|the same)\b/i.test(m) && past.length) it = past.slice();
      if (!it.length) return m;
      avoid.push(...it);
      return " " + rest;               // what follows ("and add ioniq 6") is parsed as usual
    });
  }
  const uniq = (l) => l.filter((x, i) => l.findIndex((y) => y.make === x.make && y.model === x.model) === i);
  return { text: t.replace(/\s+/g, " ").trim(), avoid: uniq(avoid), past: uniq(past) };
}

/** "you dropped the F-150 and Ram", "I said CR-V too", "put the Camry back": restore these cars. */
export const restoreCue = (text) => /\b(you (dropped|forgot|missed|lost|removed|left out)|i (said|asked for|wanted|mentioned)|not just|put (it|them|the [\w-]+) back|bring back|add back|include|too\b)/i.test(String(text ?? ""));
export const correctionCue = (text) => /\b(drop|remove|swap|replace|actually|instead|make it|change (it|that|the \w+)? ?to|switch (it )?to|i meant|wait|rather|update|correction|not \$?\d|is not|isn'?t|scratch that|on second thought|add|also|you (dropped|forgot|missed|removed|left out)|i said)\b/i.test(String(text ?? ""));

// ---- budget numbers ------------------------------------------------------------------------------------------
/** Remove model names with digits ("RAV4", "CX-5", "Q5", "F-150", "3 Series", "4Runner", "i4") and model years. */
export function cleanBudgetText(text) {
  let t = String(text ?? "");
  for (const it of parseQuery(t).items) if (it.model) t = t.replace(new RegExp(it.model.replace(/[-\s]/g, "[-\\s]?").replace(/\./g, "\\."), "ig"), " ");
  return t.replace(/\b(?=[a-z0-9-]*[a-z])(?=[a-z0-9-]*\d)[a-z0-9]+(?:-[a-z0-9]+)*\b/gi, (w) => (/^\d+k$/i.test(w) ? w : " "))
    .replace(/\b\d+\s*series\b/gi, " ").replace(/\b(?:19|20)\d{2}\b(?!\s*(?:\/|a |per |dollars|bucks|down|due))/g, " ");
}
/** Plausible money amounts: a $ sign, a "k", a money word next to it, or 100 or more. */
export function budgetNumbers(text) {
  const t = cleanBudgetText(text);
  const out = [];
  const re = /(\$)?\s?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s?(k\b)?([^\d$]{0,24})/gi;
  let m;
  while ((m = re.exec(t))) {
    const n = Number(m[2].replace(/,/g, "")) * (m[3] ? 1000 : 1);
    const after = (m[4] ?? "").toLowerCase();
    const money = /^\s*(\/\s?mo|a month|per month|monthly|mo\b|\/month|dollars|bucks|down|due|at signing|up ?front|out the door|otd|total)/.test(after);
    if (!(m[1] || m[3] || money || n >= 100)) continue;
    if (/\b(not|isn'?t|is not|wasn'?t|never)\s*$/i.test(t.slice(Math.max(0, m.index - 12), m.index))) continue;   // "budget is NOT $4"
    if (/^\s*(mi\b|miles|k? ?miles|mpg|months?|mos?\b|yr|year)/.test(after) && !m[1]) continue;
    const kind = /^\s*(\/\s?mo|a month|per month|monthly|mo\b|\/month)/.test(after) ? "monthly"
      : /^\s*(down|due|at signing|up ?front)/.test(after) ? "due" : /out the door|otd|total/.test(after) ? "total" : null;
    out.push({ n, kind });
  }
  return out;
}

// ---- what changed --------------------------------------------------------------------------------------------
const SLOT_FIELDS = { deal: ["deal"], vehicles: ["vehicles", "body", "open_to_any"], brands: ["vehicles", "open_to_any", "avoid_makes"],
  area: ["area", "tax_rate"], miles: ["miles_per_year"], budget: ["budget"], eligibility: ["eligible_for", "loyalty_makes", "loyalty_basis"],
  financing: ["financing"], credit: ["credit_tier"], used_prefs: ["used"], money_down: ["money_down"], term: ["term"],
  must_haves: ["must_haves"], timing: ["timing"], trade_in: ["trade_in"] };
const vname = (v) => [v.make, v.model].filter(Boolean).join(" ");
const money = (n) => "$" + Number(n).toLocaleString("en-US");
/** Changes between two searches, in plain words, leaving out the fields of the slot that was just answered. */
export function describeChanges(a, b, skipSlot = null, areaLabel = (s) => s.area?.text) {
  const skip = new Set(SLOT_FIELDS[skipSlot] ?? []);
  const out = [];
  const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  if (!skip.has("deal") && a.deal !== b.deal && b.deal) out.push(`deal: ${{ lease: "lease", new: "buy new", used: "buy used" }[b.deal]}`);
  if (!skip.has("vehicles")) {
    for (const v of b.vehicles) if (!a.vehicles.some((x) => x.make === v.make && x.model === v.model)) out.push(`added ${vname(v)}`);
    for (const v of a.vehicles) if (!b.vehicles.some((x) => x.make === v.make && x.model === v.model)) out.push(`removed ${vname(v)}`);
  }
  if (!skip.has("miles_per_year") && a.miles_per_year !== b.miles_per_year && b.miles_per_year) out.push(`miles: ${b.miles_per_year.toLocaleString("en-US")} a year`);
  if (!skip.has("budget") && !same(a.budget, b.budget)) {
    const x = b.budget, parts = [];
    if (x.max_monthly) parts.push(`under ${money(x.max_monthly)}/mo`);
    if (x.max_due) parts.push(`${money(x.max_due)} max due at signing`);
    if (x.max_out_the_door) parts.push(`under ${money(x.max_out_the_door)} total`);
    if (parts.length) out.push(`budget: ${parts.join(", ")}`);
  }
  if (!skip.has("area") && !same(a.area?.include, b.area?.include) && b.area?.include?.length) out.push(`area: ${areaLabel(b)}`);
  if (!skip.has("tax_rate") && a.tax_rate !== b.tax_rate && b.tax_rate !== null && !same(a.area?.include, b.area?.include)) out.push(`sales tax: ${+(b.tax_rate * 100).toFixed(3)}%`);
  if (!skip.has("term") && a.term !== b.term && b.term) out.push(`term: ${b.term === "any" ? "any" : b.term + " months"}`);
  if (!skip.has("money_down") && a.money_down !== b.money_down && b.money_down) out.push(`money down: ${{ minimum: "as little as possible", some: "some", any: "doesn't matter" }[b.money_down]}`);
  if (!skip.has("credit_tier") && a.credit_tier !== b.credit_tier && b.credit_tier && b.credit_tier !== "skip") out.push(`credit: ${b.credit_tier}`);
  return out;
}
