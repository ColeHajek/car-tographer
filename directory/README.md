# Dealer directory: not included in this release

The public dealer directory is **not included in this release**. This repository publishes no list of real dealerships: no names, addresses or websites.

What is here:

| File | What | License |
|---|---|---|
| `optout.json` | Domains of dealerships that asked Car-tographer never to visit their site (`never_visit`). The engine refuses every page on these domains, with no user override. See [docs/DEALERS.md](../docs/DEALERS.md). | CC0 1.0 |

**How searches find dealers without a directory:** you paste the dealer websites you want searched ("Dealer sites" in the search form, or `dealer_urls` in `POST /api/search`). Without them, the intake, the estimate and the search say "No built-in dealer directory in this version: add the dealer websites you want searched".

The ZIP centroids that search areas use are Census data and live in [engine/geo](../engine/geo/README.md).
