// Chat about results: the question plus a compact results summary go to the configured provider's complete()
// (for Claude Code: `claude -p` with no tools at all; it can only read what we send and answer).
import fs from "node:fs";
import path from "node:path";
import { ENGINE } from "../lib/store.mjs";
import { getProvider } from "../providers/index.mjs";

const MAX_OFFERS = 60;
// A missing amount prints as "?" (never "$null"); amounts get a thousands separator.
const money = (x) => (typeof x === "number" && Number.isFinite(x) ? "$" + x.toLocaleString("en-US", { maximumFractionDigits: 2 }) : "?");
const num = (x) => (x === null || x === undefined || x === "" ? "?" : x);

export function compactResults(results) {
  const dealers = new Map(results.dealers.map((d) => [d.id, d]));
  const lines = results.offers.slice(0, MAX_OFFERS).map((o) => {
    const v = o.vehicle, p = o.price, d = dealers.get(o.dealer_id);
    const price = o.mode === "lease"
      ? `${money(p.monthly)}/mo, ${money(p.due_at_signing)} due, ${num(p.term_months)} mo, ${num(p.miles_per_year)} mi/yr`
      : `${money(p.sale_price)}${p.apr != null ? `, ${p.apr}% APR ${num(p.term_months)} mo, ${money(p.due_at_signing)} down` : " cash"}${v.mileage ? `, ${v.mileage} mi` : ""}`;
    const b = o.true_cost.breakdown ?? {};
    const bd = Object.entries(b).filter(([, x]) => typeof x === "number" && x).map(([k, x]) => `${k.replace(/_/g, " ")} ${money(x)}`).join(", ");
    return `#${o.rank} | ${d?.name ?? o.dealer_id} (${d?.city ?? ""}) | ${o.mode} | ${v.year} ${v.make} ${v.model} ${v.trim ?? ""}${v.hybrid ? " hybrid" : ""} | ${price} | true ${money(o.true_cost.monthly_all_in)}/mo, total ${money(o.true_cost.total)}${o.true_cost.out_the_door ? `, out the door ${money(o.true_cost.out_the_door)}` : ""} | includes: ${bd || "?"} | ${o.catches.join("; ") || "no catches found"}`;
  });
  const r = results.search.run;
  return `${results.offers.length} offers from ${r.dealers_read} dealers read (${r.dealers_blocked} blocked). ` +
    (results.offers.length > MAX_OFFERS ? `Showing the best ${MAX_OFFERS} by true monthly cost.\n` : "\n") + lines.join("\n");
}

const clip = (x, n) => String(x ?? "").replace(/[\r\n\t]+/g, " ").slice(0, n);
const fin = (x) => typeof x === "number" && Number.isFinite(x);
/**
 * Quotes the shopper added in the UI (sent as user_offers): checked and reduced to the facts chat needs. Bad entries
 * are dropped; at most 20. Returns { offers, dropped }.
 */
export function cleanUserOffers(list) {
  if (!Array.isArray(list)) return { offers: [], dropped: 0 };
  const out = [];
  for (const o of list.slice(0, 20)) {
    if (!o || typeof o !== "object" || !["lease", "new", "used"].includes(o.mode)) continue;
    const v = o.vehicle ?? {}, p = o.price ?? {}, t = o.true_cost ?? {};
    if (typeof v.make !== "string" || typeof v.model !== "string" || !fin(t.monthly_all_in)) continue;
    out.push({ mode: o.mode, dealer_name: clip(o.dealer_name ?? "a dealer", 80), rank_if_added: Number.isInteger(o.rank_if_added) ? o.rank_if_added : null,
      vehicle: { make: clip(v.make, 30), model: clip(v.model, 40), trim: v.trim ? clip(v.trim, 40) : null, year: Number.isInteger(v.year) ? v.year : null },
      price: { monthly: fin(p.monthly) ? p.monthly : null, due_at_signing: fin(p.due_at_signing) ? p.due_at_signing : null, term_months: fin(p.term_months) ? p.term_months : null,
        miles_per_year: fin(p.miles_per_year) ? p.miles_per_year : null, sale_price: fin(p.sale_price) ? p.sale_price : null, apr: fin(p.apr) ? p.apr : null },
      true_cost: { monthly_all_in: t.monthly_all_in, total: fin(t.total) ? t.total : null }, catches: Array.isArray(o.catches) ? o.catches.slice(0, 6).map((c) => clip(c, 160)) : [] });
  }
  return { offers: out, dropped: Math.min(list.length, 20) - out.length };
}
function userOfferLines(userOffers) {
  if (!userOffers?.length) return "";
  return "\n\nQUOTES THE SHOPPER ADDED (typed or pasted by the shopper, not read from a dealer site by the engine; ranked with the same cost model):\n" +
    userOffers.map((o) => {
      const v = o.vehicle, p = o.price;
      const price = o.mode === "lease" ? `${money(p.monthly)}/mo, ${money(p.due_at_signing)} due, ${num(p.term_months)} mo, ${num(p.miles_per_year)} mi/yr`
        : `${money(p.sale_price)}${p.apr != null ? `, ${p.apr}% APR ${num(p.term_months)} mo` : ""}`;
      return `user quote | ${o.dealer_name} | ${v.year ?? ""} ${v.make} ${v.model} ${v.trim ?? ""} | ${price} | true ${money(o.true_cost.monthly_all_in)}/mo${o.rank_if_added ? ` | would rank #${o.rank_if_added}` : ""} | ${o.catches.join("; ") || "no catches found"}`;
    }).join("\n");
}

