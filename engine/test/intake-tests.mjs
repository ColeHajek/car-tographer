// Intake rule-tree tests:  node engine/test/intake-tests.mjs
import assert from "node:assert/strict";
import { intakeTurn, canonDeal, canonMoneyDown, canonCredit } from "../server/intake.mjs";
import { ownershipFact, isJudgment, sensitiveKinds, redactSensitive, isOffTopic, SENSITIVE_ACK, OFF_TOPIC_MESSAGE } from "../lib/intake-rules.mjs";
import { questionFor, seedSearch, emptySearch, nextQuestion, applyAnswer, isComplete, validateCarSearch, toSearchRequest, summary,
  estimateTaxRate, isSensitiveQuestion, QUESTION_CAP } from "../lib/intake-rules.mjs";

let n = 0;
const t = (name, fn) => { fn(); n++; console.log("ok -", name); };

/** Drive the tree: answer each question with answerFor(question); returns { search, asked: [slots] }. */
function run(search, answerFor, max = 20) {
  const asked = [];
  for (let i = 0; i < max; i++) {
    const q = nextQuestion(search);
    if (!q) break;
    asked.push(q.slot);
    search = applyAnswer({ ...search, meta: { ...search.meta, pending: q.slot } }, answerFor(q));
    assert.deepEqual(validateCarSearch(search), [], `valid after answering ${q.slot}`);
  }
  return { search, asked };
}
const firstChip = (q) => (q.slot === "area" ? { text: "94103, within 40 miles" } : q.chips[0].value);

t("lease happy path from an empty start: <= 8 questions, required slots first, complete at the end", () => {
  const { search, asked } = run(emptySearch(), firstChip);
  assert.ok(asked.length <= QUESTION_CAP, `${asked.length} questions: ${asked}`);
  assert.deepEqual(asked.slice(0, 5), ["deal", "vehicles", "brands", "area", "miles"], "after a body-type answer, brands come before the area");
  assert.ok(isComplete(search));
  assert.equal(search.deal, "lease"); assert.equal(search.area.zip, "94103"); assert.equal(search.area.radius_miles, 40);
  assert.equal(search.miles_per_year, 7500); assert.ok(search.tax_rate > 0);
  assert.ok(asked.includes("eligibility") && asked.includes("credit"), "the questions that changed the real result are asked");
});

t('rich first message "lease a Honda Civic in 94103, 10k miles, $350/mo": <= 3 more questions', () => {
  const s0 = seedSearch("lease a Honda Civic in 94103, 10k miles, $350/mo");
  assert.equal(s0.deal, "lease"); assert.deepEqual(s0.vehicles, [{ make: "Honda", model: "Civic" }]);
  assert.equal(s0.area.zip, "94103"); assert.equal(s0.miles_per_year, 10000); assert.equal(s0.budget.max_monthly, 350);
  assert.ok(isComplete(s0), "all required slots are already filled");
  const { search, asked } = run(s0, (q) => q.chips[0].value);
  assert.ok(asked.length <= 3, `${asked.length} more questions: ${asked}`);
  assert.equal(asked[0], "eligibility");
  const req = toSearchRequest(search);
  assert.equal(req.mode, "lease"); assert.deepEqual(req.vehicles, ["Honda Civic"]); assert.equal(req.zip, "94103");
  assert.equal(req.miles_per_year, 10000); assert.equal(req.max_monthly, 350); assert.equal(req.radius_miles, 50, "radius default 50");
  assert.ok(req.eligible_for.includes("loyalty"), "the first eligibility chip was loyalty");
});

