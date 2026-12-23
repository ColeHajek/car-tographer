#!/usr/bin/env python3
"""Generate the fictional Car-tographer demo data. Standard library only, fixed seed.

REGENERATE WITH (from the repo root):
    py demo-data/generate.py && node engine/tools/build-real-demo.mjs && node engine/tools/reprice-demo.mjs
    (python3 instead of py off Windows). build-real-demo.mjs is OPTIONAL: it only runs when the env var
    CAR_TOGRAPHER_PRIVATE_CSV points at the owner's private collected CSV; otherwise it does nothing and the committed
    real-data search (offers-lease-civic-accord-ca.json, dealers-ca.json) is kept as is.

This script invents dealers and offers (advertised numbers, flags, fine print). The ENGINE is the single source of
truth for the money math: engine/tools/reprice-demo.mjs then recomputes every true_cost, the cost figures in the
catches, the derived loan payments, rank and rank_in_trim with engine/rank/rank.mjs, rebuilds chat-examples.json
from the final numbers (`generate.py --chat`) and verifies that engine and demo agree to the cent.
The cost functions below are only used to pick believable advertised payments before repricing.

Every dealer, offer, VIN, phone number and disclaimer here is invented.
true_cost.total is the present value of all costs at the discount rate;
monthly_all_in = the level monthly payment with the same present value (annuity-due), as in engine/rank.
The breakdown amounts are nominal dollars.
"""
import json
import math
import random
import re
from datetime import date, timedelta
from pathlib import Path

SEED = 20261222
OUT = Path(__file__).resolve().parent
TODAY = date(2026, 12, 22)
DISCOUNT = 0.05
REG_FIRST, REG_RENEW = 450, 300
# Texas registration is a flat base fee plus small local fees and the title fee, not value-based (estimate; see engine/lib/intake-rules.mjs)
REG_BY_SEARCH = {"new-rav4-camry-austin": (115, 82)}
PENALTY_PER_MILE = 0.20
BASE_MILES = 10000

rng = random.Random(SEED)

# ---------------------------------------------------------------- dealers
SUFFIXES = ["Auto Plaza", "Motors", "Auto Center", "Motorworks", "Auto Group", "Car Company", "Auto Mall"]

# (city, lat, lng)
CITIES = {
    "sf": [("San Francisco", 37.766, -122.413), ("Daly City", 37.688, -122.469), ("South San Francisco", 37.655, -122.417),
           ("San Mateo", 37.563, -122.322), ("Redwood City", 37.486, -122.229), ("Palo Alto", 37.424, -122.139),
           ("Sunnyvale", 37.370, -122.036), ("San Jose", 37.318, -121.950), ("Milpitas", 37.431, -121.899),
           ("Fremont", 37.540, -121.982), ("Hayward", 37.655, -122.081), ("San Leandro", 37.718, -122.158),
           ("Oakland", 37.805, -122.254), ("Berkeley", 37.868, -122.291), ("Richmond", 37.943, -122.350),
           ("Concord", 37.977, -122.040), ("Walnut Creek", 37.905, -122.063), ("Dublin", 37.705, -121.920),
           ("San Rafael", 37.971, -122.522), ("Vallejo", 38.107, -122.248)],
    "austin": [("Austin", 30.290, -97.740), ("Round Rock", 30.508, -97.679), ("Cedar Park", 30.505, -97.820),
               ("Pflugerville", 30.441, -97.620), ("Georgetown", 30.633, -97.678), ("Kyle", 29.990, -97.877),
               ("San Marcos", 29.884, -97.940), ("Bee Cave", 30.309, -97.945), ("Buda", 30.083, -97.841)],
    "seattle": [("Seattle", 47.610, -122.335), ("Shoreline", 47.756, -122.342), ("Lynnwood", 47.822, -122.311),
                ("Everett", 47.960, -122.206), ("Bellevue", 47.614, -122.190), ("Kirkland", 47.680, -122.200),
                ("Redmond", 47.674, -122.120), ("Renton", 47.481, -122.205), ("Kent", 47.381, -122.234),
                ("Tacoma", 47.250, -122.445)],
}

NAMES = {
    "sf": """Fogwren Tidelantern Copperfern Quailspire Larkmere Saltcairn Duskfennel Pelicrest Mosshollow Amberkite
             Glasswillow Otterbend Sunthistle Harborquill Redwren Cinderbay Wavecrown Poppyforge Heronvale Bramblepeak
             Cobaltgrove Driftacorn Emberlark Kelpstone Silverteasel Yarrowgate Nightheron Oakfinch Cypresswell
             Thistledock Plumharbor Sagebeacon Willowtern Brinecrest Mistcopse Goldenreed Ravenquay Starlingford
             Foxquill Marshpennant Teaselcove Gullharrow""".split(),
    "austin": """Cedarquill Pecanspire Mesquitelark Calichecrown Agavemont Limewren Sotolridge Grackleford Yauponvale
                 Mockingmesa Flintagave Burrowoak Sunquarry Dustplover Yuccaforge Stonetanager Pricklefinch
                 Lanternmesa""".split(),
    "seattle": """Firmantle Drizzlecrown Cedarorca Rainwillow Sprucequay Mossbeacon Ferrylark Salalridge Madronaquill
                  Orcaspire Alderwren Glacierteasel Kelpfinch Mistcedar Tidemadrona""".split(),
}


def slug(s):
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")


def split_counts(total, n, lo, hi):
    counts = [lo] * n
    while sum(counts) < total:
        i = rng.randrange(n)
        if counts[i] < hi:
            counts[i] += 1
    return counts