export function buildSystem(results, userOffers = []) {
  const tpl = fs.readFileSync(path.join(ENGINE, "prompts", "chat.md"), "utf8");
  const s = results.search;
  // Function replacers: the inserted text contains "$" amounts, which a string replacement would read as patterns.
  const search = `${s.title} (${s.mode}, ${s.area?.label ?? s.area?.text ?? (s.area?.zip ? `ZIP ${s.area.zip}, ${s.area?.radius_miles} mi` : "area not given")})`;
  return tpl.replace("{{SEARCH}}", () => search)
    .replace("{{ASSUMPTIONS}}", () => JSON.stringify(s.assumptions))
    .replace("{{RESULTS}}", () => compactResults(results) + userOfferLines(userOffers));
}

export function buildMessages(question, history = []) {
  return [...history.slice(-6).map((h) => ({ role: h.role === "user" ? "user" : "assistant", content: String(h.content).slice(0, 1500) })),
    { role: "user", content: String(question).slice(0, 2000) }];
}

// Phrasing that recommends a purchase. The chat describes facts and trade-offs; it never picks for the user.
export const RECOMMENDS = /\b(I'?d (?:go|pick|choose|take|price|get|buy|lease|recommend|suggest|lean)|I would (?:go|pick|choose|take|get|buy|lease|recommend|suggest)|you should (?:go|pick|choose|take|get|buy|lease|consider)|I (?:recommend|suggest|advise)|my (?:pick|recommendation|advice)|go with the|your best bet|I'?d say go)\b/i;
const NEUTRAL = "(Car-tographer describes the offers and their costs; it doesn't recommend what to buy or lease. The ranking above is by true monthly cost.)";
/** Remove recommending sentences; keep the facts. */
export function neutralize(text) {
  const kept = String(text).split(/(?<=[.!?])\s+/).filter((x) => !RECOMMENDS.test(x)).join(" ").trim();
  return (kept ? kept + " " : "") + NEUTRAL;
}

export async function ask(results, question, history, { provider, model, userOffers = [] } = {}) {
  const p = getProvider(provider);
  const system = buildSystem(results, userOffers);
  let { text } = await p.complete({ system, messages: buildMessages(question, history) }, { model });
  if (RECOMMENDS.test(text)) {      // one retry with the rule repeated; then strip what still recommends
    ({ text } = await p.complete({ system: system + "\n\nYour last answer recommended a purchase. Rewrite it: facts and trade-offs only, no recommendation.", messages: buildMessages(question, history) }, { model }));
    if (RECOMMENDS.test(text)) text = neutralize(text);
  }
  return { answer: text, provider: p.name };
}

/** Dry-run answer without spending usage: shows the prompt size and a templated answer from the data. */
export function dryAnswer(results, question, userOffers = []) {
  const top = results.offers.slice(0, 3).map((o) => {
    const d = results.dealers.find((x) => x.id === o.dealer_id);
    return `#${o.rank} ${d?.name}: ${o.vehicle.year} ${o.vehicle.model} ${o.vehicle.trim ?? ""}, true ${money(o.true_cost.monthly_all_in)}/mo`;
  });
  const chars = buildSystem(results, userOffers).length + String(question).length;
  return { answer: `(Dry run: no model was called. A real run would send your question with a ${chars.toLocaleString()}-character results summary, about ${Math.round(chars / 4).toLocaleString()} tokens.) Top three by true monthly cost: ${top.join("; ")}.`, dry_run: true };
}