t("free-text answers: volunteered facts are picked up, skip works, required slots cannot be skipped", () => {
  let s = seedSearch("I want to lease an SUV");
  assert.deepEqual(s.body, ["suv"]);
  let q = nextQuestion(s); assert.equal(q.slot, "brands", "a body type alone: brands are asked before the area");
  s = applyAnswer({ ...s, meta: { ...s.meta, pending: q.slot } }, { text: "open to anything" });
  q = nextQuestion(s); assert.equal(q.slot, "area"); assert.equal(q.skippable, false);
  s = applyAnswer({ ...s, meta: { ...s.meta, pending: q.slot } }, { text: "zip is 78701, I drive 15k a year, max $2,000 down" });
  assert.equal(s.area.zip, "78701"); assert.equal(s.miles_per_year, 15000); assert.equal(s.budget.max_due, 2000);
  q = nextQuestion(s); assert.notEqual(q.slot, "miles", "miles was volunteered");
  s = applyAnswer({ ...s, meta: { ...s.meta, pending: q.slot } }, { text: "not sure" });
  assert.ok(s.meta.skipped.includes(q.slot));
  assert.equal(nextQuestion(s)?.slot === q.slot, false, "a skipped slot is not asked again");
});

t("eligibility is a multi-select and threads into the search request", () => {
  let s = seedSearch("lease a Toyota RAV4 in 98101, 12k miles");
  s = applyAnswer({ ...s, meta: { ...s.meta, pending: "eligibility" } }, ["loyalty", "military"]);
  assert.deepEqual(toSearchRequest(s).eligible_for, ["loyalty", "military"]);
  s = applyAnswer({ ...s, meta: { ...s.meta, pending: "credit" } }, { text: "around 720" });
  assert.equal(s.credit_tier, "680-739");
});

t("new and used paths ask their own slots", () => {
  const nw = run(seedSearch("buy a new Camry in 78701"), (q) => q.chips[0].value);
  assert.ok(nw.asked.includes("financing") && !nw.asked.includes("miles") && !nw.asked.includes("term"), String(nw.asked));
  const used = run(seedSearch("used Tesla Model 3 near 98101"), (q) => q.chips[0].value);
  assert.ok(used.asked.includes("used_prefs") && !used.asked.includes("eligibility") && !used.asked.includes("miles"), String(used.asked));
  assert.ok(used.asked.length <= QUESTION_CAP);
  assert.equal(toSearchRequest(used.search).mode, "used");
});

t("validator rejects bad values and unknown fields", () => {
  const ok = seedSearch("lease a civic in 94103");
  assert.deepEqual(validateCarSearch(ok), []);
  const bad = (patch) => validateCarSearch({ ...ok, ...patch });
  assert.ok(bad({ deal: "rent" }).length);
  assert.ok(bad({ area: { zip: "9410", radius_miles: 50, text: null } }).length);
  assert.ok(bad({ credit_tier: "750" }).length);
  assert.ok(bad({ eligible_for: ["veteran"] }).length);
  assert.ok(bad({ term: 37 }).length);
  assert.ok(bad({ miles_per_year: -5 }).length);
  assert.ok(bad({ ssn: "x" }).length, "no extra fields, so nowhere to put sensitive data");
  assert.ok(bad({ vehicles: [{ make: "Honda", model: "Civic", vin: "x" }] }).length);
  assert.throws(() => toSearchRequest(seedSearch("lease a civic")), /area/);
});

t("no sensitive questions; tax estimate from ZIP; summary card shows every slot", () => {
  for (const s of [emptySearch(), seedSearch("lease"), seedSearch("buy a used car")]) {
    const q = nextQuestion(s); assert.ok(!isSensitiveQuestion(q.text), q.text);
  }
  assert.ok(isSensitiveQuestion("What's your annual income?") && isSensitiveQuestion("Please give your SSN"));
  assert.equal(estimateTaxRate("94103").state, "CA"); assert.equal(estimateTaxRate("78701").rate, 0.0625); assert.equal(estimateTaxRate("97201").rate, 0);
  const rows = summary(seedSearch("lease a civic in 94103"));
  assert.ok(rows.find((r) => r.slot === "miles").status === "default" && rows.find((r) => r.slot === "area").status === "set");
});

