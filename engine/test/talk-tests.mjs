// Intake conversation fixes from user tests (QA re-test, FRESH-1, FRESH-3), using the testers' exact phrasings.
// Offline: rules path, plus a fake model that makes the mistakes the real one made.
// Run: node engine/test/talk-tests.mjs
import assert from "node:assert/strict";
import { intakeTurn } from "../server/intake.mjs";
import { RECOMMENDS, neutralize, buildSystem } from "../server/chat.mjs";
import { seedSearch, applyAnswer, nextQuestion, summary, toSearchRequest, turnNotices, isOffTopic } from "../lib/intake-rules.mjs";
import { trueCost, rankRows } from "../rank/rank.mjs";

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log("ok -", name); };
const at = (s, slot) => ({ ...s, meta: { ...s.meta, pending: slot } });
const turn = (search, message, opts = { useLlm: false }) => intakeTurn({ search, message }, opts);
const fake = (fn) => ({ name: "fake", capabilities: {}, async complete(req) { return { text: JSON.stringify(fn(JSON.parse(req.messages[0].content.match(/CURRENT SEARCH:\n(.*)\n/)[1]), req)) }; } });

await t("FRESH-1 B1: 'whats normal for a rav4 lease?' at the budget question never becomes a $4 budget; it gets an answer and budget is asked again", async () => {
  let r = await turn(null, "looking to lease a rav4 or cr-v in phoenix, cheapest posible, not much money down. first time leasing");
  assert.deepEqual(r.search.vehicles.map((v) => v.model), ["RAV4", "CR-V"]);
  r = await turn(at(r.search, "miles"), "12000");
  r = await turn(at(r.search, "budget"), `no idea honestly, whats normal for a rav4 lease? whats "due at signing" mean, is that the down payment?`);
  assert.deepEqual(r.search.budget, { max_monthly: null, max_due: null, max_out_the_door: null });
  assert.equal(r.question.slot, "budget", "the same slot is asked again");
  assert.match(r.question.text, /can't quote typical prices/); assert.match(r.question.text, /Due at signing is the money you pay/);
  assert.ok(!/\$\d/.test(r.notices.join(" ")), "no market numbers in the answers");
  for (const m of ["cx-5 under 300", "a q5 or a 3 series is fine", "4runner"]) {
    const x = applyAnswer(at(seedSearch("lease an suv"), "budget"), { text: m });
    assert.ok(!x.budget.max_monthly || x.budget.max_monthly === 300, m);
  }
  const ok = await turn(at(r.search, "budget"), "budget is NOT $4 lol, i meant under $400 a month and max 2k at signing");
  assert.equal(ok.search.budget.max_monthly, 400); assert.equal(ok.search.budget.max_due, 2000);
});

await t("FRESH-1/3: user questions get short plain answers and the slot is re-asked (credit check, due at signing)", async () => {
  let r = await turn(null, "lease a Toyota Corolla or Honda Civic in Brooklyn, 7500 miles a year");
  r = await turn(at(r.search, "credit"), "Why do you need my credit score? Is this going to check my credit?");
  assert.equal(r.question.slot, "credit");
  assert.ok(r.notices.includes("No. Car-tographer only reads public dealer websites; it never runs a credit check or contacts a dealer."));
  assert.equal(r.search.credit_tier, null, "a question is never an answer");
  r = await turn(at(r.search, "budget"), "What does due at signing mean?");
  assert.equal(r.question.slot, "budget"); assert.match(r.question.text, /^Due at signing is/);
  r = await turn(at(r.search, "budget"), "I'm sorry, what does 'due at signing' mean?");
  assert.equal(r.question.slot, "budget");
});

await t("FRESH-1 corrections are applied and acknowledged: 'add the honda crv', 'actually 10k miles'", async () => {
  let r = await turn(null, "hi im in phoenix and want to lease a cheap small suv like a rav4 or crv?? never leased before, dont want to put much down");
  assert.deepEqual(r.search.vehicles.map((v) => `${v.make} ${v.model}`), ["Toyota RAV4", "Honda CR-V"]);
  assert.equal(r.search.area.text, "Phoenix, AZ (25 mi)", "never a sentence fragment like 'phoenix and want to'");
  let s = r.search; s.vehicles = [{ make: "Toyota", model: "RAV4" }]; s.miles_per_year = 12000;
  r = await turn(at(s, "budget"), "wait actually can u add the honda crv too. and maybe 10k miles is enough, i work from home sometimes");
  assert.ok(r.search.vehicles.some((v) => v.make === "Honda" && v.model === "CR-V"), "the model, not just the brand");
  assert.equal(r.search.miles_per_year, 10000);
  assert.match(r.question.text, /^Updated: added Honda CR-V; miles: 10,000 a year\./);
  // at the end (no question left): the change is still confirmed, never a bare "done"
  const done = await turn({ ...r.search, meta: { ...r.search.meta, pending: null } }, "actually 15k miles");
  assert.equal(done.search.miles_per_year, 15000); assert.match((done.message ?? done.question?.text), /Updated: miles: 15,000/);
  const none = await turn({ ...r.search, meta: { ...r.search.meta, pending: null } }, "actually change it");
  assert.match(none.message ?? none.question?.text, /couldn't apply that change/);
});

await t("FRESH-1 area text is cleaned and resolved: 'phoenix az, like 30 mi i guess' -> Phoenix, AZ 30 mi; the default radius shows", async () => {
  const s = applyAnswer(at(seedSearch("lease a rav4"), "area"), { text: "phoenix az, like 30 mi i guess" });
  assert.deepEqual(s.area.include, [{ city: "Phoenix", state: "AZ", radius_miles: 30 }]);
  assert.equal(summary(s).find((x) => x.slot === "area").value, "Phoenix, AZ (30 mi)");
  const d = applyAnswer(at(seedSearch("lease a rav4"), "area"), { text: "phoenix" });
  assert.equal(summary(d).find((x) => x.slot === "area").value, "Phoenix, AZ (25 mi)", "the default radius is visible");
});

await t("FRESH-3: 'my old car was a 2009 Camry, I don't want another' adds no Camry; 'Remove the Camry' / 'no Camry' remove it, acknowledged", async () => {
  let r = await turn(null, "I want to lease a Toyota Corolla or Honda Civic in Brooklyn");
  r = await turn(at(r.search, "eligibility"), "my old car was a 2009 Camry, I don't want another");
  assert.ok(!r.search.vehicles.some((v) => v.model === "Camry"));
  assert.deepEqual(r.search.avoid_models, [{ make: "Toyota", model: "Camry" }]);
  assert.ok(!r.search.eligible_for.includes("loyalty"), "a dead old car is not a loyalty fact");
  for (const msg of ["Remove the Camry", "no Camry", "I don't want a Camry, take it off."]) {
    const s = { ...r.search, vehicles: [...r.search.vehicles, { make: "Toyota", model: "Camry" }], avoid_models: [] };
    const x = await turn(at(s, "credit"), msg);
    assert.ok(!x.search.vehicles.some((v) => v.model === "Camry"), msg);
    assert.ok(x.search.vehicles.some((v) => v.model === "Corolla"), "only the Camry, not every Toyota: " + msg);
    assert.match(x.question?.text ?? x.message, /Updated: removed Toyota Camry/, msg);
  }
  // the model may not put it back
  const m = fake((cur) => ({ search: { ...cur, vehicles: [...cur.vehicles, { make: "Toyota", model: "Camry" }] }, question: null, done: false }));
  const y = await turn(at(r.search, "credit"), "about 750", { providerName: m });
  assert.ok(!y.search.vehicles.some((v) => v.model === "Camry"));
});

await t("FRESH-3: 'Brooklyn, NY', 'Brooklyn, New York. I'd like to' and two-letter states resolve; shown as Brooklyn, NY (Kings County)", async () => {
  for (const text of ["Brooklyn, NY", "Brooklyn, New York. I'd like to", "brooklyn ny", "Brooklyn"]) {
    const s = applyAnswer(at(seedSearch("lease a civic"), "area"), { text });
    assert.deepEqual(s.area.include, [{ county: "Kings", state: "NY" }], text);
    assert.equal(s.area.text, "Brooklyn, NY (Kings County)", text);
  }
  const r = await turn(null, "I live in Brooklyn, New York. I'd like to lease a Corolla");
  assert.equal(r.search.area.text, "Brooklyn, NY (Kings County)");
});

await t("QA re-test: vague answers at the deal question never end the conversation; 'buy used I guess' -> used", async () => {
  let r = await turn(null, "I need a car, idk, something cheap and reliable");
  assert.equal(r.question.slot, "deal");
  const used = await turn(r.search, "buy used I guess");
  assert.equal(used.off_topic, undefined); assert.equal(used.search.deal, "used");
  const vague = await turn(r.search, "idk whatever is cheapest");
  assert.equal(vague.off_topic, undefined); assert.equal(vague.question.slot, "deal", "asked once more");
  const again = await turn(vague.search, "idk whatever is cheapest");
  assert.equal(again.search.deal, "any"); assert.notEqual(again.question?.slot, "deal");
});

await t("QA re-test: 'actually make it used, not lease' is applied even when the model sends deal as a list; every ack matches the search", async () => {
  let r = await turn(null, "I want to lease a RAV4 near Seattle");
  const m = fake((cur) => ({ search: { ...cur, deal: ["used"] }, question: { slot: "miles", text: "Got it, a used RAV4 near Seattle. How many miles a year?" }, done: false }));
  const x = await turn(at(r.search, "miles"), "actually make it used, not lease", { providerName: m });
  assert.equal(x.search.deal, "used"); assert.equal(toSearchRequest({ ...x.search, miles_per_year: 10000 }).mode, "used");
  // invariant: the model claims "used" while the search says lease -> its wording is refused
  const liar = fake((cur) => ({ search: { ...cur, deal: "lease" }, question: { slot: "budget", text: "Got it, a used RAV4. What's your budget?" }, done: false }));
  const y = await turn(at(r.search, "budget"), "hmm let me think", { providerName: liar });
  assert.ok(!/used/i.test(y.question.text) || y.search.deal === "used");
  // rules path: the same correction at the miles question
  const z = await turn(at(r.search, "miles"), "actually make it used, not lease");
  assert.equal(z.search.deal, "used"); assert.match(z.question?.text ?? z.message, /Updated: deal: buy used/);
});

await t("QA re-test: tax follows the area (Seattle -> Portland, OR = 0%) unless the user typed their own rate", async () => {
  let r = await turn(null, "I want to lease a RAV4 near Seattle");
  assert.equal(r.search.tax_rate, 0.1105, "Seattle official vehicle rate");
  const p = await turn(at(r.search, "miles"), "actually make it Portland, Oregon instead");
  assert.equal(p.search.area.include[0].city, "Portland"); assert.equal(p.search.area.include[0].state, "OR");
  assert.equal(p.search.tax_rate, 0);
  const own = await turn(at({ ...r.search, tax_rate: 0.101 }, "miles"), "actually make it Portland, Oregon instead");
  assert.equal(own.search.tax_rate, 0.101, "a rate the user typed is kept");
});

await t("QA re-test: 'none, I don't own a car' never sets loyalty (rules and model)", async () => {
  const m = fake((cur) => ({ search: { ...cur, eligible_for: ["loyalty"] }, question: null, done: false }));
  let r = await turn(null, "lease a Honda Civic or Toyota Corolla in Brooklyn, 7.5k miles");
  const x = await turn(at(r.search, "eligibility"), "none, I don't own a car", { providerName: m });
  assert.deepEqual(x.search.eligible_for, []);
});

await t("FRESH-2: questions are never written into slots; reliability / good-buy questions get a neutral answer", async () => {
  let r = await turn(null, "looking for a used truck, F-150 or Ram, under 35k, near DFW");
  assert.deepEqual(r.search.vehicles.map((v) => v.make + " " + (v.model ?? "")), ["Ford F-150", "Ram "]);
  assert.deepEqual(r.search.area.include, [{ region: "dfw" }]);
  const before = r.search.vehicles.length;
  for (const q of ["is a 2021 ram w 50k miles a good buy", "ford or chevy more reliable?"]) {
    const x = await turn(at(r.search, "budget"), q);
    assert.equal(x.search.vehicles.length, before, q); assert.ok(!x.search.vehicles.some((v) => v.make === "Chevrolet"), q);
    assert.equal(x.question.slot, "budget", q);
    assert.match(x.question.text, /can't judge which car is better, more reliable or a good buy/, q);
  }
  const first = await turn(null, "is a 2021 ram w 50k miles a good buy?");
  assert.deepEqual(first.search.vehicles, []); assert.match(first.question.text, /can't judge/);
  const req = await turn(null, "can you find me a used F-150 near Dallas?");
  assert.deepEqual(req.search.vehicles, [{ make: "Ford", model: "F-150" }], "a request phrased as a question is still a request");
});

await t("FRESH-2: 'you dropped the F-150 and Ram' restores them and says so", async () => {
  let r = await turn(null, "looking for a used truck, F-150 or Ram, under 35k, near DFW");
  const s = { ...r.search, vehicles: [], avoid_models: [{ make: "Ford", model: "F-150" }], avoid_makes: ["Ram"] };
  const x = await turn(at(s, "financing"), "you dropped the F-150 and Ram");
  assert.deepEqual(x.search.vehicles.map((v) => v.make).sort(), ["Ford", "Ram"]);
  assert.match(x.question.text, /^Updated: added Ford F-150; added Ram\./);
});

await t("FRESH-2: 'through my credit union' + '6.5%' set financing and APR; summary shows financing and used limits; truck must-have chips", async () => {
  let r = await turn(null, "used F-150 near Dallas TX, max 60k miles, 2019 or newer");
  assert.equal(r.search.used.max_mileage, 60000); assert.equal(r.search.used.min_year, 2019);
  const x = await turn(at(r.search, "financing"), "through my credit union, they quoted 6.5%");
  assert.equal(x.search.financing.type, "own_bank"); assert.equal(x.search.financing.apr, 6.5);
  const sum = summary(x.search);
  assert.equal(sum.find((r) => r.slot === "financing").value, "Own bank or credit union · 6.5% APR");
  assert.equal(sum.find((r) => r.slot === "used_prefs").value, "under 60,000 miles, 2019 or newer");
  const q = nextQuestion({ ...x.search, meta: { ...x.search.meta, pending: "must_haves" } });
  assert.deepEqual(q.chips.slice(0, 4).map((c) => c.value), ["four_wd", "tow_package", "crew_cab", "long_bed"]);
  const suv = nextQuestion({ ...seedSearch("lease an suv"), meta: { ...seedSearch("lease an suv").meta, pending: "must_haves" } });
  assert.deepEqual(suv.chips.slice(0, 2).map((c) => c.value), ["awd", "third_row"]);
  const m = applyAnswer(at(x.search, "must_haves"), { text: "4x4 and a tow package, crew cab" });
  assert.deepEqual(m.must_haves.sort(), ["crew_cab", "four_wd", "tow_package"]);
});

await t("ui-b: used limits from the first message ('max 60k miles, 2019 or newer')", async () => {
  const s = seedSearch("used tesla model 3 near seattle under $25,000, max 60k miles, 2019 or newer");
  assert.deepEqual([s.deal, s.used.max_mileage, s.used.min_year, s.budget.max_out_the_door], ["used", 60000, 2019, 25000]);
});

await t("FRESH-4: 'wife owns a 2019 CR-V' is household Honda loyalty, never a wanted CR-V (spouse, husband, partner, mom, dad, parent, roommate)", async () => {
  for (const who of ["wife", "my wife", "spouse", "husband", "partner", "mom", "dad", "parent", "roommate"]) {
    const s = seedSearch(`lease a Toyota RAV4 in Torrance, ${who} owns a 2019 CR-V`);
    assert.deepEqual(s.vehicles, [{ make: "Toyota", model: "RAV4" }], who);
    assert.deepEqual([s.eligible_for, s.loyalty_makes, s.loyalty_basis], [["loyalty"], ["Honda"], "household"], who);
  }
});

await t("FRESH-4: Orange County, LA and OC, typos and abbreviations resolve; the model's verbatim area is replaced", async () => {
  const area = (text) => applyAnswer(at(seedSearch("lease a civic"), "area"), { text }).area;
  assert.deepEqual(area("Orange County").include, [{ county: "Orange", state: "CA" }]);
  assert.deepEqual(area("LA and OC").include, [{ county: "Los Angeles", state: "CA" }, { county: "Orange", state: "CA" }]);
  assert.deepEqual(area("Torrence, CA as the center, 40 miles").include, [{ city: "Torrance", state: "CA", radius_miles: 40 }]);
  for (const [t, want] of [["SF", { city: "San Francisco", state: "CA", radius_miles: 25 }], ["DFW", { region: "dfw" }], ["NYC", { region: "nyc" }], ["IE", { region: "inland_empire" }], ["SGV", { region: "san_gabriel_valley" }]])
    assert.deepEqual(area(t).include, [want], t);
  // the model stored the user's words with a wrong radius: the rules' reading wins when the model's place is unknown
  const m = fake((cur) => ({ search: { ...cur, area: { include: [{ city: "Torrence", state: "CA", radius_miles: 10 }], exclude: [], text: "Torrence, CA as the center, 40 miles" } }, question: null, done: false }));
  const r = await turn(at(seedSearch("lease a civic"), "area"), "Torrence, CA as the center, 40 miles", { providerName: m });
  assert.deepEqual(r.search.area.include, [{ city: "Torrance", state: "CA", radius_miles: 40 }]);
  assert.equal(r.search.area.text, "Torrance, CA (40 mi)");
});

await t("QA R1: a number only fills a slot when its unit or context matches ('under 25k' at the miles question; '$2,500 due at signing')", async () => {
  const s0 = seedSearch("lease a RAV4 near Seattle");
  let x = applyAnswer(at(s0, "miles"), { text: "under 25k" });
  assert.equal(x.miles_per_year, 25000); assert.deepEqual(x.budget, { max_monthly: null, max_due: null, max_out_the_door: null }, "not also a price");
  x = applyAnswer(at(s0, "miles"), { text: "$350/mo, actually $2,500 due at signing" });
  assert.equal(x.miles_per_year, null, "money is never miles"); assert.equal(x.budget.max_monthly, 350); assert.equal(x.budget.max_due, 2500);
  assert.equal(nextQuestion(x).slot, "miles", "the miles question is asked again");
  x = applyAnswer(at(s0, "budget"), { text: "under $25k" });
  assert.equal(x.miles_per_year, null);
  // after switching to used, the lease-only miles question is not asked again
  const u = applyAnswer(at(s0, "miles"), { text: "actually make it used, not lease" });
  assert.equal(u.deal, "used"); assert.notEqual(nextQuestion(u)?.slot, "miles");
  assert.ok(!summary(u).some((r) => r.slot === "miles"), "no 'Miles per year' row for a used purchase");
});

await t("QA R2: 'also i said crv too not just rav4' ADDS the CR-V and keeps the RAV4", async () => {
  const s0 = { ...seedSearch("lease a rav4 in phoenix"), vehicles: [{ make: "Toyota", model: "RAV4" }] };
  const x = applyAnswer(at(s0, "budget"), { text: "under 350 a month and like 1500 down max also i said crv too not just rav4" });
  assert.deepEqual(x.vehicles.map((v) => v.model), ["RAV4", "CR-V"]); assert.deepEqual(x.avoid_models, []);
  assert.match(turnNotices(x).join(" "), /added Honda CR-V/); assert.ok(!/removed/.test(turnNotices(x).join(" ")));
  assert.equal(x.budget.max_monthly, 350); assert.equal(x.budget.max_due, 1500);
});

await t("QA R4: an area edit replaces the area; 'also' / 'and' / 'plus' add to it", async () => {
  let s0 = applyAnswer(at(seedSearch("lease a Toyota Corolla"), "area"), { text: "LA and OC" });
  assert.equal(s0.area.include.length, 2);
  assert.deepEqual(applyAnswer(at(s0, "area"), { text: "90012" }).area.include, [{ zip: "90012", radius_miles: 50 }]);
  assert.deepEqual(applyAnswer(at(s0, "area"), { text: "Orange County" }).area.include, [{ county: "Orange", state: "CA" }]);
  assert.equal(applyAnswer(at(s0, "area"), { text: "also 90012" }).area.include.length, 3);
  assert.equal(applyAnswer(at(s0, "area"), { text: "plus Riverside County" }).area.include.length, 3);
  // through the engine with a model that appends: the rules' place wins for an area answer
  const m = fake((cur) => ({ search: { ...cur, area: { include: [...cur.area.include, { zip: "90012" }], exclude: [], text: "x" } }, question: null, done: false }));
  const r = await turn(at(s0, "area"), "90012", { providerName: m });
  assert.deepEqual(r.search.area.include, [{ zip: "90012", radius_miles: 50 }]);
});

await t("QA: the browser rules path never adds cars from a question and answers due-at-signing / credit-check questions too", () => {
  const s0 = seedSearch("new truck in dallas");
  const x = applyAnswer(at(s0, "budget"), { text: "also is ford or chevy more reliable" });
  assert.deepEqual(x.vehicles, []); assert.equal(nextQuestion(x).slot, "budget");
  assert.match(nextQuestion(x).text, /can't judge which car is better/);
  for (const [q, re] of [["what's due at signing?", /Due at signing is the money you pay/], ["will this check my credit?", /never runs a credit check/]]) {
    const y = applyAnswer(at(s0, "budget"), { text: q });
    assert.match(nextQuestion(y).text, re, q); assert.equal(nextQuestion(y).slot, "budget");
    assert.ok(nextQuestion(y).base_text && !re.test(nextQuestion(y).base_text), "base_text is the question alone");
  }
});

await t("QA: '$0 due' / 'zero down' set money down to minimum and max due to 0; a defaulted deal says so", async () => {
  const z = seedSearch("lease a civic in Fresno, $0 due at signing");
  assert.equal(z.money_down, "minimum"); assert.equal(z.budget.max_due, 0, "an explicit $0 due at signing caps it");
  const zd = seedSearch("lease a civic, zero down");
  assert.equal(zd.money_down, "minimum"); assert.equal(zd.budget.max_due, null, "zero DOWN is not $0 due at signing");
  let r = await turn(null, "I need a car, idk, something cheap and reliable");
  r = await turn(r.search, "idk whatever is cheapest");
  r = await turn(r.search, "idk whatever is cheapest");
  assert.equal(r.search.deal, "any");
  assert.match(r.question?.text ?? r.message, /Showing leases and purchases, new and used, ranked together by true monthly cost; change it anytime\./);
});

const F23_A = "Hello, I want buy new minivan Odyssey or Sienna or Pacifica near Houston 77002, I have 3 kids. quiero una minivan con tercera fila. Finance with dealer, under $45000 out the door";
const F23_B = "We have already Toyota at home. It help me? And I have Honda Pilot 2015 maybe I trade in";
const F23_C = "quiero comprar una minivan nueva con tercera fila cerca de Houston, menos de 45 mil, con financiamiento. Tengo un Toyota en casa y un Honda Pilot para cambiar";

await t("FRESH2-3: mixed English/Spanish first message: third row, dealer financing, budget, three minivans; partial-Spanish note in rules mode", async () => {
  const s1 = seedSearch(F23_A);
  assert.equal(s1.deal, "new"); assert.deepEqual(s1.vehicles.map((v) => v.model), ["Odyssey", "Sienna", "Pacifica"]);
  assert.ok(s1.must_haves.includes("third_row")); assert.equal(s1.financing.type, "dealer"); assert.equal(s1.budget.max_out_the_door, 45000);
  assert.ok(turnNotices(s1).includes("I understand Spanish partly in this mode; for full Spanish, run Car-tographer on your computer."));
  assert.notEqual(nextQuestion(s1)?.slot, "financing", "'Finance with dealer' is never asked again");
  const r = await turn(null, F23_A);
  assert.match(r.question?.text ?? r.message, /I understand Spanish partly/);
});

await t("FRESH2-3: 'Toyota at home. It help me?' is answered and recorded as household; the trade-in Pilot is never a wanted car", async () => {
  const s1 = seedSearch(F23_A);
  const x = applyAnswer(at(s1, "budget"), { text: F23_B });
  assert.deepEqual(x.vehicles.map((v) => v.model), ["Odyssey", "Sienna", "Pacifica"]);
  assert.deepEqual(x.trade_in, { year: 2015, make: "Honda", model: "Pilot", tentative: true });
  assert.deepEqual([x.eligible_for, x.loyalty_makes, x.loyalty_basis], [["loyalty"], ["Toyota"], "household"]);
  assert.ok(turnNotices(x).includes("Noted: someone in your household owns a Toyota. Some offers are for current owners; the dealer will confirm."));
  assert.equal(summary(x).find((r) => r.slot === "trade_in").value, "2015 Honda Pilot (maybe)");
  const r = await turn(at(s1, "budget"), F23_B);
  assert.match(r.question?.text ?? r.message, /Noted: someone in your household owns a Toyota/);
  assert.ok(!r.search.vehicles.some((v) => v.model === "Pilot"));
  // the model may not put the trade-in back as a wanted car
  const m = fake((cur) => ({ search: { ...cur, vehicles: [...cur.vehicles, { make: "Honda", model: "Pilot" }] }, question: null, done: false }));
  const y = await turn(at(s1, "budget"), F23_B, { providerName: m });
  assert.ok(!y.search.vehicles.some((v) => v.model === "Pilot")); assert.equal(y.search.trade_in.model, "Pilot");
});

await t("FRESH2-3: all-Spanish message: buy new minivan, third row, Houston, under $45k, Toyota at home (household), Pilot as trade-in", () => {
  const x = seedSearch(F23_C);
  assert.equal(x.deal, "new"); assert.deepEqual(x.vehicles, []); assert.deepEqual(x.body, ["minivan"]);
  assert.ok(x.must_haves.includes("third_row")); assert.equal(x.budget.max_out_the_door, 45000);
  assert.deepEqual(x.area.include, [{ region: "houston" }]);
  assert.deepEqual([x.loyalty_makes, x.loyalty_basis], [["Toyota"], "household"]);
  assert.equal(x.trade_in.model, "Pilot");
  for (const [es, en] of [["arrendar un civic", "lease"], ["comprar un rav4 usado", "used"]]) assert.equal(seedSearch(es).deal, en, es);
  assert.equal(seedSearch("quiero arrendar un civic, 12000 millas, pago mensual menos de 300, sin enganche").money_down, "minimum");
});

await t("FRESH2-1: '500. actually drop tesla and add ioniq 6' sets the budget, removes Tesla, adds the Ioniq 6, and confirms both", async () => {
  const r0 = await turn(null, "lease a tesla model 3 or ioniq 5 in denver, 15k mi");
  const x = await turn(at(r0.search, "budget"), "500. actually drop tesla and add ioniq 6");
  assert.deepEqual(x.search.vehicles.map((v) => v.model).sort(), ["Ioniq 5", "Ioniq 6"]);
  assert.ok(!x.search.avoid_models.some((a) => a.model === "Ioniq 6")); assert.equal(x.search.budget.max_monthly, 500);
  assert.match(x.question?.text ?? x.message, /Updated: added Hyundai Ioniq 6; removed Tesla Model 3\./);
  const y = await turn(at(r0.search, "budget"), "760. actually add ioniq 6, drop tesla");
  assert.deepEqual(y.search.vehicles.map((v) => v.model).sort(), ["Ioniq 5", "Ioniq 6"]);
});

await t("FRESH2-1 / FRESH2-2: EV tax credit, money factor and 'should I lease or buy?' get fixed neutral answers in both paths and the slot is asked again", async () => {
  const s0 = seedSearch("lease a tesla model 3 or ioniq 5 in denver, 15k mi");
  const ev = "Car-tographer doesn't calculate EV tax credits. Federal EV credit rules changed in 2025, so check IRS.gov and ask the dealer whether any credit or lease cash is included in an offer.";
  const x = applyAnswer(at(s0, "eligibility"), { text: "is the ev tax credit passed through on leases?" });
  assert.ok(turnNotices(x).includes(ev)); assert.equal(nextQuestion(x).slot, "eligibility");
  const r = await turn(at(s0, "eligibility"), "is the ev tax credit passed through on leases?");
  assert.ok(r.question.text.startsWith(ev));
  const d0 = seedSearch("a used or new car in Columbus OH under $250 a month");
  for (const q of ["Should I lease or buy?", "lease or buy?"]) {
    const y = applyAnswer(at({ ...d0, deal: null }, "deal"), { text: q });
    const txt = nextQuestion(y).text;
    assert.match(txt, /^Leasing means paying for a car's use.*Car-tographer can compare their true monthly cost side by side; it doesn't recommend one\./, q);
    assert.ok(!/couldn't apply that change/.test(txt), q); assert.equal(y.deal, null, q);
  }
  const mf = applyAnswer(at(seedSearch("lease a civic in Columbus OH under $250 a month"), "credit"), { text: "also what does money factor mean??" });
  assert.match(nextQuestion(mf).text, /^The money factor is a lease's interest rate/); assert.equal(nextQuestion(mf).slot, "credit");
});

await t("FRESH2-2: 'new or used, lease or buy' is deal 'any' (all modes, ranked by true monthly cost); vague twice defaults to 'any' with a note", () => {
  const s1 = seedSearch("i need a cheap car in columbus ohio, new or used, lease or buy, under $250 a month, $1500 down max");
  assert.equal(s1.deal, "any");
  const req = toSearchRequest({ ...s1, vehicles: [{ make: "Honda", model: "Civic" }], meta: { ...s1.meta } });
  assert.equal(req.mode, "any");
  const q = nextQuestion(at(seedSearch("a civic in Fresno"), "deal"));
  assert.ok(q.chips.some((c) => c.value === "any"));
  assert.equal(applyAnswer(at(seedSearch("a civic in Fresno"), "deal"), { text: "either works" }).deal, "any");
});

await t("FRESH2-2: 'i dont really have credit yet' -> no credit history; still building -> building; catches say specials assume top-tier credit", () => {
  const s0 = seedSearch("lease a civic in Columbus OH");
  assert.equal(applyAnswer(at(s0, "credit"), { text: "i dont really have credit yet" }).credit_tier, "no_history");
  assert.equal(applyAnswer(at(s0, "credit"), { text: "still building credit" }).credit_tier, "building");
  assert.equal(applyAnswer(at(s0, "credit"), "no_history").credit_tier, "no_history");
  const row = { mode: "lease", monthly: 250, due_at_signing: 1500, term_months: 36, miles_per_year: 10000 };
  const c = trueCost(row, { tax_rate: 0.08, credit_tier: "no_history" });
  assert.ok(c.catches.some((x) => /Advertised specials assume top-tier credit .*no credit history yet/.test(x)));
});

await t("chat: never recommends a purchase (validator strips 'I'd / you should / I recommend'); context lists each offer's cost breakdown", () => {
  for (const bad of ["I'd price a cheaper used car.", "You should go with the Civic.", "I recommend the Accord.", "My pick is #2."]) assert.ok(RECOMMENDS.test(bad), bad);
  assert.ok(!RECOMMENDS.test("The Civic LX ranks #1 at $330/mo all-in; it needs $3,999 at signing."));
  const n = neutralize("The Civic ranks first at $330/mo. I'd price a cheaper used car.");
  assert.match(n, /^The Civic ranks first at \$330\/mo\. \(Car-tographer describes the offers/); assert.ok(!/I'd/.test(n));
  const results = { search: { title: "t", mode: "lease", area: { label: "Fresno" }, assumptions: {}, run: { dealers_read: 1, dealers_blocked: 0 } }, dealers: [{ id: "d-1", name: "A" }],
    offers: [{ rank: 1, dealer_id: "d-1", mode: "lease", vehicle: { year: 2026, make: "Honda", model: "Civic" }, price: { monthly: 229, due_at_signing: 3999, term_months: 36 },
      true_cost: { monthly_all_in: 330, total: 11880, breakdown: { payments: 8015, due_at_signing: 3999, tax: 800, fees: 735, registration: 1050, mileage_penalty: 0 } }, catches: [] }] };
  const sys = buildSystem(results);
  assert.match(sys, /includes: payments \$8,015, due at signing \$3,999, tax \$800, fees \$735, registration \$1,050/);
  assert.match(sys, /True cost includes: payments, money down \(due at signing\), taxes, acquisition, doc and other dealer fees, registration, and the mileage penalty/);
  assert.match(sys, /never recommend what to buy or lease/);
});

await t("R3-2/3: 'My old 2009 Camry died and I do not want another one' never adds the Camry; 'nothing down' is a preference, not $0 due", async () => {
  const text = "My old 2009 Camry died and I do not want another one. I want to lease a Toyota Corolla or a Civic in Brooklyn";
  const s1 = seedSearch(text);
  assert.deepEqual(s1.vehicles.map((v) => v.model), ["Corolla", "Civic"]); assert.deepEqual(s1.avoid_models, [{ make: "Toyota", model: "Camry" }]);
  const r = await turn(null, text);
  assert.ok(!r.search.vehicles.some((v) => v.model === "Camry"));
  const x = applyAnswer(at(s1, "budget"), { text: "Under 300 dollars a month, and please nothing down if you can" });
  assert.equal(x.budget.max_monthly, 300); assert.equal(x.budget.max_due, null); assert.equal(x.money_down, "minimum");
  assert.equal(applyAnswer(at(s1, "money_down"), { text: "as little down as possible" }).budget.max_due, null);
});

await t("R3-3: 'you dropped the F-150 and Ram' when both are there says so; when missing, re-adds them", () => {
  const s1 = seedSearch("used F-150 or Ram near Dallas");
  const x = applyAnswer(at(s1, "financing"), { text: "you dropped the F-150 and Ram" });
  assert.deepEqual(turnNotices(x), ["F-150 and Ram are in your search."]);
  const y = applyAnswer(at({ ...s1, vehicles: [] }, "financing"), { text: "you dropped the F-150 and Ram" });
  assert.equal(y.vehicles.length, 2); assert.match(turnNotices(y)[0], /added Ford F-150; added Ram/);
});

await t("R3-4: a typo'd city keeps its radius ('Torrence, CA, 40 miles') with and without the place data; 'LA and OC' tax is the highest rate, said plainly", () => {
  const a = applyAnswer(at(seedSearch("lease a civic"), "area"), { text: "Torrence, CA, 40 miles" });
  assert.deepEqual(a.area.include, [{ city: "Torrance", state: "CA", radius_miles: 40 }]);
  const lo = seedSearch("lease a civic in LA and OC");
  assert.equal(lo.tax_rate, 0.1025);
  assert.match(summary(lo).find((r) => r.slot === "tax_rate").note, /^This area spans several sales-tax rates \(Los Angeles, CA 10.25%, Orange County, CA \(state rate\) 7.25%\); using the highest, 10.25%/);
});

await t("QA O1: car-deal words are never off-topic; the FRESH2-2 opener is read, not thrown away", async () => {
  for (const q of ["not sure if I should lease or buy", "lease or buy", "$250/mo, $1500 down, new or used"]) assert.equal(isOffTopic(q), false, q);
  for (const q of ["find me a 2 bedroom apartment in austin under 2000", "cheapest 65 inch tv", "rent a car for the weekend in Miami"]) assert.equal(isOffTopic(q), true, q);
  const O = "im 21, a student in columbus ohio. about $250/mo all in, max $1500 down. i dont really have credit yet. open to anything, new or used, lease or buy, something cheap and reliable";
  const r = await turn(null, O);
  assert.equal(r.off_topic, undefined);
  assert.equal(r.search.deal, "any"); assert.equal(r.search.budget.max_monthly, 250); assert.equal(r.search.credit_tier, "no_history");
  assert.deepEqual(r.search.area.include, [{ city: "Columbus", state: "OH", radius_miles: 25 }]);
});

await t("R3-7: 'We have already Toyota at home. It help me?' at the area question is never a place; 'financiar con el dealer' = dealer financing", () => {
  const x = applyAnswer(at(seedSearch("buy a new minivan near nowhere"), "area"), { text: "We have already Toyota at home. It help me?" });
  assert.deepEqual(x.area.include, []); assert.equal(x.area.text, null);
  assert.equal(x.loyalty_basis, "household"); assert.deepEqual(x.loyalty_makes, ["Toyota"]);
  assert.ok(turnNotices(x).some((n) => /^Noted: someone in your household owns a Toyota/.test(n)));
  assert.ok(!(nextQuestion(x).chips ?? []).some((c) => /Bay Area|Southern California/.test(c.label)), "no California region chips without a California context");
  for (const t0 of ["quiero financiar con el dealer una minivan nueva", "financiamiento de la agencia para una minivan nueva"]) assert.equal(seedSearch(t0).financing.type, "dealer", t0);
});

await t("R3-7: Texas registration is a flat estimate (not $450 + $300/yr), labeled with its years; out the door counts the first year", () => {
  const s0 = { ...seedSearch("buy a new sienna near Houston TX"), meta: { ...seedSearch("x").meta, asked: ["budget"] } };
  const req = toSearchRequest(s0);
  assert.deepEqual([req.registration_first_year, req.registration_renewal], [115, 82]); assert.match(req.registration_label, /Texas.*estimate/);
  const [o] = rankRows([{ status: "OFFER", dealer_id: "d", dealer_name: "x", source_url: "https://x.example/", checked_at: "2026-12-20", mode: "new", make: "Toyota", model: "Sienna", trim: "LE", year: 2026, sale_price: 40000, apr: 4.9, finance_term_months: 60 }],
    { tax_rate: req.tax_rate, registration_first_year: 115, registration_renewal: 82, registration_label: req.registration_label, today: "2026-12-22" });
  assert.equal(o.true_cost.breakdown.registration, 115 + 4 * 82); assert.equal(o.true_cost.breakdown.registration_years, 5);
  assert.equal(o.true_cost.out_the_door, Math.round(40000 * 1.0625 + 85 + 115));
  assert.ok(o.true_cost.notes.some((n) => /^registration: 5 years of ownership, an estimate \(Texas/.test(n)));
  assert.equal(toSearchRequest({ ...seedSearch("buy a new civic in Fresno"), meta: { ...seedSearch("x").meta, asked: ["budget"] } }).registration_first_year, undefined, "other states keep the generic estimate");
});

await t("R3-7: the engine serves only a built UI; with none it shows a clear 'UI not built' page (never the web/ source)", async () => {
  const { spawn } = await import("node:child_process");
  const os = await import("node:os"), fsm = await import("node:fs"), pathm = await import("node:path");
  const empty = fsm.mkdtempSync(pathm.join(os.tmpdir(), "ct-noweb-"));
  const port = 4300 + Math.floor(Math.random() * 90);
  const p = spawn(process.execPath, [(await import("node:url")).fileURLToPath(new URL("../server/index.js", import.meta.url)), "--dry-run", "--port", String(port), "--web", empty], { stdio: "ignore" });
  try {
    let body = "";
    for (let i = 0; i < 30 && !body; i++) { await new Promise((r) => setTimeout(r, 200)); body = await fetch(`http://127.0.0.1:${port}/`).then((r) => r.text()).catch(() => ""); }
    assert.match(body, /web UI isn't built yet/); assert.match(body, /npm run build/);
  } finally { p.kill(); fsm.rmSync(empty, { recursive: true, force: true }); }
});

const R36 = "hi im a student, not sure if i should lease or buy, i have like 1500 and want under 250 a month, i dont really have credit yet. columbus";
await t("R3-6 (exact transcript, rules and model paths): unsure -> deal any, $1,500 -> max due, used switch and lease-or-buy answered", async () => {
  const s1 = seedSearch(R36);
  assert.deepEqual([s1.deal, s1.budget.max_monthly, s1.budget.max_due, s1.credit_tier], ["any", 250, 1500, "no_history"]);
  assert.ok(turnNotices(s1).some((n) => /^Noted: no credit history yet\. Advertised specials assume top-tier credit/.test(n)));
  // the model reads "lease": it may not override "unsure"
  const lease = fake((cur) => ({ search: { ...cur, deal: "lease" }, question: null, done: false }));
  const r1 = await turn(null, R36, { providerName: lease });
  assert.equal(r1.search.deal, "any"); assert.equal(r1.search.budget.max_due, 1500);
  for (const opts of [{ useLlm: false }, { providerName: lease }]) {
    const q = await turn(at(r1.search, "must_haves"), "should i lease or buy?", opts);
    assert.match(q.question?.text ?? q.message, /^Leasing means paying for a car's use/); assert.ok(!/A lease is like a long rental/.test(q.question?.text ?? q.message), "one answer, not two");
    const u = await turn(at(r1.search, "must_haves"), "i have 1500 to put down. and could i buy a used car instead?", opts);
    assert.equal(u.search.deal, "used"); assert.equal(u.search.budget.max_due, 1500);
    assert.match(u.question?.text ?? u.message, /Yes\. I've switched the search to used purchases\./); assert.ok(!/can't answer that one/.test(u.question?.text ?? u.message));
  }
  const also = applyAnswer(at({ ...s1, deal: "lease" }, "must_haves"), { text: "could i also look at used?" });
  assert.equal(also.deal, "any"); assert.match(turnNotices(also).join(" "), /I've added used purchases/);
});

await t("R3-5: 'does the 500 include tax?' gets the fixed answer in both paths", async () => {
  const s1 = seedSearch("lease an ioniq 5 in Denver under 500 a month");
  const ans = "Yes. Your limit is compared with the all-in monthly cost, which includes sales tax, fees and registration spread over the term. The advertised payment usually doesn't include them.";
  assert.ok(turnNotices(applyAnswer(at(s1, "miles"), { text: "does the 500 include tax?" })).includes(ans));
  const r = await turn(at(s1, "miles"), "does the 500 include tax?");
  assert.ok((r.question?.text ?? r.message).startsWith(ans)); assert.equal(r.question.slot, "miles");
});

console.log(`${n} talk tests passed`);