def make_dealers(area, total_offers, blocked, image_dealers):
    names = NAMES[area]
    n = len(names)
    blocked_idx = set(rng.sample(range(n), blocked))
    readable = [i for i in range(n) if i not in blocked_idx]
    image_idx = set(rng.sample(readable, image_dealers))
    counts = dict(zip(readable, split_counts(total_offers, len(readable), 2, 14)))
    out = []
    for i, word in enumerate(names):
        city, lat, lng = CITIES[area][i % len(CITIES[area])]
        name = f"{word} {rng.choice(SUFFIXES)}"
        access = "blocked" if i in blocked_idx else "images" if i in image_idx else "text"
        out.append({
            "id": f"d-{area}-{i + 1:02d}",
            "name": name,
            "city": city,
            "lat": round(lat + rng.uniform(-0.014, 0.014), 4),
            "lng": round(lng + rng.uniform(-0.010, 0.010), 4),
            "website": f"https://example.com/{slug(name)}",
            "phone": f"({ {'sf': 415, 'austin': 512, 'seattle': 206}[area] }) 555-01{i:02d}",
            "platform": "image-banner specials" if access == "images" else
                        rng.choice(["specials page", "inventory feed", "script-rendered specials"]),
            "access": access,
            "offers_found": counts.get(i, 0),
            "status": {"blocked": "Blocked automated visits; not read",
                       "images": "Read from banner images",
                       "text": "Read"}[access],
        })
    return out


# ---------------------------------------------------------------- math
def present_value(flows):
    """flows: list of (month, amount)."""
    return sum(a / (1 + DISCOUNT / 12) ** m for m, a in flows)


def level_monthly(pv, n):
    """Level monthly payment (annuity-due) with present value pv: same as engine/rank pvLevelMonthly."""
    r = DISCOUNT / 12
    return pv / sum(1 / (1 + r) ** k for k in range(n))


def registration_flows(term):
    years = math.ceil(term / 12)
    return [(12 * y, REG_FIRST if y == 0 else REG_RENEW) for y in range(years)]


def lease_cost(monthly, das, term, miles, fees, tax_rate):
    reg = registration_flows(term)
    penalty = max(0, BASE_MILES - miles) * term / 12 * PENALTY_PER_MILE
    flows = [(0, das * (1 + tax_rate) + fees)]
    flows += [(m, monthly * (1 + tax_rate)) for m in range(1, term + 1)]
    flows += reg + [(term, penalty)]
    total = present_value(flows)
    return {"monthly_all_in": round(level_monthly(total, term), 2), "total": round(total),
            "breakdown": {"payments": monthly * term, "due_at_signing": das,
                          "tax": round((monthly * term + das) * tax_rate), "fees": fees,
                          "registration": sum(a for _, a in reg), "mileage_penalty": round(penalty)}}


def loan_payment(principal, apr, term):
    r = apr / 100 / 12
    return principal / term if r == 0 else principal * r / (1 - (1 + r) ** -term)


def purchase_cost(sale, apr, term, down, fees, tax_rate):
    """Financed over `term` if apr is given, otherwise cash spread over 60 months."""
    reg = registration_flows(term)
    if apr is None:
        monthly, upfront, payments = None, sale, 0
        flows = []
    else:
        monthly = round(loan_payment(sale - down, apr, term), 2)
        upfront, payments = down, round(monthly * term)
        flows = [(m, monthly) for m in range(1, term + 1)]
    tax = round(sale * tax_rate)
    total = present_value([(0, upfront + tax + fees)] + flows + reg)
    cost = {"monthly_all_in": round(level_monthly(total, term), 2), "total": round(total),
            "breakdown": {"payments": payments, "due_at_signing": upfront, "tax": tax, "fees": fees,
                          "registration": sum(a for _, a in reg), "mileage_penalty": 0}}
    return cost, monthly


# ---------------------------------------------------------------- helpers
def money(x):
    return f"${x:,.0f}"


def vin():
    return "DEMO" + "".join(rng.choice("ABCDEFGHJKLMNPRSTUVWXYZ0123456789") for _ in range(13))


def future_date():
    return (date(2027, 1, 4) if rng.random() < 0.7 else date(2027, 1, 31)).isoformat()


def past_date():
    return (TODAY - timedelta(days=rng.randint(4, 40))).isoformat()


def checked_at():
    return f"2026-12-22T{rng.choice([10, 11])}:{rng.randrange(0, 60):02d}:00-08:00"


def weighted(pairs):
    return rng.choices([p[0] for p in pairs], weights=[p[1] for p in pairs])[0]


def pick(n, k):
    return set(rng.sample(range(n), k))


# (model, trim, body, year, hybrid, msrp, target all-in low, high, weight)
LEASE_TRIMS = [
    ("Civic", "LX", "sedan", 2026, False, 25890, 305, 385, 22),
    ("Civic", "Sport", "sedan", 2026, False, 27890, 325, 410, 18),
    ("Civic", "Sport", "hatchback", 2026, False, 29290, 345, 430, 8),
    ("Civic", "Sport Hybrid", "sedan", 2027, True, 30590, 350, 440, 10),
    ("Civic", "Sport Touring Hybrid", "hatchback", 2026, True, 34190, 400, 485, 5),
    ("Accord", "LX", "sedan", 2026, False, 29590, 360, 450, 14),
    ("Accord", "SE", "sedan", 2026, False, 31660, 380, 465, 12),
    ("Accord", "Sport Hybrid", "sedan", 2026, True, 34850, 400, 500, 13),
    ("Accord", "EX-L Hybrid", "sedan", 2027, True, 36220, 430, 520, 6),
    ("Accord", "Touring Hybrid", "sedan", 2026, True, 40640, 470, 545, 4),
]