t("bug 1 (agent-ui-b): nextQuestion honors meta.pending, so Edit can re-ask a filled slot; questionFor(slot) exported", () => {
  const s = seedSearch("cheapest Civic or Accord lease near 94103 under $350, 10k miles");
  assert.equal(nextQuestion({ ...s, meta: { ...s.meta, pending: "area" } }).slot, "area");
  assert.equal(nextQuestion({ ...s, meta: { ...s.meta, pending: "miles" } }).slot, "miles");
  assert.equal(nextQuestion(s).slot, "eligibility", "without pending, the normal order");
  const q = questionFor("budget", s); assert.equal(q.slot, "budget"); assert.ok(q.chips.length);
  assert.throws(() => questionFor("ssn", s));
});

t("bug 2 (agent-ui-b): answering (editing) a slot REPLACES its old value; no usable value keeps the old one", () => {
  const s = seedSearch("cheapest Civic or Accord lease near 94103 under $350, 10k miles");
  const edit = (slot, answer) => applyAnswer({ ...s, meta: { ...s.meta, pending: slot } }, answer);
  let e = edit("area", { text: "actually 78701, within 30 miles" });
  assert.equal(e.area.zip, "78701"); assert.equal(e.area.radius_miles, 30); assert.equal(e.tax_rate, 0, "tax follows the new ZIP (Texas: no tax on lease payments)");
  assert.equal(edit("area", { text: "98101" }).area.zip, "98101");
  assert.equal(edit("area", { text: "hmm" }).area.zip, "94103", "no ZIP in the answer: keep the old one");
  assert.equal(edit("miles", { text: "12k" }).miles_per_year, 12000);
  assert.equal(edit("miles", 15000).miles_per_year, 15000);
  e = edit("budget", { text: "$400 a month, $1,000 down" }); assert.equal(e.budget.max_monthly, 400); assert.equal(e.budget.max_due, 1000);
  assert.deepEqual(edit("vehicles", { text: "a Mazda CX-5 instead" }).vehicles, [{ make: "Mazda", model: "CX-5" }]);
  assert.deepEqual(edit("vehicles", ["suv"]).body, ["suv"]);
  assert.equal(edit("deal", "used").deal, "used");
  let el = applyAnswer({ ...s, meta: { ...s.meta, pending: "eligibility" } }, ["loyalty", "military"]);
  el = applyAnswer({ ...el, meta: { ...el.meta, pending: "eligibility" } }, "none");
  assert.deepEqual(el.eligible_for, [], "editing eligibility to 'none' clears it");
  for (const x of [e, el]) assert.deepEqual(validateCarSearch(x), []);
});

t("dealer_urls: links typed in the chat are collected, validated and passed to /api/search", () => {
  const s = seedSearch("lease a Civic in 90012, 10k miles, check https://www.fogwren.example/specials and https://bramble.example/.");
  assert.deepEqual(s.dealer_urls, ["https://www.fogwren.example/specials", "https://bramble.example/"]);
  assert.deepEqual(validateCarSearch(s), []);
  assert.deepEqual(toSearchRequest(s).dealer_urls, s.dealer_urls);
  assert.equal(toSearchRequest(seedSearch("lease a Civic in 90012, 10k miles")).dealer_urls, undefined);
  assert.ok(validateCarSearch({ ...s, dealer_urls: ["javascript:alert(1)"] }).length);
});

// ---- POST /api/intake with a fake model (the server's guard rails) ----
const fake = (fn) => ({ name: "fake", async complete(req) { return { text: fn(req) }; } });
const asJson = (o) => JSON.stringify(o);
const tt = async (name, fn) => { await fn(); n++; console.log("ok -", name); };

