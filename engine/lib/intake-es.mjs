// A small Spanish lexicon for the rules-only intake (browser demo, or no model). Pure ES module.
// It rewrites common car-shopping Spanish into the English the rules parser reads. It is partial on purpose: with a
// model (the engine on your computer), any language is understood and the reply comes back in the user's language.
export const SPANISH_NOTE = "I understand Spanish partly in this mode; for full Spanish, run Car-tographer on your computer.";

const ES_WORDS = /\b(financiar con|quiero|quisiera|busco|comprar|compra|arrendar|arrendamiento|nuev[oa]s?|usad[oa]s?|seminuev[oa]s?|tercera fila|millas|mensualidad|enganche|financiamiento|financiar|cerca de|tengo|tenemos|en casa|para cambiar|a cuenta|camioneta|coche|carro|menos de|al mes|por mes|pago mensual)\b/i;
/** True when the text looks Spanish enough to translate. */
export const looksSpanish = (text) => (String(text ?? "").match(new RegExp(ES_WORDS.source, "gi")) ?? []).length >= 1;

const MAP = [
  [/\bsin enganche|cero enganche|nada de enganche\b/gi, "zero down"],
  [/\b(?:pago inicial|enganche|de entrada)\b/gi, "down"],
  [/\b(?:pago mensual|mensualidad(?:es)?|al mes|por mes|mensuales?)\b/gi, "a month"],
  [/\b(\d+(?:[.,]\d+)?)\s*mil\b/gi, (_, n) => `$${n}k`],
  [/\bmenos de\b/gi, "under"],
  [/\bm[aá]ximo\b/gi, "max"],
  [/\bmillas(?: al año| por año| anuales)?\b/gi, "miles a year"],
  [/\btercera fila\b|\btres filas\b/gi, "third row"],
  [/\btracci[oó]n (?:integral|en las cuatro ruedas)\b/gi, "awd"],
  [/\b(?:financiar|financiamiento|financiaci[oó]n|cr[eé]dito)\s+(?:con|de|en|por|a trav[eé]s de)\s+(?:el|la|los)\s+(?:dealer|dealers|agencia|concesionari[oa]|distribuidor|vendedor)\b/gi, "dealer financing"],
  [/\b(?:con )?financiamiento\b|\bfinanciar\b/gi, "finance"],
  [/\b(?:arrendar|arrendamiento|rentar a largo plazo)\b/gi, "lease"],
  [/\bseminuev[oa]s?\b|\busad[oa]s?\b/gi, "used"],
  [/\bnuev[oa]s?\b/gi, "new"],
  [/\b(?:quiero|quisiera) comprar\b|\bcomprar\b|\bcompra\b/gi, "buy"],
  [/\b(?:quiero|quisiera|busco)\b/gi, "I want"],
  [/\bpara cambiar\b|\ba cuenta\b|\bpara intercambiar\b|\bcambiar(?:lo|la)?\b/gi, "to trade in"],
  [/\ben casa\b|\ben la familia\b/gi, "at home"],
  [/\btenemos\b/gi, "we have"],
  [/\btengo\b/gi, "I have"],
  [/\bcerca de\b/gi, "near"],
  [/\b(?:camioneta familiar|minivan(?:es)?)\b/gi, "minivan"],
  [/\b(?:camioneta|suv)\b/gi, "suv"],
  [/\b(?:coche|carro)\b/gi, "car"],
  [/\b(?:una?|el|la|los|las)\b/gi, "a"],
  [/\b(?:con|y)\b/gi, "and"],
];
/** Spanish -> the English the rules read (only when the text looks Spanish). */
export function fromSpanish(text) {
  if (!looksSpanish(text)) return { text, spanish: false };
  let t = String(text);
  for (const [re, to] of MAP) t = t.replace(re, to);
  return { text: t, spanish: true };
}