# (model, trim, body, year, msrp, weight)
NEW_TRIMS = [
    ("RAV4", "LE", "suv", 2026, 33350, 22), ("RAV4", "XLE Premium", "suv", 2026, 37550, 16),
    ("RAV4", "SE", "suv", 2026, 36100, 10), ("RAV4", "Limited", "suv", 2027, 44750, 6),
    ("Camry", "LE", "sedan", 2026, 30195, 20), ("Camry", "SE", "sedan", 2026, 32495, 14),
    ("Camry", "XLE", "sedan", 2027, 35700, 7), ("Camry", "XSE", "sedan", 2026, 36795, 5),
]

# (model, trim, body, original msrp, base used price at 2 years old, weight)
USED_TRIMS = [
    ("Model 3", "RWD", "sedan", 40240, 27500, 22), ("Model 3", "Long Range", "sedan", 47240, 31500, 18),
    ("Model 3", "Performance", "sedan", 53990, 36500, 8), ("Model Y", "Long Range", "suv", 50490, 33500, 28),
    ("Model Y", "Performance", "suv", 54490, 37500, 10),
]


def trim_choice(trims):
    return weighted([(t, t[-1]) for t in trims])


def base_offer(mode, dealer, vehicle, price, cost, flags, catches, fine_print, fees):
    return {"id": None, "dealer_id": dealer["id"], "mode": mode, "vehicle": vehicle, "price": price,
            "true_cost": cost, "flags": flags, "catches": catches, "fine_print": fine_print,
            "verified": {"status": "live", "checked_at": checked_at()},
            "rank": None, "rank_in_trim": None,
            "source_url": dealer["website"] + "/specials", "_fees": fees}


def new_flags(**kw):
    f = {"loyalty_required": False, "single_vin": False, "in_transit": False, "addons_required": False,
         "credit_union_lender": False, "expires": future_date(), "stale": False}
    f.update(kw)
    return f


def dealer_slots(dealers):
    slots = [d for d in dealers for _ in range(d["offers_found"])]
    rng.shuffle(slots)
    return slots