await tt("intake: chips use the rules (no model call); done returns search_request", async () => {
  let calls = 0;
  const p = { name: "fake", async complete() { calls++; return { text: "{}" }; } };
  let r = await intakeTurn({ search: null, message: "lease a Honda Civic in 94103, 10k miles, $350/mo" }, { providerName: p, useLlm: false });
  assert.equal(r.source, "rules"); assert.equal(r.question.slot, "eligibility"); assert.equal(r.search.meta.pending, "eligibility");
  for (let i = 0; i < 5 && !r.done; i++) r = await intakeTurn({ search: r.search, answer: r.chips[0].value }, { providerName: p });
  assert.equal(calls, 0, "chip answers never call the model");
  assert.ok(r.done); assert.equal(r.search_request.mode, "lease"); assert.equal(r.search_request.zip, "94103");
});

await tt("intake: a valid model turn is merged (it may add facts, never drop them) and phrases the rules' next question", async () => {
  const start = (await intakeTurn({ search: null, message: "lease an SUV" }, { useLlm: false })).search;
  const p = fake((req) => {
    const m = JSON.parse(req.messages[0].content.match(/CURRENT SEARCH:\n(.*)\n/)[1]);
    return asJson({ search: { ...m, area: { zip: "78701", radius_miles: null, text: "Austin" }, body: [], eligible_for: ["military"] },
      question: { slot: "miles", text: "Got it, Austin! Roughly how many miles do you drive each year?" }, done: false });
  });
  const r = await intakeTurn({ search: start, message: "I'm in Austin 78701, I'm active duty military" }, { providerName: p });
  assert.equal(r.source, "llm"); assert.equal(r.search.area.zip, "78701");
  assert.deepEqual(r.search.body, ["suv"], "the model dropped 'suv'; the merge keeps it");
  assert.ok(r.search.eligible_for.includes("military"));
  assert.equal(r.question.slot, "miles"); assert.match(r.question.text, /Got it, Austin/); assert.ok(r.question.chips.length, "chips come from the rules");
});

await tt("intake: invalid JSON, schema violations, sensitive or out-of-order questions fall back to the rules", async () => {
  const start = (await intakeTurn({ search: null, message: "lease a Honda Civic" }, { useLlm: false })).search;
  const cases = [
    ["not json", (r) => assert.equal(r.source, "rules")],
    [asJson({ search: { ...start, deal: "rent" }, question: null, done: true }), (r) => { assert.equal(r.source, "llm", "only the bad field is replaced; the turn is kept"); assert.ok(r.llm_dropped.includes("deal")); assert.equal(r.search.deal, "lease"); }],
    [asJson({ search: { ...start, ssn: "123" }, question: null, done: true }), (r) => { assert.ok(r.llm_dropped.includes("ssn")); assert.ok(!("ssn" in r.search), "an unknown field is dropped, never stored"); }],
    [asJson({ search: start, question: { slot: "area", text: "What's your home street address and annual income?" }, done: false }),
      (r) => { assert.equal(r.question.slot, "area"); assert.ok(!/income|street address/i.test(r.question.text)); }],
    [asJson({ search: start, question: { slot: "budget", text: "What's your budget?" }, done: false }),
      (r) => assert.equal(r.question.slot, "area", "a required slot (area) cannot be skipped")],
    [asJson({ search: start, question: null, done: true }), (r) => { assert.equal(r.done, false); assert.equal(r.question.slot, "area"); }],
  ];
  for (const [answer, check] of cases) check(await intakeTurn({ search: { ...start, meta: { ...start.meta, pending: "area" } }, message: "hmm" }, { providerName: fake(() => answer) }));
  const timeout = await intakeTurn({ search: start, message: "x" }, { providerName: { name: "slow", complete: (q, o) => new Promise((_, rej) => o.signal.addEventListener("abort", () => rej(new Error("aborted")))) }, timeoutMs: 50 });
  assert.equal(timeout.source, "rules"); assert.equal(timeout.llm_error, "timeout");
});

await tt("intake: an invalid client search is repaired field by field (never stuck on 400); a non-object is rejected", async () => {
  const r = await intakeTurn({ search: { ...emptySearch(), deal: "boat", vehicles: [{ make: null, model: "idk whatever is" }] }, message: "lease" }, { useLlm: false });
  assert.equal(r.error, undefined); assert.equal(r.search.deal, "lease"); assert.deepEqual(r.search.vehicles, []); assert.ok(r.repaired.includes("deal"));
  assert.match((await intakeTurn({ search: "nope", message: "x" }, { useLlm: false })).error, /not a valid CarSearch/);
});

