// "What are you looking for?" parser, rule and keyword based. A pure ES module: no Node APIs, so the browser
// imports the same file (web-b's no-engine mode) and the engine uses it as the fallback for POST /api/parse.
//
// parseQuery(text) -> {
//   vertical: "car_lease" | "car_buy" | "car_used" | "car_rental" | "apartment" | "product" | null,
//   mode: "lease" | "new" | "used" | "rent" | "buy" | null,
//   items: [{ make, model, trim? }],                 // product: make = brand or null, model = what it is
//   area: { text, zip?, radius_miles? },             // text "" when no area was found
//   budget: { max_monthly?, max_due?, max_price? },
//   prefs: { miles_per_year?, term?, loyalty? },
//   unknown: ["area" | "items" | "mode", ...],       // key things the text did not say
//   confidence: 0..1
// }
// Also exported: QUERY_SCHEMA (JSON Schema of the result), validateQuery(obj), followUp(query).

export const VERTICALS = ["car_lease", "car_buy", "car_used", "car_rental", "apartment", "product"];
export const MODES = ["lease", "new", "used", "rent", "buy"];
const VERTICAL_MODE = { car_lease: "lease", car_buy: "new", car_used: "used", car_rental: "rent", apartment: "rent", product: "buy" };

// ---- vocabulary --------------------------------------------------------------------------------------------
export const MAKES = {
  Acura: ["Integra", "TLX", "RDX", "MDX", "ZDX"],
  Audi: ["A3", "A4", "A5", "A6", "Q3", "Q4 e-tron", "Q5", "Q7", "Q8", "e-tron GT"],
  BMW: ["2 Series", "3 Series", "4 Series", "5 Series", "X1", "X3", "X5", "i4", "i5", "iX"],
  Chevrolet: ["Malibu", "Trax", "Trailblazer", "Equinox", "Blazer", "Traverse", "Tahoe", "Silverado", "Colorado", "Bolt", "Corvette"],
  Ford: ["Maverick", "Ranger", "F-150", "Escape", "Bronco Sport", "Bronco", "Explorer", "Mustang Mach-E", "Mustang", "Expedition"],
  GMC: ["Terrain", "Acadia", "Sierra", "Canyon", "Yukon"],
  Honda: ["Civic", "Accord", "CR-V", "HR-V", "Pilot", "Passport", "Odyssey", "Ridgeline", "Prologue"],
  Hyundai: ["Elantra", "Sonata", "Kona", "Tucson", "Santa Fe", "Palisade", "Ioniq 5", "Ioniq 6", "Venue"],
  Jeep: ["Compass", "Cherokee", "Grand Cherokee", "Wrangler", "Gladiator"],
  Kia: ["Forte", "K5", "Seltos", "Sportage", "Sorento", "Telluride", "Niro", "EV6", "EV9", "Carnival", "Soul"],
  Lexus: ["IS", "ES", "UX", "NX", "RX", "GX", "TX"],
  Mazda: ["Mazda3", "CX-30", "CX-5", "CX-50", "CX-70", "CX-90", "MX-5 Miata"],
  "Mercedes-Benz": ["C-Class", "E-Class", "GLA", "GLB", "GLC", "GLE", "EQB", "EQE"],
  Nissan: ["Sentra", "Altima", "Kicks", "Rogue", "Pathfinder", "Murano", "Frontier", "Leaf", "Ariya"],
  Subaru: ["Impreza", "Crosstrek", "Forester", "Outback", "Ascent", "Legacy", "WRX", "Solterra"],
  Tesla: ["Model 3", "Model Y", "Model S", "Model X", "Cybertruck"],
  Toyota: ["Corolla Cross", "Corolla", "Camry", "Prius", "RAV4", "Highlander", "Grand Highlander", "4Runner", "Tacoma", "Tundra", "Sienna", "bZ4X", "Crown"],
  Volkswagen: ["Jetta", "Taos", "Tiguan", "Atlas", "ID.4"],
  Volvo: ["XC40", "XC60", "XC90", "EX30"],
  Ram: ["1500", "2500", "3500", "ProMaster"],
  Dodge: ["Charger", "Durango", "Hornet"],
  Chrysler: ["Pacifica", "Voyager"],
  Buick: ["Envista", "Encore GX", "Envision", "Enclave"],
  Cadillac: ["CT4", "CT5", "XT4", "XT5", "XT6", "Lyriq", "Escalade"],
  Genesis: ["G70", "G80", "GV60", "GV70", "GV80"],
  Lincoln: ["Corsair", "Nautilus", "Aviator", "Navigator"],
  Mitsubishi: ["Mirage", "Outlander", "Eclipse Cross"],
  Infiniti: ["QX50", "QX60", "QX80"],
  Rivian: ["R1S", "R1T"],
};
const MAKE_ALIASES = { chevy: "Chevrolet", vw: "Volkswagen", mercedes: "Mercedes-Benz", benz: "Mercedes-Benz" };
const TRIMS = ["Sport Touring", "Sport-L", "EX-L", "Long Range", "Limited", "Platinum", "Touring", "Premium", "Performance",
  "Hybrid", "XLE", "XSE", "LX", "EX", "SE", "LE", "SEL", "SV", "SL", "Sport", "Base", "RWD", "AWD", "Si", "Type R", "TRD"];

