// Shared rules for the dealer directory: the record schema, the facts-only field list, make detection, the
// non-car filter and the "looks like a person's name" check. Used by tools/build.mjs and tools/validate.mjs.
// Pure ES module (no Node APIs).

export const SCHEMA_VERSION = 1;

// Every published row has exactly these keys (null when the source does not give the fact).
export const FIELDS = ["id", "name", "address", "city", "state", "zip", "lat", "lng", "website", "phone", "makes", "makes_source",
  "source", "source_id", "source_url", "retrieved", "also_in"];
export const SOURCES = ["ct-dmv", "ny-dmv", "wikidata", "osm"];

// Never allowed anywhere in a row: people, prices, opinions, media.
export const FORBIDDEN_KEY = /owner|licensee|person|contact_?name|first_?name|last_?name|email|e_mail|cell|mobile|salesperson|manager|price|msrp|offer|rating|review|stars|photo|image|logo|ad_?text|fine_?print|verified|partner|recommended/i;

export const MAKES = ["Acura", "Alfa Romeo", "Audi", "BMW", "Buick", "Cadillac", "Chevrolet", "Chrysler", "Dodge", "Fiat", "Ford", "Genesis",
  "GMC", "Honda", "Hyundai", "Infiniti", "Jaguar", "Jeep", "Kia", "Land Rover", "Lexus", "Lincoln", "Maserati", "Mazda", "Mercedes-Benz",
  "Mini", "Mitsubishi", "Nissan", "Polestar", "Porsche", "Ram", "Rivian", "Subaru", "Tesla", "Toyota", "Volkswagen", "Volvo",
  "Bentley", "Rolls-Royce", "Ferrari", "Lamborghini", "Aston Martin", "McLaren", "Lucid", "Karma", "VinFast", "Ineos", "Lotus"];
const CDJR = ["Chrysler", "Dodge", "Jeep", "Ram"];
// Aliases, misspellings found in the sources, and the NY list's truncated spellings ("DANA FRD LNCLN", "VLKSWGEN").
const MAKE_ALIASES = { chevy: "Chevrolet", vw: "Volkswagen", mercedes: "Mercedes-Benz", "mercedes benz": "Mercedes-Benz", benz: "Mercedes-Benz",
  "chrsyler": "Chrysler", "cdjr": CDJR, "cjdr": CDJR, "cdjrf": [...CDJR, "Fiat"], "gm": ["Chevrolet", "GMC", "Buick", "Cadillac"], "landrover": "Land Rover",
  "mini cooper": "Mini", "rolls royce": "Rolls-Royce", "rlls ryce": "Rolls-Royce", "alfa": "Alfa Romeo", "aplha romeo": "Alfa Romeo",
  frd: "Ford", lncln: "Lincoln", jag: "Jaguar", "ld rvr": "Land Rover", vlkswgen: "Volkswagen", vlkswgn: "Volkswagen", hyndai: "Hyundai",
  hyandai: "Hyundai", sbaru: "Subaru", chryslr: "Chrysler", chevrlt: "Chevrolet", chvrlet: "Chevrolet", chevorlet: "Chevrolet", chev: "Chevrolet",
  cad: "Cadillac", catillac: "Cadillac", lmbrghn: "Lamborghini", bntly: "Bentley", infinity: "Infiniti", grenadier: "Ineos", licoln: "Lincoln",
  volkswagon: "Volkswagen", hundai: "Hyundai", acrua: "Acura" };

/**
 * Makes named in a business name ("SMITH HONDA", "CDJR OF X"). This is only what the name says: it is NOT a
 * statement that the business is a franchised or authorized dealer of that make.
 */