await tt("QA: vague car answers become 'open to anything' with a note, never a fake vehicle; later turns keep working", async () => {
  const model = fake((req) => {
    const m = JSON.parse(req.messages[0].content.match(/CURRENT SEARCH:\n(.*)\n/)[1]);
    return asJson({ search: { ...m, vehicles: [{ make: null, model: "idk whatever is" }, { make: "", model: "Civic" }, { make: "Zorblax", model: "X1" }] }, question: null, done: false });
  });
  let r = await intakeTurn({ search: null, message: "I need a car, idk, something cheap and reliable" }, { useLlm: false });
  assert.equal(r.off_topic, undefined);
  r = await intakeTurn({ search: r.search, answer: "new" }, { useLlm: false });
  assert.equal(r.question.slot, "vehicles");
  r = await intakeTurn({ search: r.search, message: "idk whatever is cheapest" }, { providerName: model });
  assert.equal(r.error, undefined, JSON.stringify(r.problems));
  assert.ok(r.search.vehicles.every((v) => typeof v.make === "string" && v.make), JSON.stringify(r.search.vehicles));
  assert.equal(r.search.open_to_any, true);
  assert.match(r.summary.find((x) => x.slot === "vehicles").note, /Open to any car/);
  const r2 = await intakeTurn({ search: r.search, message: "buy I guess" }, { useLlm: false });
  assert.equal(r2.error, undefined);
  // the model's make-less "Civic" is mapped to Honda; an unknown make is dropped
  const m2 = fake((req) => { const m = JSON.parse(req.messages[0].content.match(/CURRENT SEARCH:\n(.*)\n/)[1]); return asJson({ search: { ...m, vehicles: [{ make: null, model: "Civic" }, { make: "Zorblax", model: "X1" }] }, question: null, done: false }); });
  const r3 = await intakeTurn({ search: null, message: "a civic lease" }, { providerName: m2 });
  assert.deepEqual(r3.search.vehicles, [{ make: "Honda", model: "Civic" }]);
});

await tt("QA: 'none, I don't own a car' to the programs question clears programs, even if the model adds loyalty", async () => {
  const model = fake((req) => { const m = JSON.parse(req.messages[0].content.match(/CURRENT SEARCH:\n(.*)\n/)[1]); return asJson({ search: { ...m, eligible_for: ["loyalty"], loyalty_makes: ["Honda"] }, question: null, done: false }); });
  let s = seedSearch("lease a Honda Civic near 11201, 7.5k miles");
  s.eligible_for = ["loyalty"]; s.meta.pending = "eligibility";
  for (const msg of ["none, I don't own a car", "None of these", "no", "I don't lease anything right now"]) {
    const r = await intakeTurn({ search: s, message: msg }, { providerName: model });
    assert.deepEqual(r.search.eligible_for, [], msg); assert.deepEqual(r.search.loyalty_makes, [], msg);
  }
  const r = await intakeTurn({ search: s, message: "none, but I'm a recent grad" }, { useLlm: false });
  assert.deepEqual(r.search.eligible_for, ["college_grad"]);
});