// lowercase lookups, longest names first so "Grand Cherokee" beats "Cherokee" and "Model 3" stays whole
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9.]+/g, " ").replace(/\.+(?=\s|$)/g, " ").replace(/\s+/g, " ").trim();   // keep "ID.4", drop sentence periods
// also the spelling without the hyphen/space people type: "crv", "hrv", "cx5", "f150", "rav 4" is covered by "rav4" itself
const MODEL_INDEX = Object.entries(MAKES).flatMap(([make, models]) => models.flatMap((model) => {
  const key = norm(model), tight = key.replace(/ /g, "");
  return [{ make, model, key }, ...(tight !== key && tight.length >= 3 && /[a-z]/.test(tight) && /\d|^[a-z]{2}v$|-/.test(tight + (model.includes("-") ? "-" : "")) ? [{ make, model, key: tight }] : [])];
}))
  .sort((a, b) => b.key.length - a.key.length);
const MAKE_INDEX = [...Object.keys(MAKES).map((m) => [norm(m), m]), ...Object.entries(MAKE_ALIASES)].sort((a, b) => b[0].length - a[0].length);

const CITIES = ["New York", "Los Angeles", "Chicago", "Houston", "Phoenix", "Philadelphia", "San Antonio", "San Diego", "Dallas",
  "San Jose", "Austin", "Jacksonville", "Fort Worth", "Columbus", "Charlotte", "San Francisco", "Indianapolis", "Seattle",
  "Denver", "Washington", "Boston", "Nashville", "Detroit", "Portland", "Las Vegas", "Memphis", "Louisville", "Baltimore",
  "Milwaukee", "Albuquerque", "Tucson", "Fresno", "Sacramento", "Kansas City", "Atlanta", "Miami", "Raleigh", "Omaha",
  "Minneapolis", "Tampa", "Orlando", "Pittsburgh", "Cincinnati", "St. Louis", "Cleveland", "Salt Lake City", "Oakland",
  "Santa Barbara", "Bay Area", "Brooklyn", "Queens"];
const STATES = "AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC".split(" ");

const WORDS = {
  rent: /\b(rent(al|ing)?|hire|for a (week|weekend|few days))\b/i,
  apartment: /\b(apartment|apt|studio|condo|loft|townhouse|flat|\d\s?(br|bd|bed(room)?s?)|one[- ]bed(room)?|two[- ]bed(room)?|sublet)\b/i,
  lease: /\b(leas(e|es|ing))\b/i,
  used: /\b(used|pre[- ]?owned|cpo|certified|second[- ]hand)\b/i,
  buy: /\b(buy(ing)?|purchas(e|ing)|financ(e|ing)|cash|own(ing)?|new car|brand new)\b/i,
  carish: /\b(car|cars|suv|sedan|truck|hatchback|minivan|ev|hybrid|vehicle|crossover|coupe|wagon)\b/i,
  productish: /\b(cheapest|best price|deal on|deals on|buy|price of|sale on|discount)\b/i,
};