export function makesFromName(name) {
  const n = " " + String(name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ") + " ";
  const out = new Set();
  for (const m of MAKES) if (n.includes(" " + m.toLowerCase().replace(/[^a-z0-9]+/g, " ") + " ")) out.add(m);
  for (const [k, v] of Object.entries(MAKE_ALIASES)) if (n.includes(" " + k + " ")) for (const x of [].concat(v)) out.add(x);
  // "Ram", "Mini", "Lotus" and "Karma" are common words; only count them next to another make or a dealer word
  if (out.has("Ram") && !/\b(dodge|jeep|chrysler|cdjr|cjdr|cdjrf|trucks?)\b/.test(n)) out.delete("Ram");
  if (out.has("Mini") && !/\b(bmw|cooper)\b/.test(n) && !/ mini of /.test(n) && !/ mini $/.test(n) && !/^ mini /.test(n)) out.delete("Mini");
  if (out.has("Lotus") && !/ lotus (of|motor|super|cars?) /.test(n)) out.delete("Lotus");
  if (out.has("Karma") && out.size === 1 && n.trim().split(" ").length > 3) out.delete("Karma");
  return [...out].sort();
}

/** Makes that are no longer sold new in the US. A non-license source row named only for one of these is stale. */
export const DEFUNCT_MAKE = /\b(oldsmobile|saturn|pontiac|plymouth|hummer|saab|scion)\b/i;

/** Dealers of motorcycles, boats, RVs, trailers, heavy trucks or powersports: out of scope for v1 (new CARS). */
export const NON_CAR = /\b(harley|davidson|livewire|motorcycles?|cycles?|powersports?|power ?(&|and)? ?sports?|moto|motoplex|scooters?|marine|boats?|yachts?|rv|rvs|camper|campers|trailers?|trl|motor ?homes?|yamaha|kawasaki|ducati|triumph|polaris|can-am|indian motorcycle|ktm|husqvarna|freightl\w*|peterbilt|kenworth|mack (trucks?|sales)|western star|international trucks?|isuzu trucks?|hino|volvo trucks|bus|buses|golf carts?|golf cars?|atv|snowmobiles?|ski-?doo|fire|apparatus|rescue|emergency|ladders?|scaffolds?|equipment|equp|machinery|tractors?|bobcat|forklifts?|weld\w*|enviro|outdoor power)\b/i;

/** Without a car make in the name, these words mean a commercial-truck, fleet, parts or powersports business, not a car dealer. */
export const NON_CAR_UNLESS_MAKE = /\b(trucks?|trk|truck ?master|fleet\w*|isuzu|izuzu|motor ?sports?|parts|distributors?)\b/i;

/** Manufacturers, distributors and parts suppliers that hold a dealer license (e.g. for company cars): not dealerships. */
export const MAKER_LICENSEE = /\b(general motors|fca us|stellantis|delphi|mahle|behr|subaru distributors|ford motor (co|company)|american honda|toyota motor (north america|sales)|nissan north america|hyundai motor america|kia (motors )?america|mercedes-benz usa|bmw of north america|volkswagen group of america)\b/i;

/** True if a business name is not a car dealership (non-car vehicles or equipment, trucks/fleet/parts without a make, maker licensees). */
export function notCarDealer(name) {
  const n = String(name ?? "");
  return NON_CAR.test(n) || MAKER_LICENSEE.test(n) || (NON_CAR_UNLESS_MAKE.test(n) && !makesFromName(n).length);
}

// ---- the "no make, no business word, street address" review rule: could be a person's name at a home address ----
const BUSINESS_WORD = /\b(inc|incorporated|llc|l\.?l\.?c|corp|corporation|co|company|ltd|lp|llp|motors?|mtrs?|motorcars?|motor ?cars?|auto\w*|cars?|sales|svce?|service|dealers?|dealership|group|imports?|imprts|enterprises?|leasing|garage|mall|center|ctr|bros|brothers|sons?|superstore)\b/i;
/**
 * True if a row must go to human review instead of being published: its name names no make and has no business word,
 * and it has a street address. Such a row may be a person's name at a home address, which is never published.
 */
export function needsReview(name, address) {
  return !makesFromName(name).length && !BUSINESS_WORD.test(String(name ?? "")) && !!String(address ?? "").trim();
}
/** True if a state-list name names no make and no car word ("KILLAM INC"): not clearly a car dealer, so it goes to review. */
const CAR_WORD = /\b(motors?|mtrs?|motorcars?|motor ?cars?|motor co|auto\w*|cars?|garage|dealership)\b/i;
export function notClearlyCar(name) { return !makesFromName(name).length && !CAR_WORD.test(String(name ?? "")); }

/** A closed, former or stale listing ("Halbinsel - Closed"). */
export const CLOSED = /\b(closed|former|formerly|defunct|out of business)\b/i;

// ---- vehicle makers' own websites: never a dealer website in this directory (LEGAL_DIRECTORY.md I3) ----
export const MAKER_DOMAINS = ["tesla.com", "rivian.com", "lucidmotors.com", "polestar.com", "vinfastauto.us", "vinfastauto.com", "scoutmotors.com",
  "ford.com", "lincoln.com", "gm.com", "chevrolet.com", "gmc.com", "buick.com", "cadillac.com", "toyota.com", "lexus.com", "honda.com", "acura.com",
  "nissanusa.com", "nissan.com", "infinitiusa.com", "hyundaiusa.com", "kia.com", "genesis.com", "subaru.com", "mazdausa.com", "bmwusa.com", "bmw.com",
  "miniusa.com", "audiusa.com", "audi.com", "vw.com", "volkswagen.com", "porsche.com", "mbusa.com", "mercedes-benz.com", "volvocars.com", "jaguarusa.com",
  "landroverusa.com", "mitsubishicars.com", "stellantis.com", "jeep.com", "dodge.com", "ramtrucks.com", "chrysler.com", "alfaromeousa.com", "fiatusa.com",
  "maserati.com", "maseratiusa.com", "ferrari.com", "lamborghini.com", "bentleymotors.com", "rolls-roycemotorcars.com", "astonmartin.com", "mclaren.com",
  "cars.mclaren.com", "lotuscars.com", "karmaautomotive.com", "ineosgrenadier.com", "ineos.com"];
/** True if a URL is on a vehicle maker's own domain (or a subdomain of one). */
export function isMakerSite(url) {
  const h = hostOf(url);
  return !!h && MAKER_DOMAINS.some((d) => h === d || h.endsWith("." + d));
}

// Make words distinctive enough to spot inside a website host name ("smithtoyota.com"). Short or common ones (ford, kia, ram, mini,
// audi, bmw) are left out because they occur inside other words ("bradford", "audio").
const HOST_MAKE = { chevrolet: "Chevrolet", chevy: "Chevrolet", toyota: "Toyota", honda: "Honda", nissan: "Nissan", cdjr: "Chrysler",
  chrysler: "Chrysler", jeep: "Jeep", dodge: "Dodge", hyundai: "Hyundai", subaru: "Subaru", mazda: "Mazda", lexus: "Lexus", acura: "Acura",
  infiniti: "Infiniti", buick: "Buick", cadillac: "Cadillac", volkswagen: "Volkswagen", mercedes: "Mercedes-Benz", porsche: "Porsche",
  volvo: "Volvo", mitsubishi: "Mitsubishi" };
const SAME_GROUP = [["Chrysler", "Dodge", "Jeep", "Ram", "Fiat"], ["Chevrolet", "Buick", "GMC", "Cadillac"], ["Ford", "Lincoln"], ["Toyota", "Lexus"],
  ["Honda", "Acura"], ["Nissan", "Infiniti"], ["Hyundai", "Genesis"]];
/**
 * True if the website's host names a make that clearly does not match the row ("... Chevrolet Buick" -> a Chrysler dealer's
 * domain). Only rows with known makes are checked; a host naming none of the row's makes or their sister makes fails.
 */
export function websiteMismatch(url, makes) {
  const h = hostOf(url);
  if (!h || !makes?.length) return false;
  const inHost = [...new Set(Object.entries(HOST_MAKE).filter(([k]) => h.includes(k)).map(([, v]) => v))];
  if (!inHost.length) return false;
  const ok = new Set(makes.flatMap((m) => SAME_GROUP.find((g) => g.includes(m)) ?? [m]));
  return !inHost.some((m) => ok.has(m));
}

// ---- "looks like a person's name" (sole proprietors listed under their own name) ----
const BUSINESS_WORDS = new Set(("inc llc l.l.c corp corporation co company ltd lp llp pc motors motor auto autos automotive automobile automobiles car cars " +
  "sales service services dealership dealer dealers group of the and & center centre mall plaza imports import enterprises enterprise " +
  "holdings partners associates leasing lease fleet truck trucks garage subaru city county valley hills lake park river north south east west " +
  "route rt highway hwy world nation country family brothers bros sons son international intl usa america american new used preowned " +
  "pre-owned motorcars motorcar motor-cars autohaus autoplex autoworld autosport autosports motorsport motorsports exchange superstore super store direct express premier elite luxury classic classics collision body shop repair").split(" "));
const FIRST_NAMES = new Set(("james john robert michael william david richard joseph thomas charles christopher daniel matthew anthony mark donald steven paul " +
  "andrew joshua kenneth kevin brian george timothy ronald edward jason jeffrey ryan jacob gary nicholas eric jonathan stephen larry justin scott " +
  "brandon benjamin samuel gregory alexander frank patrick raymond jack dennis jerry tyler aaron jose adam nathan henry douglas zachary peter kyle " +
  "ethan walter noah jeremy christian keith roger terry gerald harold sean austin carl arthur lawrence dylan jesse jordan bryan billy joe bruce " +
  "gabriel logan albert willie alan juan wayne elijah randy roy vincent ralph eugene russell bobby mason philip louis mary patricia jennifer linda " +
  "elizabeth barbara susan jessica sarah karen lisa nancy betty margaret sandra ashley kimberly emily donna michelle carol amanda dorothy melissa " +
  "deborah stephanie rebecca sharon laura cynthia kathleen amy angela shirley anna brenda pamela emma nicole helen samantha katherine christine " +
  "debra rachel carolyn janet catherine maria heather diane ruth julie olivia joyce virginia victoria kelly lauren christina joan evelyn judith " +
  "megan andrea cheryl hannah jacqueline martha gloria teresa ann sara madison frances kathryn janice jean abigail alice judy sophia grace denise " +
  "amber doris marilyn danielle beverly isabella theresa diana natalie brittany charlotte marie kayla alexis lori jim bob tom mike bill dave rick " +
  "steve tony ken jeff greg chris matt dan ron don ed pat sam ray al nick joey jimmy tommy danny ricky bobby johnny mohammed muhammad ahmed ali " +
  "luis carlos jorge miguel pedro manuel francisco antonio jesus ricardo roberto fernando javier mario raul hector victor").split(" "));

/** True if a business name reads like an individual's name ("JOHN A SMITH", "SMITH, JOHN"). Such rows are dropped. */
export function looksLikePerson(name) {
  const raw = String(name ?? "").trim();
  if (!raw) return false;
  if (/^[a-z'-]+,\s*[a-z'-]+(\s+[a-z]\.?)?$/i.test(raw)) return true;                      // "SMITH, JOHN"
  const toks = raw.toLowerCase().replace(/[^a-z&'.\s-]/g, " ").split(/\s+/).filter(Boolean);
  if (toks.length < 2 || toks.length > 4) return false;
  if (toks.some((t) => BUSINESS_WORDS.has(t.replace(/\.$/, "")))) return false;
  if (makesFromName(raw).length) return false;
  const words = toks.filter((t) => t.replace(/\./g, "").length > 1);                        // drop middle initials
  return words.length >= 2 && words.length <= 3 && (FIRST_NAMES.has(words[0]) || FIRST_NAMES.has(words[1] ?? ""));
}

/** Registrable-ish host of a website ("www.x.com/a" -> "x.com"). */
export function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ""); } catch { return null; }
}