// ---- fixes from 5 real LLM intake conversations (2026-12-22) ----
await tt("(1) model wording is normalized before validation; only a still-bad field is replaced, the turn is kept", async () => {
  assert.equal(canonDeal("Leasing"), "lease"); assert.equal(canonDeal("Buy used"), "used"); assert.equal(canonDeal("purchase"), "new");
  for (const v of ["minimal", "as little as possible", "$0", "0 down", "Little"]) assert.equal(canonMoneyDown(v), "minimum", v);
  assert.equal(canonCredit("780"), "740-799"); assert.equal(canonCredit("Excellent"), "740-799");
  const start = (await intakeTurn({ search: null, message: "lease a civic" }, { useLlm: false })).search;
  const r = await intakeTurn({ search: start, message: "in 90012, I'd rather put as little down as possible, credit about 780" }, { providerName: fake((req) => {
    const m = JSON.parse(req.messages[0].content.match(/CURRENT SEARCH:\n(.*)\n/)[1]);
    return asJson({ search: { ...m, deal: "Leasing", money_down: "as little as possible", credit_tier: "780 FICO", timing: "ASAP", area: { zip: "90012", radius_miles: "lots", text: null } }, question: null, done: false });
  }) });
  assert.equal(r.source, "llm", r.llm_error);
  assert.equal(r.search.deal, "lease"); assert.equal(r.search.money_down, "minimum"); assert.equal(r.search.credit_tier, "740-799"); assert.equal(r.search.timing, "this_week");
  assert.equal(r.search.area.zip, "90012"); assert.deepEqual(r.search.area.include, [{ zip: "90012", radius_miles: 50 }], "the older area shape is converted; a bad radius becomes the default");
});

await tt("(2) eligibility is never judged: 'my mom has a honda, does that count?' records a household fact; judging or non-household wording is refused", async () => {
  assert.deepEqual(ownershipFact("my mom has a honda, does that count?"), { basis: "household", makes: ["Honda"] });
  assert.deepEqual(ownershipFact("I have a Toyota"), { basis: "self", makes: ["Toyota"] });
  for (const bad of ["Your mom's Honda probably won't count, since loyalty offers usually need a car you own.", "That doesn't qualify.", "You're not eligible for loyalty.", "Loyalty usually requires the car in your name."])
    assert.ok(isJudgment(bad), bad);
  assert.ok(!isJudgment("Got it: someone in your household has a Honda. The dealer will confirm."));
  let s0 = seedSearch("lease a Honda Civic in 94103, 10k miles, $350/mo");
  s0 = { ...s0, meta: { ...s0.meta, pending: "eligibility" } };
  const judge = fake(() => asJson({ search: { ...s0 }, question: { slot: "credit", text: "Your mom's Honda probably won't count, since loyalty offers usually need a car you own. What's your credit?" }, done: false }));
  const r = await intakeTurn({ search: s0, message: "my mom has a honda, does that count?" }, { providerName: judge });
  assert.ok(r.search.eligible_for.includes("loyalty")); assert.deepEqual(r.search.loyalty_makes, ["Honda"]); assert.equal(r.search.loyalty_basis, "household");
  assert.ok(!isJudgment(r.question?.text ?? r.message), "no eligibility judgment reaches the user");
  assert.match(r.question?.text ?? r.message, /dealer will confirm/);
  // an eligibility rewording must keep "household"
  const s1 = seedSearch("lease a Honda Civic in 94103, 10k miles, $350/mo");
  const reword = fake(() => asJson({ search: s1, question: { slot: "eligibility", text: "Any loyalty to a brand you've owned before?" }, done: false }));
  const r2 = await intakeTurn({ search: { ...s1, meta: { ...s1.meta, pending: "budget" } }, message: "350 is my max" }, { providerName: reword });
  if (r2.question?.slot === "eligibility") assert.match(r2.question.text, /household/i, "the rules' household wording is kept");
});

await tt("(3) volunteered facts are kept: '0 down', 'recent grad' (so eligibility isn't asked), and the body style even if the model drops it", async () => {
  const one = seedSearch("yo looking for cheapest accord or civic lease in oakland 94607 under 350/mo, 10k miles, 0 down if possible, i'm a recent grad");
  assert.equal(one.money_down, "minimum"); assert.ok(one.eligible_for.includes("college_grad"));
  let q = nextQuestion(one); const asked = [];
  for (let i = 0; q && i < 8; i++) { asked.push(q.slot); const x = applyAnswer({ ...one, meta: { ...one.meta, pending: q.slot } }, q.chips[0].value); Object.assign(one, x); q = nextQuestion(one); }
  assert.ok(!asked.includes("eligibility") && !asked.includes("money_down"), String(asked));
  const r = await intakeTurn({ search: null, message: "I want to lease a sedan" }, { providerName: fake((req) => {
    const m = JSON.parse(req.messages[0].content.match(/CURRENT SEARCH:\n(.*)\n/)[1]);
    return asJson({ search: { ...m, deal: "lease", body: [] }, question: null, done: false });
  }) });
  assert.deepEqual(r.search.body, ["sedan"], "the rules' body style survives a model that drops it");
});