# ---------------------------------------------------------------- leases
def build_lease(dealer, tax_rate, *, teaser=False, miles=None, addons=False, cu=False):
    model, trim, body, year, hybrid, msrp, lo, hi, _ = LEASE_TRIMS[0] if teaser else trim_choice(LEASE_TRIMS)
    miles = miles or weighted([(10000, 80), (7500, 12), (5000, 8)])
    term = 36 if teaser else weighted([(36, 62), (39, 14), (24, 14), (33, 10)])
    acq_included = rng.random() < 0.2
    addon_cost = rng.choice([995, 1295, 1795]) if addons else 0
    fees = 85 + (0 if acq_included else 650) + addon_cost
    target = rng.uniform(lo, hi)

    if teaser:
        monthly, das = 99, 6999
    else:
        for _ in range(60):
            das = rng.choice([999, 1499, 1999, 2499, 2999, 2999, 3499, 3999, 3999, 4499, 4999])
            # effective cost = payments*(1+tax) + das*(1+tax) + fees + registration, per month
            other = das * (1 + tax_rate) + fees + sum(a for _, a in registration_flows(term))
            other += max(0, BASE_MILES - miles) * term / 12 * PENALTY_PER_MILE
            raw = (target * term * 1.035 - other) / (term * (1 + tax_rate))
            if 139 <= raw <= 449:
                break
        monthly = int(min(449, max(139, raw)) // 10 * 10 + 9)

    cost = lease_cost(monthly, das, term, miles, fees, tax_rate)
    single = teaser or rng.random() < 0.22
    transit = not single and rng.random() < 0.12
    flags = new_flags(single_vin=single, in_transit=transit, addons_required=addons, credit_union_lender=cu)

    catches = []
    if single:
        catches.append("Only one car (one VIN) at this price")
    if teaser:
        catches.append(f"{money(das)} due at signing is what makes the ${monthly} payment look cheap; "
                       f"the true cost is about {money(cost['monthly_all_in'])}/mo")
    elif das >= 4499:
        catches.append(f"Large {money(das)} due at signing lowers the advertised payment")
    if not acq_included:
        catches.append("$650 acquisition fee is not in the advertised numbers")
    if addons:
        catches.append(f"Requires {money(addon_cost)} of dealer add-ons (tint, etch, paint protection)")
    if cu:
        catches.append("Price assumes a credit-union lender; you must qualify and join")
    if miles < BASE_MILES:
        catches.append(f"Only {miles:,} miles a year; driving 10,000 adds about "
                       f"{money(cost['breakdown']['mileage_penalty'])} at lease end")
    if transit:
        catches.append("Car is still in transit; arrival date not guaranteed")
    if term == 24:
        catches.append("Short 24-month term: fees are spread over fewer months")

    fine = [f"Closed-end lease on new 2026/2027 {model} {trim} for {term} months, {miles:,} miles per year, "
            f"{money(das)} due at signing, on approved credit" + (" through a participating credit union." if cu else "."),
            "Plus tax, title, registration and $85 document processing charge"
            + ("." if acq_included else "; $650 acquisition fee not included."),
            rng.choice(["Excess mileage charged at $0.20 per mile.",
                        "Lessee is responsible for maintenance, insurance and excess wear.",
                        "Offer cannot be combined with other discounts and is subject to prior sale."])]
    if single:
        fine.append("One vehicle only at this price.")
    elif addons:
        fine.append("Dealer-installed accessories are additional and required.")

    vehicle = {"make": "Honda", "model": model, "body": body, "trim": trim, "year": year, "hybrid": hybrid,
               "msrp": msrp, "mileage": None, "vin": vin() if single else None, "image_hint": body}
    price = {"monthly": monthly, "due_at_signing": das, "term_months": term, "miles_per_year": miles,
             "sale_price": None, "apr": None}
    return base_offer("lease", dealer, vehicle, price, cost, flags, catches, " ".join(fine), fees)


def lease_loyalty_pair(offer, tax_rate):
    """Make `offer` loyalty-only and return its open-to-anyone twin ($10-$20 more a month)."""
    twin = json.loads(json.dumps(offer))
    bump = rng.choice([10, 15, 20])
    p = twin["price"]
    p["monthly"] = min(450, p["monthly"] + bump)
    bump = p["monthly"] - offer["price"]["monthly"]
    twin["true_cost"] = lease_cost(p["monthly"], p["due_at_signing"], p["term_months"], p["miles_per_year"],
                                   twin["_fees"], tax_rate)
    offer["flags"]["loyalty_required"] = True
    offer["catches"].insert(0, f"Loyalty only: you must already lease or own a Honda. "
                               f"Without it the payment is ${p['monthly']} (${bump} more)")
    offer["fine_print"] += " Requires proof of current Honda ownership or lease in the household."
    twin["catches"].insert(0, f"Open to anyone; ${bump}/mo more than the loyalty-only version")
    return twin


def lease_offers(dealers, tax_rate, total=260, pairs=38):
    slots = dealer_slots(dealers)
    singles = total - 2 * pairs - 1
    addon_i, cu_i = set(), set()
    idx = rng.sample(range(singles), 16)
    addon_i, cu_i = set(idx[:8]), set(idx[8:])
    offers = [build_lease(slots.pop(), tax_rate, teaser=True, miles=10000)]
    for i in range(singles):
        offers.append(build_lease(slots.pop(), tax_rate, addons=i in addon_i, cu=i in cu_i,
                                  miles=5000 if i % 17 == 3 else None))
    # loyalty pairs live at one dealer each, so take two slots from the same dealer where possible
    for _ in range(pairs):
        d = slots.pop()
        offer = build_lease(d, tax_rate)
        offer["price"]["monthly"] = min(offer["price"]["monthly"], 429)
        p = offer["price"]
        offer["true_cost"] = lease_cost(p["monthly"], p["due_at_signing"], p["term_months"], p["miles_per_year"],
                                        offer["_fees"], tax_rate)
        offers += [offer, lease_loyalty_pair(offer, tax_rate)]
        slots.pop()
    return offers


# ---------------------------------------------------------------- new purchases
def build_new(dealer, tax_rate, *, addons=False, cu=False):
    model, trim, body, year, msrp, _ = trim_choice(NEW_TRIMS)
    markup = rng.random() < 0.12
    sale = int(msrp * (rng.uniform(1.01, 1.04) if markup else rng.uniform(0.935, 1.0)) // 10 * 10)
    financed = cu or rng.random() < 0.65
    apr = (rng.choice([4.24, 4.49, 4.74]) if cu else rng.choice([2.99, 3.99, 4.99, 5.49, 5.99, 6.49])) \
        if financed else None
    term = rng.choice([48, 60, 60, 72]) if financed else 60
    down = rng.choice([2000, 3000, 4000, 5000]) if financed else 0
    addon_cost = rng.choice([995, 1495, 2195]) if addons else 0
    fees = 150 + addon_cost
    single = rng.random() < 0.2
    transit = not single and rng.random() < 0.2
    cost, monthly = purchase_cost(sale, apr, term, down, fees, tax_rate)
    flags = new_flags(single_vin=single, in_transit=transit, addons_required=addons, credit_union_lender=cu)
    catches = []
    if single:
        catches.append("Only one car (one VIN) at this price")
    if markup:
        catches.append(f"Priced {money(sale - msrp)} over MSRP")
    if addons:
        catches.append(f"Requires {money(addon_cost)} of dealer add-ons")
    if cu:
        catches.append(f"{apr}% APR is from a credit union; you must qualify and join")
    if transit:
        catches.append("Car is still in transit; you may need a deposit to hold it")
    if financed and term == 72:
        catches.append("72-month loan: lower payment, but more interest")
    if financed and apr < 4:
        catches.append(f"{apr}% APR is for top credit tiers only")
    catches.append("$150 documentary fee, tax and registration are not in the advertised price")
    fine = [f"Sale price on new {year} {model} {trim} excludes tax, title, license and $150 documentary fee.",
            (f"{apr}% APR for {term} months with {money(down)} down on approved credit."
             if financed else "Cash price; financing may change the price."),
            rng.choice(["Subject to prior sale.", "Photos are for illustration only.",
                        "In-stock units only; dealer not responsible for typographical errors."])]
    if addons:
        fine.append("Price does not include required dealer-installed protection package.")
    vehicle = {"make": "Toyota", "model": model, "body": body, "trim": trim, "year": year, "hybrid": True,
               "msrp": msrp, "mileage": None, "vin": vin() if single else None, "image_hint": body}
    price = {"monthly": monthly, "due_at_signing": down if financed else None, "term_months": term,
             "miles_per_year": None, "sale_price": sale, "apr": apr}
    return base_offer("new", dealer, vehicle, price, cost, flags, catches, " ".join(fine), fees)


def new_offers(dealers, tax_rate, total=120, pairs=16):
    slots = dealer_slots(dealers)
    singles = total - 2 * pairs
    idx = rng.sample(range(singles), 10)
    offers = [build_new(slots.pop(), tax_rate, addons=i in idx[:5], cu=i in idx[5:]) for i in range(singles)]
    for _ in range(pairs):
        d = slots.pop()
        slots.pop()
        offer = build_new(d, tax_rate)
        p = offer["price"]
        if p["apr"] is None:
            p.update(apr=4.99, due_at_signing=3000, term_months=60)
            offer["catches"] = [c for c in offer["catches"]]
            offer["fine_print"] = offer["fine_print"].replace(
                "Cash price; financing may change the price.", "4.99% APR for 60 months with $3,000 down on approved credit.")
        bump = rng.choice([12, 15, 18])
        r = p["apr"] / 100 / 12
        extra = int(round(bump * (1 - (1 + r) ** -p["term_months"]) / r, -1))
        offer["true_cost"], p["monthly"] = purchase_cost(p["sale_price"], p["apr"], p["term_months"],
                                                         p["due_at_signing"], offer["_fees"], tax_rate)
        twin = json.loads(json.dumps(offer))
        t = twin["price"]
        t["sale_price"] += extra
        twin["true_cost"], t["monthly"] = purchase_cost(t["sale_price"], t["apr"], t["term_months"],
                                                        t["due_at_signing"], twin["_fees"], tax_rate)
        offer["flags"]["loyalty_required"] = True
        offer["catches"].insert(0, f"Loyalty only: you must already own a Toyota. Without it the price is "
                                   f"{money(extra)} higher (about ${t['monthly'] - p['monthly']:.0f}/mo more)")
        offer["fine_print"] += " Price includes owner loyalty cash; proof of current Toyota ownership required."
        twin["catches"].insert(0, f"Open to anyone; {money(extra)} more than the loyalty-only price")
        offers += [offer, twin]
    return offers


# ---------------------------------------------------------------- used
def used_offers(dealers, tax_rate, total=80):
    slots = dealer_slots(dealers)
    idx = rng.sample(range(total), 11)
    addon_i, cu_i = set(idx[:6]), set(idx[6:])
    offers = []
    for i in range(total):
        dealer = slots.pop()
        model, trim, body, msrp, base, _ = trim_choice(USED_TRIMS)
        year = weighted([(2020, 10), (2021, 22), (2022, 28), (2023, 26), (2024, 14)])
        age = 2026 - year
        mileage = int(max(4000, rng.gauss(age * 11500, 7000)) // 10 * 10)
        sale = base * (1 - 0.085 * (age - 2)) - (mileage - age * 11500) * 0.07 + rng.uniform(-1800, 1800)
        sale = int(max(17500, sale) // 100 * 100) + 90
        cu = i in cu_i
        financed = cu or rng.random() < 0.5
        apr = (rng.choice([4.99, 5.49]) if cu else rng.choice([6.49, 6.99, 7.49, 8.99])) if financed else None
        term = rng.choice([48, 60, 60, 72]) if financed else 60
        down = rng.choice([2000, 3000, 4000]) if financed else 0
        addons = i in addon_i
        addon_cost = rng.choice([999, 1499, 1999]) if addons else 0
        fees = 200 + addon_cost
        cost, monthly = purchase_cost(sale, apr, term, down, fees, tax_rate)
        transit = rng.random() < 0.08
        flags = new_flags(single_vin=True, in_transit=transit, addons_required=addons, credit_union_lender=cu)
        catches = ["One-of-a-kind used car: only this VIN"]
        if addons:
            catches.append(f"Requires a {money(addon_cost)} reconditioning and protection package")
        if cu:
            catches.append(f"{apr}% APR is from a credit union; you must qualify and join")
        if mileage > 60000:
            catches.append(f"{mileage:,} miles: check what is left of the battery and drive unit warranty")
        history = rng.random()
        if history < 0.07:
            catches.append("Listing mentions a prior accident; ask for the history report")
        elif history < 0.10:
            catches.append("Rebuilt title: harder to insure, finance and resell")
        if transit:
            catches.append("Being transferred from another lot; not on site yet")
        if rng.random() < 0.3:
            catches.append("Ask whether charging cable and both key cards are included")
        fine = [f"Pre-owned {year} {model} {trim} with {mileage:,} miles; price excludes tax, license and "
                "$200 documentary service fee.",
                "Vehicle subject to prior sale and may have open recalls.",
                rng.choice(["Software features may not transfer between owners.",
                            "Range estimates depend on battery condition and driving habits.",
                            "Sold with balance of any remaining factory warranty only."])]
        if addons:
            fine.append("Required reconditioning package is added to the advertised price.")
        vehicle = {"make": "Tesla", "model": model, "body": body, "trim": trim, "year": year, "hybrid": False,
                   "msrp": msrp, "mileage": mileage, "vin": vin(), "image_hint": body}
        price = {"monthly": monthly, "due_at_signing": down if financed else None, "term_months": term,
                 "miles_per_year": None, "sale_price": sale, "apr": apr}
        offers.append(base_offer("used", dealer, vehicle, price, cost, flags, catches, " ".join(fine), fees))
    return offers


# ---------------------------------------------------------------- status, rank
def finish(offers, prefix, n_stale, n_gone, n_changed, n_new, n_unverified, dealers):
    images = {d["id"] for d in dealers if d["access"] == "images"}
    rng.shuffle(offers)
    # keep the $99 teaser and loyalty offers live
    free = [o for o in offers if o["price"]["monthly"] != 99 and not o["flags"]["loyalty_required"]
            and not any(c.startswith("Open to anyone") for c in o["catches"])]
    rng.shuffle(free)
    for status, n in (("stale", n_stale), ("gone", n_gone), ("changed", n_changed), ("new", n_new),
                      ("unverified", n_unverified)):
        for _ in range(n):
            o = free.pop()
            if status == "stale":
                o["flags"]["stale"] = True
                o["flags"]["expires"] = past_date()
                o["verified"]["status"] = "unverified"
                o["catches"].insert(0, f"The dealer page says this offer expired on {o['flags']['expires']}")
                o["fine_print"] += f" Offer expires {o['flags']['expires']}."
                continue
            o["verified"]["status"] = status
            if status == "gone":
                o["catches"].insert(0, "No longer on the dealer site at the last check")
            elif status == "changed":
                o["catches"].insert(0, "Terms changed since the previous check; confirm with the dealer")
            elif status == "unverified":
                o["catches"].insert(0, "Could not be re-checked; confirm it is still offered")
    for o in offers:
        if o["dealer_id"] in images:
            o["catches"].append("Read from a banner image; confirm the numbers")

    for d in dealers:
        d["offers_found"] = sum(o["dealer_id"] == d["id"] for o in offers)
    for i, o in enumerate(offers, 1):
        o["id"] = f"{prefix}-{i:04d}"
    ranked = sorted((o for o in offers if o["verified"]["status"] != "gone" and not o["flags"]["stale"]),
                    key=lambda o: (o["true_cost"]["monthly_all_in"], o["id"]))
    trims = {}
    for r, o in enumerate(ranked, 1):
        key = (o["vehicle"]["model"], o["vehicle"]["trim"])
        trims[key] = trims.get(key, 0) + 1
        o["rank"], o["rank_in_trim"] = r, trims[key]
    for o in offers:
        del o["_fees"]
    offers.sort(key=lambda o: (o["rank"] is None, o["rank"] or 0, o["id"]))
    return offers


# ---------------------------------------------------------------- chat
def chat_examples(offers, dealers):
    names = {d["id"]: f"{d['name']} ({d['city']})" for d in dealers}
    live = [o for o in offers if o["rank"]]

    def label(o):
        return f"{o['vehicle']['year']} {o['vehicle']['model']} {o['vehicle']['trim']}"

    def terms(o):
        p = o["price"]
        return (f"${p['monthly']}/mo, {money(p['due_at_signing'])} due at signing, {p['term_months']} months, "
                f"{p['miles_per_year']:,} mi/yr")

    def true(o):
        return f"${o['true_cost']['monthly_all_in']:,.0f}"

    def clean(o):
        f = o["flags"]
        return not (f["loyalty_required"] or f["addons_required"] or f["single_vin"] or f["in_transit"]
                    or f["credit_union_lender"]) and o["price"]["miles_per_year"] >= 10000

    def first(model=None, trim=None, pred=lambda o: True):
        return next(o for o in live if (model is None or o["vehicle"]["model"] == model)
                    and (trim is None or o["vehicle"]["trim"] == trim) and pred(o))

    out = []

    def qa(q, a, ids):
        out.append({"id": f"c-{len(out) + 1}", "question": q, "answer": a, "offer_ids": ids})

    a = first("Accord")
    ac = first("Accord", pred=clean)
    text = (f"The lowest true cost on an Accord is a {label(a)} at {names[a['dealer_id']]}: {terms(a)}, "
            f"about {true(a)}/mo all-in.")
    if ac["id"] != a["id"]:
        f = a["flags"]
        strings = [t for t, on in (("loyalty only", f["loyalty_required"]), ("required add-ons", f["addons_required"]),
                                   ("one car only", f["single_vin"]), ("car in transit", f["in_transit"]),
                                   ("credit-union financing", f["credit_union_lender"]),
                                   (f"only {a['price']['miles_per_year']:,} miles a year",
                                    a["price"]["miles_per_year"] < 10000)) if on]
        text += (f" It has strings ({', '.join(strings)}). If you want one without loyalty, add-on, single-car "
                 f"or low-mileage strings, take the {label(ac)} at {names[ac['dealer_id']]}: {terms(ac)}, "
                 f"about {true(ac)}/mo.")
    qa("Which Accord deal is the best value?", text, [a["id"], ac["id"]])

    t = next(o for o in offers if o["price"]["monthly"] == 99)
    qa("What's the catch with the $99 offer?",
       f"It needs {money(t['price']['due_at_signing'])} at signing and applies to one specific car. "
       f"Over {t['price']['term_months']} months, with tax, fees and registration, it works out to about "
       f"{true(t)}/mo, not $99. It ranks #{t['rank']} of {len(live)} live offers.", [t["id"]])

    lx, sp = first("Civic", "LX", clean), first("Civic", "Sport", clean)
    gap = sp["true_cost"]["monthly_all_in"] - lx["true_cost"]["monthly_all_in"]
    verdict = ("For about $20 or less, yes: the Sport adds bigger wheels and sportier styling and seats."
               if gap <= 20 else
               "That is more than $20, so only if you really want the Sport's bigger wheels and styling."
               )
    qa("Is the Sport worth $20 more than the LX?",
       f"Comparing the cheapest no-strings Civic of each: LX {true(lx)}/mo all-in at {names[lx['dealer_id']]}, "
       f"Sport {true(sp)}/mo at {names[sp['dealer_id']]}, a real gap of ${gap:,.0f}/mo. {verdict}",
       [lx["id"], sp["id"]])

    loy = [o for o in live if o["flags"]["loyalty_required"]]
    top = loy[:3]
    qa("Which deals need loyalty?",
       f"{len(loy)} live offers are loyalty-only (you must already lease or own a Honda). The cheapest three: "
       + "; ".join(f"{label(o)} at {names[o['dealer_id']]}, {true(o)}/mo" for o in top)
       + ". Each has a version open to anyone at the same dealer for $10 to $20 more a month.",
       [o["id"] for o in top])

    best = first(pred=clean)
    qa("What's the cheapest deal with no strings attached?",
       f"A {label(best)} at {names[best['dealer_id']]}: {terms(best)}, about {true(best)}/mo all-in. "
       "No loyalty, add-ons, credit-union requirement, single-car limit or reduced mileage. "
       "Check the fine print for the acquisition fee.", [best["id"]])

    low = [o for o in live if o["price"]["miles_per_year"] == 5000]
    l0 = low[0]
    qa("I drive about 10,000 miles a year. Are the 5,000-mile leases a good idea?",
       f"Usually not. There are {len(low)} of them live. The cheapest, a {label(l0)} at "
       f"{names[l0['dealer_id']]}, shows ${l0['price']['monthly']}/mo, but driving 10,000 miles would add about "
       f"{money(l0['true_cost']['breakdown']['mileage_penalty'])} in mileage charges. With that included it is "
       f"{true(l0)}/mo, compared with {true(best)}/mo for the best no-strings 10,000-mile offer.",
       [l0["id"], best["id"]])

    low_das = first(pred=lambda o: o["price"]["due_at_signing"] <= 1999 and clean(o))
    qa("What if I don't want to pay much up front?",
       f"With under $2,000 at signing and no strings, look at the {label(low_das)} at "
       f"{names[low_das['dealer_id']]}: {terms(low_das)}, about {true(low_das)}/mo all-in.", [low_das["id"]])

    stale = [o for o in offers if o["flags"]["stale"]]
    gone = [o for o in offers if o["verified"]["status"] == "gone"]
    changed = [o for o in offers if o["verified"]["status"] == "changed"]
    blocked = [d["name"] for d in dealers if d["access"] == "blocked"]
    qa("What changed since the last check, and did you miss anything?",
       f"{len(changed)} offers changed terms, {len(gone)} disappeared and {len(stale)} are still posted "
       f"although the page says they expired. Gone and expired ones are left out of the ranking. "
       f"I could not read {', '.join(blocked)} because the site blocks automated visits, so check it yourself.",
       [o["id"] for o in changed[:3]])
    # generic answers (no offer ids): they match any recorded search
    qa("Are these leases?",
       "Each offer shows its own kind: a lease, or a new or used purchase. In a lease search every offer is a "
       "lease: you pay monthly for a set number of months and miles, then return the car. A buy-new or used "
       "search shows sale prices and loan payments instead. A search open to both shows both, ranked together "
       "by true monthly cost.", [])
    qa("What's due at signing?",
       "Due at signing is the money you pay on the day you sign: usually the first month's payment, fees and "
       "taxes, plus any down payment, so it is more than just the down payment. Each offer lists its own "
       "due-at-signing amount, and the true monthly cost spreads it over the months you'd have the car.", [])
    return out


# ---------------------------------------------------------------- main
def write(name, data):
    with open(OUT / name, "w", encoding="utf-8", newline="\n") as f:
        json.dump(data, f, indent=1)
        f.write("\n")


def search(sid, title, mode, area, vehicles, tax, doc_minutes, agents, dealers, offers, offers_file, dealers_file):
    blocked = sum(d["access"] == "blocked" for d in dealers)
    return {"id": sid, "title": title, "mode": mode, "area": area, "vehicles": vehicles,
            "assumptions": {"tax_rate": tax, "miles_per_year": BASE_MILES, "registration_first_year": REG_BY_SEARCH.get(sid, (REG_FIRST, REG_RENEW))[0],
                            "registration_renewal": REG_BY_SEARCH.get(sid, (REG_FIRST, REG_RENEW))[1], "discount_rate": DISCOUNT},
            "run": {"started": "2026-12-22T10:00:00-08:00", "minutes": doc_minutes, "agents": agents,
                    "dealers_found": len(dealers), "dealers_read": len(dealers) - blocked,
                    "dealers_blocked": blocked, "offers_found": len(offers)},
            "offers_file": offers_file, "dealers_file": dealers_file, "data_note": {"kind": "fictional", "text": "Fully fictional demo data."}}


def main():
    sf = make_dealers("sf", 260, 1, 6)
    sf_offers = finish(lease_offers(sf, 0.08625), "o", 5, 7, 9, 14, 3, sf)
    atx = make_dealers("austin", 120, 1, 2)
    atx_offers = finish(new_offers(atx, 0.0625), "n", 2, 3, 4, 7, 1, atx)
    sea = make_dealers("seattle", 80, 0, 1)
    sea_offers = finish(used_offers(sea, 0.1055), "u", 1, 3, 4, 6, 1, sea)

    searches = [
        search("lease-civic-accord-sf", "Honda Civic & Accord leases near San Francisco, CA", "lease",
               {"label": "San Francisco Bay Area, CA", "zip": "94103", "radius_miles": 60, "center": {"lat": 37.7726, "lng": -122.4099}},
               ["Honda Civic", "Honda Accord"], 0.08625, 15, 8, sf, sf_offers,
               "offers-lease-civic-accord-sf.json", "dealers-sf.json"),
        search("new-rav4-camry-austin", "New Toyota RAV4 & Camry near Austin, TX", "new",
               {"label": "Greater Austin, TX", "zip": "78701", "radius_miles": 40, "center": {"lat": 30.2711, "lng": -97.7437}},
               ["Toyota RAV4", "Toyota Camry"], 0.0625, 9, 6, atx, atx_offers,
               "offers-new-rav4-camry-austin.json", "dealers-austin.json"),
        search("used-model3-modely-seattle", "Used Tesla Model 3 & Model Y near Seattle, WA", "used",
               {"label": "Greater Seattle, WA", "zip": "98101", "radius_miles": 40, "center": {"lat": 47.6114, "lng": -122.3305}},
               ["Tesla Model 3", "Tesla Model Y"], 0.1055, 7, 5, sea, sea_offers,
               "offers-used-tesla-seattle.json", "dealers-seattle.json"),
    ]
    chat = chat_examples(sf_offers, sf)

    # Keep searches built from real collected data (engine/tools/build-real-demo.mjs); this script only owns the
    # fictional ones and must not drop the others when it regenerates.
    try:
        old = json.loads((OUT / "searches.json").read_text(encoding="utf-8"))
        searches += [x for x in old if x.get("collected") and x["id"] not in {y["id"] for y in searches}]
    except FileNotFoundError:
        pass
    write("searches.json", searches)
    write("chat-examples.json", chat)
    for s, d, o in zip(searches, (sf, atx, sea), (sf_offers, atx_offers, sea_offers)):
        write(s["dealers_file"], d)
        write(s["offers_file"], o)
    check()
    print("NOTE: not final yet; now run  node engine/tools/reprice-demo.mjs")


# ---------------------------------------------------------------- check
def check(priced=False):
    """Shape checks; with priced=True (after engine/tools/reprice-demo.mjs) also the engine's ranking order."""
    def load(n):
        return json.loads((OUT / n).read_text(encoding="utf-8"))

    offer_keys = {"id", "dealer_id", "mode", "vehicle", "price", "true_cost", "flags", "catches", "fine_print",
                  "verified", "rank", "rank_in_trim", "source_url"}
    shapes = {
        "vehicle": {"make", "model", "body", "trim", "year", "hybrid", "msrp", "mileage", "vin", "image_hint"},
        "price": {"monthly", "due_at_signing", "term_months", "miles_per_year", "sale_price", "apr"},
        "true_cost": {"monthly_all_in", "total", "breakdown"},
        "flags": {"loyalty_required", "single_vin", "in_transit", "addons_required", "credit_union_lender",
                  "expires", "stale"},
        "verified": {"status", "checked_at"},
    }
    for s in load("searches.json"):
        dealers, offers = load(s["dealers_file"]), load(s["offers_file"])
        ids = {d["id"] for d in dealers}
        assert len(offers) == s["run"]["offers_found"] == sum(d["offers_found"] for d in dealers)
        assert len({o["id"] for o in offers}) == len(offers)
        for d in dealers:
            assert {"id", "name", "city", "lat", "lng", "website", "platform", "access", "offers_found",
                    "status"} <= set(d)
            assert d["offers_found"] == sum(o["dealer_id"] == d["id"] for o in offers)
        for o in offers:
            assert set(o) == offer_keys and o["dealer_id"] in ids and o["mode"] == s["mode"]
            for k, keys in shapes.items():
                extra = set(o[k]) - keys
                # optional keys: flags.expired (an offer past its expiry), true_cost.out_the_door (purchases)
                assert keys <= set(o[k]) and extra <= {"expired", "out_the_door", "excess_mile_fee", "first_payment_included"}, (o["id"], k, extra)
                if "excess_mile_fee" in o[k]:
                    assert o["mode"] == "lease", (o["id"], "excess_mile_fee on a purchase")
                if "out_the_door" in o[k]:
                    assert o["mode"] != "lease", (o["id"], "out_the_door on a lease")
            assert o["verified"]["status"] in {"live", "new", "changed", "gone", "unverified"}
            assert (o["rank"] is None) == (o["verified"]["status"] == "gone" or o["flags"]["stale"])
            assert 2 <= len(re.findall(r"\.(?=\s|$)", o["fine_print"])) <= 8
            if o["mode"] == "lease" and not s.get("collected"):   # synthetic ranges; real data can fall outside them
                p = o["price"]
                assert 99 <= p["monthly"] <= 450 and 999 <= p["due_at_signing"] <= 7000, (o["id"], p)
                assert 24 <= p["term_months"] <= 39
        ranked = [o for o in offers if o["rank"]]
        assert [o["rank"] for o in ranked] == list(range(1, len(ranked) + 1))
        costs = [o["true_cost"]["monthly_all_in"] for o in ranked]
        # engine order: open-to-anyone offers first, then loyalty-only ones; each group by true cost
        for group in ((False, True) if priced else ()):
            g = [o["true_cost"]["monthly_all_in"] for o in ranked if o["flags"]["loyalty_required"] == group]
            assert g == sorted(g)
        flags_order = [o["flags"]["loyalty_required"] for o in ranked]
        assert flags_order == sorted(flags_order) or not priced
        assert all(o["rank_in_trim"] for o in ranked)
        loyal = sum(o["flags"]["loyalty_required"] for o in offers)
        print(f"{s['id']}: {len(dealers)} dealers, {len(offers)} offers, {loyal} loyalty, "
              f"all-in ${min(costs):.0f}-${max(costs):.0f}")
        if s["mode"] == "lease":
            inside = sum(300 <= c <= 550 for c in costs) / len(costs)
            print(f"  share of lease all-in within $300-$550: {inside:.0%}")
            for o in ranked[:3]:
                print("  ", o["id"], o["vehicle"]["model"], o["vehicle"]["trim"], o["price"],
                      o["true_cost"]["monthly_all_in"], o["flags"]["loyalty_required"])
    assert len(load("chat-examples.json")) == 10      # 8 about the SF search + 2 generic (lease?, due at signing?)
    print("check OK")


def chat_only():
    """Rebuild chat-examples.json from the (repriced) offer files, then check everything."""
    s = json.loads((OUT / "searches.json").read_text(encoding="utf-8"))[0]
    offers = json.loads((OUT / s["offers_file"]).read_text(encoding="utf-8"))
    dealers = json.loads((OUT / s["dealers_file"]).read_text(encoding="utf-8"))
    write("chat-examples.json", chat_examples(offers, dealers))
    print("CHAT REBUILT from repriced offers")
    check(priced=True)


if __name__ == "__main__":
    import sys
    chat_only() if "--chat" in sys.argv[1:] else main()
