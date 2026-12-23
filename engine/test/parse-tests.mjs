// Tests for lib/parse-rules.mjs:  node engine/test/parse-tests.mjs
import assert from "node:assert/strict";
import { parseQuery, validateQuery, followUp } from "../lib/parse-rules.mjs";

let n = 0;
const t = (text, check) => {
  const q = parseQuery(text);
  try { check(q); assert.deepEqual(validateQuery(q), [], "rules output must satisfy the schema"); }
  catch (e) { console.log("FAILED:", JSON.stringify(text), "\n", JSON.stringify(q)); throw e; }
  n++; console.log("ok -", text);
};

t("Honda Civic or Accord lease under $300/mo near 94103, 10k miles a year", (q) => {
  assert.equal(q.vertical, "car_lease"); assert.equal(q.mode, "lease");
  assert.deepEqual(q.items.map((i) => i.model), ["Civic", "Accord"]);
  assert.equal(q.items[0].make, "Honda");
  assert.equal(q.area.zip, "94103");
  assert.equal(q.budget.max_monthly, 300);
  assert.equal(q.prefs.miles_per_year, 10000);
  assert.deepEqual(q.unknown, []); assert.ok(q.confidence >= 0.9);
});
t("lease a civic sport in Seattle, WA with $2,000 down max", (q) => {
  assert.equal(q.vertical, "car_lease");
  assert.deepEqual(q.items, [{ make: "Honda", model: "Civic", trim: "Sport" }]);
  assert.equal(q.area.text, "Seattle, WA");
  assert.equal(q.budget.max_due, 2000);
});
t("used Tesla Model 3 or Model Y under $30k within 40 miles of Austin", (q) => {
  assert.equal(q.vertical, "car_used"); assert.equal(q.mode, "used");
  assert.deepEqual(q.items.map((i) => `${i.make} ${i.model}`), ["Tesla Model 3", "Tesla Model Y"]);
  assert.equal(q.budget.max_price, 30000);
  assert.equal(q.area.radius_miles, 40); assert.equal(q.area.text, "Austin");
});
t("buy a new RAV4 Hybrid XLE, 36 month loan, 78701", (q) => {
  assert.equal(q.vertical, "car_buy"); assert.equal(q.mode, "new");
  assert.equal(q.items[0].model, "RAV4"); assert.equal(q.items[0].trim, "Hybrid");
  assert.equal(q.prefs.term, 36); assert.equal(q.area.zip, "78701");
});
t("cheapest Grand Cherokee lease, I already own a Jeep, drive about 12,000 miles", (q) => {
  assert.equal(q.items[0].model, "Grand Cherokee");
  assert.equal(q.items.length, 1, "Jeep make is not double-counted");
  assert.equal(q.prefs.loyalty, true); assert.equal(q.prefs.miles_per_year, 12000);
  assert.ok(q.unknown.includes("area"));
  assert.match(followUp(q), /ZIP code or city/);
});
t("Civic near me", (q) => {
  assert.equal(q.vertical, null); assert.ok(q.unknown.includes("mode"));
  assert.match(followUp(q), /lease the Civic, buy it new or buy it used/);
});
t("rent an SUV in Denver for the weekend under $60 a day", (q) => {
  assert.equal(q.vertical, "car_rental"); assert.equal(q.mode, "rent");
  assert.equal(q.area.text, "Denver");
});
t("2 bedroom apartment in Brooklyn under $3,500", (q) => {
  assert.equal(q.vertical, "apartment"); assert.equal(q.mode, "rent");
  assert.deepEqual(q.items, [{ make: null, model: "2 bedroom" }]);
  assert.equal(q.area.text, "Brooklyn"); assert.equal(q.budget.max_price, 3500);
});
t("studio for rent near downtown under 2000/mo", (q) => {
  assert.equal(q.vertical, "apartment"); assert.equal(q.budget.max_monthly, 2000);
  assert.equal(q.area.text, "Downtown");
});
t("cheapest 65 inch TV under $600", (q) => {
  assert.equal(q.vertical, "product"); assert.equal(q.mode, "buy");
  assert.match(q.items[0].model, /65 inch tv/i); assert.equal(q.budget.max_price, 600);
  assert.ok(!q.unknown.includes("area"));
});
t("Kia EV6 or Hyundai Ioniq 5 lease, 24 months, 7500 miles per year, Portland, OR 97201, $3k due at signing", (q) => {
  assert.deepEqual(q.items.map((i) => i.model), ["EV6", "Ioniq 5"]);
  assert.equal(q.prefs.term, 24); assert.equal(q.prefs.miles_per_year, 7500);
  assert.equal(q.area.zip, "97201"); assert.equal(q.area.text, "Portland, OR"); assert.equal(q.budget.max_due, 3000);
});
t("Is the IS or ES cheaper to lease?", (q) => {
  assert.equal(q.items.length, 0, "short model names need their make");
});
t("lease a Lexus ES 300", (q) => {
  assert.equal(q.items[0].make, "Lexus"); assert.equal(q.items[0].model, "ES");
  assert.equal(q.budget.max_monthly, undefined);
});
t("I don't qualify for loyalty, want a CR-V lease in 30301", (q) => {
  assert.equal(q.prefs.loyalty, false); assert.equal(q.items[0].model, "CR-V"); assert.equal(q.area.zip, "30301");
});
t("Want to lease a Honda Civic hybrid or maybe an Accord, nothing over 350 a month, under 3 grand down, I already lease a Honda, live in Oakland", (q) => {
  assert.equal(q.vertical, "car_lease"); assert.equal(q.budget.max_monthly, 350); assert.equal(q.budget.max_due, 3000);
  assert.equal(q.prefs.loyalty, true); assert.equal(q.area.text, "Oakland"); assert.equal(q.items[0].trim, "Hybrid");
});
t("thinking about leasing a civic or corolla.", (q) => assert.deepEqual(q.items.map((i) => i.model), ["Civic", "Corolla"], "a sentence period after a model"));
t("a VW ID.4 lease", (q) => assert.equal(q.items[0].model, "ID.4"));
t("", (q) => { assert.equal(q.vertical, null); assert.ok(q.confidence <= 0.2); assert.match(followUp(q), /What are you looking for/); });

