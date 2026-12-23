// Pure UI logic (no DOM, no app state): the parts of re-pricing, the area filter, the demo choice and the limits
// filter that decide numbers. Imported by the UI modules and by the unit tests in web/test/.
import { trueCost } from '../../engine/rank/rank.mjs';
import { areaContains, locate } from '../../engine/lib/area.mjs';

/**
 * Re-price one offer with the shopper's assumptions, as a difference added to the recorded numbers:
 * recorded + (price with mine − price with the recording's). Mutates o.true_cost and o.catches; throws if the
 * cost model can't price the offer (the caller keeps the recorded numbers then).
 */
export function repriceOffer(o, base, mine, cost = trueCost) {
  const a = cost(o, base),
    b = cost(o, mine),
    tc = o.true_cost;
  tc.monthly_all_in = Math.round((tc.monthly_all_in + b.monthly_all_in - a.monthly_all_in) * 100) / 100;
  tc.total = Math.round(tc.total + b.total - a.total);
  for (const k of Object.keys(tc.breakdown || {}))
    tc.breakdown[k] = Math.round((tc.breakdown[k] || 0) + (b.breakdown?.[k] || 0) - (a.breakdown?.[k] || 0));
  if (b.alternative)
    tc.alternative = {
      ...b.alternative,
      monthly_all_in:
        b.alternative.monthly_all_in != null
          ? Math.round((b.alternative.monthly_all_in + tc.monthly_all_in - b.monthly_all_in) * 100) / 100
          : null,
    };
  const extra = b.catches.filter((c) => !a.catches.includes(c) && !o.catches.includes(c));
  if (extra.length) o.catches = [...o.catches, ...extra];
  return o;
}

/** Ids of the dealers inside a validated area (dealers with a position only). */
export function dealersInArea(dealers, area, geo) {
  return new Set(dealers.filter((d) => d.lat != null && areaContains(area, locate(geo, { lat: d.lat, lng: d.lng }), geo)).map((d) => d.id));
}

/**
 * Score the example searches against a request: models first (10 each), then the same state (5), the Bay Area
 * split inside California (2), the exact ZIP (3) and the deal type (1). `place` = { state, zip, bay }.
 * Returns [{ x, veh, place, sc, match }] best first; match = shares a model AND the state.
 */
export function scoreDemos(s, searches, place, zipState) {
  const u = place,
    vs = s.vehicles || [];
  return searches
    .map((x) => {
      const dv = x.vehicles.map((v) => v.toLowerCase());
      const veh = vs.filter((v) =>
        dv.some((d) =>
          v.model
            ? d.split(' ').slice(1).join(' ') === String(v.model).toLowerCase() || d.endsWith(' ' + String(v.model).toLowerCase())
            : d.startsWith(String(v.make || '').toLowerCase() + ' '),
        ),
      ).length;
      const dState = zipState(x.area?.zip),
        dBay = x.id.includes('-sf');
      const samePlace = !!u.state && dState === u.state;
      const sc =
        veh * 10 +
        (samePlace ? 5 : 0) +
        (samePlace && u.state === 'CA' ? (u.bay === dBay ? 2 : 0) : 0) +
        (x.area?.zip && x.area.zip === u.zip ? 3 : 0) +
        (x.mode === s.deal ? 1 : 0);
      return { x, veh, place: samePlace, sc, match: veh > 0 && samePlace };
    })
    .sort((a, b) => b.sc - a.sc);
}

/**
 * The shopper's own limits (budget, money due, out the door, odometer, model year). `otd(o)` is the out-the-door
 * price for purchases. Leases are never filtered by the out-the-door limit.
 */
export function withinLimits(o, F, monthly, otd) {
  if (F.maxDue != null && (o.price.due_at_signing ?? 0) > F.maxDue) return false;
  if (F.maxMonthly != null && monthly > F.maxMonthly) return false;
  const price = otd ?? o.price.sale_price;
  if (F.maxPrice != null && o.mode !== 'lease' && price != null && price > F.maxPrice) return false;
  if (F.maxMiles != null && (o.vehicle.mileage ?? 0) > F.maxMiles) return false;
  if (F.minYear != null && o.vehicle.year != null && o.vehicle.year < F.minYear) return false;
  return true;
}

/**
 * Where a quote the shopper added would land in the ranking ("≈#N"). The ranking puts offers anyone can get first,
 * cheapest first, then offers with conditions (such as loyalty-only), cheapest first. A typed quote has no conditions,
 * so it goes just before the first offer of the first group that costs more, and never after a conditional offer
 * merely because that one is cheaper. The groups' boundary is where the monthly cost drops in rank order.
 */
export function rankIfAdded(offers, monthly, cost = (o) => o.true_cost.monthly_all_in) {
  const ranked = offers.filter((o) => o.rank != null).sort((a, b) => a.rank - b.rank);
  let prev = -Infinity;
  for (const o of ranked) {
    const c = cost(o);
    if (c > monthly || c < prev) return o.rank;
    prev = c;
  }
  return (ranked.at(-1)?.rank ?? 0) + 1;
}