// ---- helpers -----------------------------------------------------------------------------------------------
const toNum = (s, k) => {
  const n = Number(String(s).replace(/[$,\s]/g, ""));
  return k ? n * 1000 : n;
};

function findItems(text) {
  const t = " " + norm(text) + " ";
  const items = [];
  const taken = [];
  const free = (i, len) => !taken.some(([a, b]) => i < b && i + len > a);
  for (const m of MODEL_INDEX) {
    const re = new RegExp(`\\s${m.key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=\\s)`, "g");
    let hit;
    while ((hit = re.exec(t))) {
      // ambiguous short names ("is", "es", "ux", "gx", "tx", "x1"...) only count next to their make
      if ((m.key.length <= 2 || /^\d+$/.test(m.key)) && !new RegExp(`\\b${norm(m.make)}\\b`).test(t)) continue;   // "1500" only next to "Ram"
      if (!free(hit.index, m.key.length + 1)) continue;
      taken.push([hit.index, hit.index + m.key.length + 1]);
      const after = text.slice(0).toLowerCase();
      let trim;
      const pos = after.indexOf(m.model.toLowerCase());
      if (pos >= 0) {
        const tail = text.slice(pos + m.model.length, pos + m.model.length + 24);
        trim = TRIMS.find((tr) => new RegExp(`^[\\s,]*${tr.replace(/[-]/g, "[- ]?")}\\b`, "i").test(tail));
      }
      items.push({ make: m.make, model: m.model, ...(trim ? { trim } : {}), _at: hit.index });
    }
  }
  // a make named with no model -> { make, model: null }
  for (const [key, make] of MAKE_INDEX) {
    if (new RegExp(`\\s${key}(?=\\s)`).test(t) && !items.some((i) => i.make === make)) {
      items.push({ make, model: null, _at: t.indexOf(" " + key + " ") });
    }
  }
  return items.sort((a, b) => a._at - b._at).map(({ _at, ...i }) => i);
}