// annual mileage phrasings (bug report from agent-ui-b)
for (const [text, miles] of [["lease a Civic, 10k miles", 10000], ["10K miles", 10000], ["lease a civic 10k mi", 10000],
  ["12,000 miles a year", 12000], ["7.5k mi/yr", 7500], ["12,000 miles/yr", 12000], ["12000mi/yr", 12000], ["15000 miles per year", 15000],
  ["10,000 annual miles", 10000], ["mileage 12k", 12000], ["12k/yr", 12000], ["drive about 12k a year", 12000],
  ["Civic lease under $300, 10k miles", 10000]]) {
  t(text, (q) => assert.equal(q.prefs.miles_per_year, miles));
}
t("lease civic 10k miles within 40 miles of Austin", (q) => { assert.equal(q.prefs.miles_per_year, 10000); assert.equal(q.area.radius_miles, 40); });
t("within 25 miles of 94103", (q) => { assert.equal(q.prefs.miles_per_year, undefined); assert.equal(q.area.radius_miles, 25); });
t("used Civic under 30k miles", (q) => assert.equal(q.prefs.miles_per_year, undefined, "odometer, not yearly"));
t("used Model 3 with 40,000 miles", (q) => assert.equal(q.prefs.miles_per_year, undefined, "odometer, not yearly"));

// validator rejects bad LLM output
assert.ok(validateQuery({ vertical: "boat" }).length > 0);
assert.ok(validateQuery({ ...parseQuery("lease a civic in 94103"), area: { text: "x", zip: "9410" } }).some((e) => /zip/.test(e)));
assert.ok(validateQuery({ ...parseQuery("lease a civic in 94103"), mode: "used" }).some((e) => /does not fit/.test(e)));
assert.ok(validateQuery({ ...parseQuery("lease a civic in 94103"), extra: 1 }).some((e) => /not allowed/.test(e)));
n++; console.log("ok - validator rejects bad output");

console.log(`\n${n} parse tests passed`);