await tt("(4) non-car requests get a fixed honest message and no slots", async () => {
  assert.ok(isOffTopic("find me a 2 bedroom apartment in austin under 2000"));
  let called = 0;
  const r = await intakeTurn({ search: null, message: "find me a 2 bedroom apartment in austin under 2000" }, { providerName: { name: "f", async complete() { called++; return { text: "{}" }; } } });
  assert.equal(r.off_topic, true); assert.equal(r.message, OFF_TOPIC_MESSAGE); assert.equal(r.question, null); assert.equal(called, 0);
  assert.deepEqual(r.search.vehicles, []); assert.equal(r.search.deal, null);
  assert.ok(!isOffTopic("lease a Honda Civic") && !isOffTopic("used tesla model 3"));
});

await tt("(5) volunteered SSN / income / DOB are removed before anything sees them, and acknowledged with a fixed sentence", async () => {
  const msg = "lease a camry in 78701, my ssn is 123-45-6789 if you need it, I make 90k a year";
  assert.deepEqual(sensitiveKinds(msg), ["ssn", "income"]);
  assert.ok(!/123-45-6789|90k/.test(redactSensitive(msg)));
  let sent = "";
  const r = await intakeTurn({ search: null, message: msg }, { providerName: fake((req) => { sent = req.messages[0].content; return asJson({ search: JSON.parse(sent.match(/CURRENT SEARCH:\n(.*)\n/)[1]), question: null, done: false }); }) });
  assert.ok(!/123-45-6789|90k|ssn/i.test(sent), "the model never sees it");
  assert.ok(r.question.text.startsWith(SENSITIVE_ACK), r.question.text);
  assert.ok(!/123-45-6789|90k/.test(JSON.stringify(r.search)));
  assert.equal(r.search.deal, "lease"); assert.equal(r.search.area.zip, "78701");
  assert.deepEqual(sensitiveKinds("I was born on 1990-01-01"), ["dob"]);
});

await tt("(6) the vague flow asks the area once: brands are asked after 'a sedan', then the area", async () => {
  let r = await intakeTurn({ search: null, message: "I want to lease a sedan" }, { useLlm: false });
  const slots = [r.question.slot];
  for (const m of ["not sure, something reliable like a honda or toyota", "near 90012, maybe 25 miles", "about 12k a year"]) {
    r = await intakeTurn({ search: r.search, message: m }, { useLlm: false });
    slots.push(r.question?.slot);
  }
  assert.deepEqual(slots.slice(0, 3), ["brands", "area", "miles"]);
  assert.equal(slots.filter((x) => x === "area").length, 1);
  assert.deepEqual(r.search.vehicles.map((v) => v.make), ["Honda", "Toyota"]);
});

await tt("QA: the summary card and the search request agree on money down; the tax row says where its rate comes from", async () => {
  for (const text of ["lease a Honda Civic near 94103, 10k miles", "buy a new Ford F-150 near 75201", "used Toyota Camry near 60601"]) {
    let s = seedSearch(text);
    for (const slot of ["budget", "eligibility", "financing", "credit", "used_prefs", "money_down", "term", "must_haves"]) s = applyAnswer({ ...s, meta: { ...s.meta, pending: slot } }, "skip");
    assert.equal(summary(s).find((r) => r.slot === "money_down").value, toSearchRequest(s).money_down, text);
    const tax = summary(s).find((r) => r.slot === "tax_rate");
    assert.equal(tax.status, "default"); assert.equal(tax.value, s.tax_rate, text);
    assert.match(tax.note, /official rate|motor vehicle tax|state rate only.*estimate · check your local rate/i, text);
  }
});