function findArea(text) {
  const area = { text: "" };
  const zip = /(?<![$\d,.])\b(\d{5})(?:-\d{4})?\b(?!\s*(k\b|miles?|mi\b|\/|per|a\s+(month|year)|down|due|dollars))/i.exec(text);
  if (zip) area.zip = zip[1];
  const rad = /\b(?:within|in a|inside|up to)?\s*(\d{1,3})\s*(?:-|\s)?(?:miles?|mi)\b(?!\s*(?:a|per|\/)\s*(?:year|yr|month))\s*(?:radius|of|from|around|away)?/i.exec(text);
  if (rad && !/k\s*miles|,\d{3}\s*miles/i.test(rad[0]) && Number(rad[1]) <= 500 && /within|radius|of|from|around|away|inside|up to/i.test(rad[0])) area.radius_miles = Number(rad[1]);
  // "City, ST"
  const cs = /\b([A-Z][a-zA-Z.]+(?:\s[A-Z][a-zA-Z.]+){0,3}),\s*([A-Z]{2})\b/.exec(text);
  if (cs && STATES.includes(cs[2])) area.text = `${cs[1]}, ${cs[2]}`;
  if (!area.text) {
    const city = CITIES.find((c) => new RegExp(`\\b${c.replace(/\./g, "\\.")}\\b`, "i").test(text));
    if (city) area.text = city;
  }
  if (!area.text) {
    // "near downtown springfield", "in the north end" ... up to a stop word
    const near = /\b(?:near|around|close to|in)\s+((?:the\s)?[a-z][a-z .'-]{2,40}?)(?=\s+(?:under|below|for|with|within|lease|leasing|to|that|and|max|budget|around|less|at|\$|\d)|[,.;!?]|$)/i.exec(text);
    if (near && !/^(a|an|the)?\s*(month|year|week|budget|cash|stock|transit|total|good|great)\b/i.test(near[1]) && !findItems(near[1]).length)
      area.text = near[1].trim().replace(/\b\w/g, (c) => c.toUpperCase());
  }
  if (!area.text && area.zip) area.text = area.zip;
  return area;
}

function findBudget(text, vertical) {
  const b = {};
  const MONEY = String.raw`\$?\s?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s?(k|grand|thousand)?\b`;
  const monthly = new RegExp(MONEY + String.raw`\s*(?:\/\s?mo(?:nth)?|a month|per month|monthly|\/m\b|pm\b)`, "ig");
  const due = new RegExp(String.raw`(?:${MONEY}\s*(?:down|due|at signing|drive[- ]off|out of pocket|up ?front))|(?:(?:down(?: payment)?|due at signing|up ?front)\s*(?:of|under|max|below|<)?\s*${MONEY})`, "ig");
  let m;
  while ((m = monthly.exec(text))) b.max_monthly = toNum(m[1], m[2]);
  while ((m = due.exec(text))) b.max_due = toNum(m[1] ?? m[3], m[2] ?? m[4]);
  const cap = new RegExp(String.raw`\b(?:under|below|max(?:imum)?|budget(?: of| is)?|less than|up to|no more than|(?:nothing |not )?over|<)\s*` + MONEY, "ig");
  while ((m = cap.exec(text))) {
    const n = toNum(m[1], m[2]);
    const tail = text.slice(m.index + m[0].length, m.index + m[0].length + 20);
    if (/^\s*(\/\s?mo|a month|per month|monthly|down|due|miles|mi\b)/i.test(tail)) continue;   // handled above / not money
    if (b.max_monthly === n || b.max_due === n) continue;
    // a bare "under 300" is a monthly figure for leases and rentals; big numbers are a price
    if (n < 2000 && ["car_lease", "car_rental", "apartment"].includes(vertical)) b.max_monthly = n;
    else if (n >= 2000 || vertical === "product") b.max_price = n;
    else b.max_monthly = n;
  }
  return b;
}

function findPrefs(text) {
  const p = {};
  // annual mileage, most specific pattern first; a bare "10k miles" counts only when it isn't odometer talk
  const N = String.raw`(\d{1,2}(?:[.,]\d)?\s?k|\d{1,2},\d{3}|\d{4,5})`;
  const YEAR = String.raw`\s*(?:a|per|\/|each|every)?\s*(?:year|yr|annually)\b`;
  const patterns = [
    new RegExp(String.raw`\b${N}\s*(?:miles?|mi)?${YEAR}`, "i"),                                  // 12,000 miles a year, 7.5k mi/yr, 12k/yr
    new RegExp(String.raw`\b${N}\s*(?:annual|yearly)\s*(?:miles?|mileage)\b`, "i"),              // 10,000 annual miles
    new RegExp(String.raw`\b(?:annual mileage|mileage|miles per year|miles a year)\s*(?:of|is|:|about|around|~)?\s*${N}`, "i"), // mileage 12k
    new RegExp(String.raw`\b(?:drive|driving)\s*(?:about|around|roughly|~)?\s*${N}\s*(?:miles?|mi)?\b`, "i"),  // drive about 12k
    new RegExp(String.raw`(?<!\b(?:under|below|less than|fewer than|with|has|only|max|within|odometer)\s{1,3})\b${N}\s*(?:miles?|mi)\b(?!\s*(?:of|from|away|radius|range|on (?:it|the)|odometer))`, "i"), // 10k miles
  ];
  const usedCar = WORDS.used.test(text);
  for (const [i, re] of patterns.entries()) {
    if (i === patterns.length - 1 && usedCar) break;            // "used Civic 10k miles" is the odometer, not a yearly figure
    const m = re.exec(text);
    if (!m) continue;
    const raw = m[1].toLowerCase().replace(/\s/g, "");
    const v = raw.endsWith("k") ? Math.round(parseFloat(raw.replace(",", ".")) * 1000) : toNum(raw);
    if (v >= 3000 && v <= 50000) { p.miles_per_year = v; break; }
  }
  const term = /\b(\d{2})\s*(?:-|\s)?(?:months?|mo)\b(?!\s*(?:old|ago))/i.exec(text) || /\b(\d)\s*(?:-|\s)?(?:years?|yr)\s*(?:lease|loan|term)\b/i.exec(text);
  if (term) { const n = Number(term[1]); p.term = n < 10 ? n * 12 : n; }
  if (/\b(no|not|without|don'?t (have|qualify for))\s+(loyalty|current owner)/i.test(text)) p.loyalty = false;
  else if (/\b(loyalty|current (\w+ )?owner|already (own|lease|have) an?)\b/i.test(text)) p.loyalty = true;
  return p;
}

const CAR_DEAL = /\b(leas(e|es|ing)|financ(e|ing)|apr|msrp|dealer(ship)?s?|trade[- ]?in|down payment|\$?\d+\s*down|\/\s?mo\b|per month|a month|mpg|miles (a|per) year|credit (score|union)|new or used|used or new|lease or buy|buy or lease|cpo|certified pre-?owned|pre-?owned)\b/i;

// ---- main -------------------------------------------------------------------------------------------------
export function parseQuery(text) {
  text = String(text ?? "").slice(0, 500);
  const items = findItems(text);
  const isApt = WORDS.apartment.test(text) && !items.some((i) => i.model);
  // car-deal words count as a car search even with no car named ("not sure if I should lease or buy", "$250/mo, $1500 down")
  const isCar = items.length > 0 || WORDS.carish.test(text) || (!isApt && CAR_DEAL.test(text));
  let vertical = null;
  if (isApt) vertical = "apartment";
  else if (isCar && WORDS.rent.test(text) && !WORDS.lease.test(text)) vertical = "car_rental";
  else if (isCar && WORDS.lease.test(text)) vertical = "car_lease";
  else if (isCar && WORDS.used.test(text)) vertical = "car_used";
  else if (isCar && WORDS.buy.test(text)) vertical = "car_buy";
  else if (isCar) vertical = null;                                   // a car, but lease / new / used not said
  else if (WORDS.rent.test(text) && /\b(place|room|home|house)\b/i.test(text)) vertical = "apartment";
  else if (text.trim() && (WORDS.productish.test(text) || /\b(tv|laptop|phone|headphones|mattress|sofa|couch|bike|camera|fridge|washer|dryer)\b/i.test(text))) vertical = "product";

  const outItems = vertical === "product" || vertical === "apartment"
    ? productItems(text, vertical) : items;
  const area = findArea(text);
  const budget = findBudget(text, vertical);
  const prefs = findPrefs(text);
  const unknown = [];
  if (!outItems.length && vertical !== "apartment") unknown.push("items");
  if (!vertical) unknown.push("mode");
  if (!area.text && !area.zip && vertical !== "product") unknown.push("area");
  const found = [vertical ? 1 : 0, outItems.length || vertical === "apartment" ? 1 : 0, area.text || area.zip || vertical === "product" ? 1 : 0];
  const confidence = Math.round((0.1 + 0.3 * found[0] + 0.3 * found[1] + 0.3 * found[2]) * 100) / 100;
  return { vertical, mode: vertical ? VERTICAL_MODE[vertical] : null, items: outItems, area, budget, prefs, unknown, confidence };
}

function productItems(text, vertical) {
  if (vertical === "apartment") {
    const br = /\b(studio|\d)\s?(?:br|bd|bed(?:room)?s?)?\b/i.exec(text.match(WORDS.apartment)?.[0] ?? "");
    return br ? [{ make: null, model: /studio/i.test(br[1]) ? "studio" : `${br[1]} bedroom` }] : [];
  }
  const head = text.split(/\b(?:under|below|less than|max(?:imum)?|up to|budget|no more than|near|around|within)\b|\$|[,;]/i)[0];
  const what = head.replace(/\b(i('|’)?m looking for|looking for|i want|i need|find me|show me|the|a|an|cheapest|best price (on|for)|deals? (on|for)|buy(ing)?|price of|for|in)\b/gi, " ")
    .replace(/\s+/g, " ").trim();
  return what ? [{ make: null, model: what.slice(0, 60) }] : [];
}

/** One short clarifying question for the most important missing piece, or null. */
export function followUp(q) {
  if (!q.vertical && q.items?.length) { const it = q.items[0].model ? `the ${q.items[0].model}` : "it"; return `Do you want to lease ${it}, buy it new or buy it used?`; }
  if (!q.vertical) return "What are you looking for: a car to lease or buy, a rental car, an apartment or a product?";
  if (!q.items?.length && q.vertical.startsWith("car_")) return "Which car models should I look for?";
  if (!q.area?.text && !q.area?.zip && q.vertical !== "product") return q.vertical === "apartment" ? "Which neighborhood or ZIP code?" : "Where should I search? A ZIP code or city is enough.";
  return null;
}

// ---- schema + validation (for LLM output) --------------------------------------------------------------------
const num = { type: "number", minimum: 0 };
export const QUERY_SCHEMA = {
  type: "object", additionalProperties: false,
  required: ["vertical", "mode", "items", "area", "budget", "prefs", "unknown", "confidence"],
  properties: {
    vertical: { enum: [...VERTICALS, null] },
    mode: { enum: [...MODES, null] },
    items: { type: "array", maxItems: 10, items: { type: "object", additionalProperties: false, required: ["make", "model"],
      properties: { make: { type: ["string", "null"] }, model: { type: ["string", "null"] }, trim: { type: "string" } } } },
    area: { type: "object", additionalProperties: false, required: ["text"],
      properties: { text: { type: "string" }, zip: { type: "string", pattern: "^\\d{5}$" }, radius_miles: num } },
    budget: { type: "object", additionalProperties: false, properties: { max_monthly: num, max_due: num, max_price: num } },
    prefs: { type: "object", additionalProperties: false, properties: { miles_per_year: num, term: num, loyalty: { type: "boolean" } } },
    unknown: { type: "array", items: { type: "string" } },
    confidence: { type: "number", minimum: 0, maximum: 1 },
  },
};

/** Minimal validator for exactly QUERY_SCHEMA (no dependency). Returns a list of problems; [] means valid. */
export function validateQuery(q) {
  const errs = [];
  const check = (v, s, p) => {
    if (s.enum) { if (!s.enum.includes(v)) errs.push(`${p} must be one of ${s.enum.join(", ")}`); return; }
    const types = [].concat(s.type);
    const t = v === null ? "null" : Array.isArray(v) ? "array" : typeof v;
    if (!types.includes(t) && !(t === "number" && types.includes("integer"))) { errs.push(`${p} must be ${types.join(" or ")}`); return; }
    if (t === "number" && (!Number.isFinite(v) || (s.minimum !== undefined && v < s.minimum) || (s.maximum !== undefined && v > s.maximum))) errs.push(`${p} out of range`);
    if (t === "string" && s.pattern && !new RegExp(s.pattern).test(v)) errs.push(`${p} has the wrong format`);
    if (t === "array") { if (s.maxItems && v.length > s.maxItems) errs.push(`${p} too long`); v.forEach((x, i) => check(x, s.items, `${p}[${i}]`)); }
    if (t === "object") {
      for (const k of s.required ?? []) if (!(k in v)) errs.push(`${p}.${k} missing`);
      for (const [k, x] of Object.entries(v)) {
        if (!s.properties[k]) { if (s.additionalProperties === false) errs.push(`${p}.${k} not allowed`); continue; }
        if (x === undefined) continue;
        check(x, s.properties[k], `${p}.${k}`);
      }
    }
  };
  check(q, QUERY_SCHEMA, "query");
  if (!errs.length && q.vertical && q.mode !== VERTICAL_MODE[q.vertical] && !(q.vertical === "apartment" && q.mode === "buy"))
    errs.push(`query.mode ${q.mode} does not fit vertical ${q.vertical}`);
  return errs;
}