await tt("tax: official local or statewide vehicle rates where known (NYC 8.875%, Phoenix lease 9.1%, Texas 6.25%), else the state rate labeled an estimate", async () => {
  const tax = (t) => { const s = seedSearch(t); return [s.tax_rate, summary(s).find((r) => r.slot === "tax_rate").tax_kind]; };
  assert.deepEqual(tax("lease a civic in Brooklyn"), [0.08875, "local"]);
  assert.deepEqual(tax("lease a rav4 in phoenix"), [0.091, "local"]);
  assert.deepEqual(tax("buy a new rav4 in phoenix"), [0.083, "local"]);
  assert.deepEqual(tax("new f-150 near dallas"), [0.0625, "state_vehicle"]);
  assert.deepEqual(tax("lease a civic in Torrance, CA"), [0.0725, "state_estimate"]);
  // a deal change re-picks the rate when it was ours: Phoenix lease 9.1% -> purchase 8.3%
  let s = seedSearch("lease a rav4 in phoenix");
  s = applyAnswer({ ...s, meta: { ...s.meta, pending: "miles" } }, { text: "actually make it buy new, not lease" });
  assert.equal(s.deal, "new"); assert.equal(s.tax_rate, 0.083);
  // TAX_CHECK.md: every row verified or corrected becomes a default (Denver, Atlanta 7% TAVT, Chicago 8.75%);
  // leases without a verified rule (Chicago, Las Vegas, Georgia) fall back to the state rate with a note; Texas taxes the price, not payments
  assert.deepEqual(tax("new rav4 near Denver CO"), [0.0915, "local"]);
  assert.deepEqual(tax("new camry in Atlanta"), [0.07, "state_vehicle"]);
  assert.deepEqual(tax("buy a new civic in Chicago"), [0.0875, "local"]);
  assert.deepEqual(tax("lease f-150 near dallas"), [0, "state_vehicle"]);
  const chi = summary(seedSearch("lease a civic in Chicago")).find((r) => r.slot === "tax_rate");
  assert.match(chi.note, /No official lease rate for Chicago, IL is in the table \(incomplete\); the state rate is used/);
  assert.match(summary(seedSearch("lease camry in Atlanta")).find((r) => r.slot === "tax_rate").note, /depreciation plus amortized amounts.*The state rate is used/);
  assert.equal(seedSearch("lease civic in Las Vegas").tax_rate, 0.0685);
  assert.match(summary(seedSearch("lease a civic in Brooklyn")).find((r) => r.slot === "tax_rate").note, /estimate · check your local rate$/);
});

t("a typed correction to another field re-asks the question that was on screen (it used to be dropped)", () => {
  let s = seedSearch("lease a Honda Civic near 94103 under $350");
  let q = nextQuestion(s);
  assert.equal(q.slot, "miles");
  s = applyAnswer({ ...s, meta: { ...s.meta, pending: q.slot } }, 10000);
  q = nextQuestion(s);
  assert.equal(q.slot, "eligibility");
  const at = { ...s, meta: { ...s.meta, pending: "eligibility" } };
  const after = applyAnswer(at, { text: "actually make it 12k miles" });
  assert.equal(after.miles_per_year, 12000);
  const next = nextQuestion(after);
  assert.equal(next.slot, "eligibility", "the loyalty question comes back");
  assert.match(next.text, /^Updated: miles: 12,000 a year\./);
  // a typed "none" answers it: not asked again
  assert.notEqual(nextQuestion(applyAnswer(at, { text: "none of these" }))?.slot, "eligibility");
  // a chip answer is unchanged
  assert.notEqual(nextQuestion(applyAnswer(at, ["loyalty"]))?.slot, "eligibility");
});

console.log(`\n${n} intake tests passed`);
