# Car-tographer dealer directory (v1)

A public list of **licensed motor-vehicle dealers and car dealerships from public open data** (business facts only), used by Car-tographer to find dealers near a shopper's ZIP without querying manufacturer locators. Being listed says nothing about a dealer's franchise status or quality.

| File | What | License |
|---|---|---|
| `dealers.json` | Dealers compiled from state open-data license lists (CT, NY: current licenses only) and Wikidata | CC0 1.0 |
| `osm/dealers-osm.json` | Dealers from OpenStreetMap, kept separate | **ODbL 1.0**, © OpenStreetMap contributors |
| `optout.json` | Domains that asked to be removed or never visited (`docs/DEALERS.md`) | CC0 1.0 |
| `zcta.json` | ZIP-like centroids for radius search: Census ZCTAs, which are close to but not the same as USPS ZIP codes, as `zcta[first 3 digits][last 2 digits] = [lat, lng]` | CC0 1.0 (source: public domain) |
| `SOURCES.md` | Every source: exact request, license, date, counts, what was removed and why | |

**Row fields:** `id, name, address, city, state, zip, lat, lng, website, phone, makes, makes_source, source, source_id, source_url, retrieved, also_in`.
- `null` means the source doesn't say.
- `makes`: a make named in the business name or source tag; **not a statement of franchise status** or of any authorization by the maker.
- `makes_source` is `"source"` when a source tag (OSM or Wikidata `brand`) names the make, and `"name"` when the make is read from the business name.
- `website`: from the source (mostly OpenStreetMap `website` tags, which volunteers maintain). It may be out of date. A vehicle maker's own site (tesla.com and the like) is never listed as a dealer's website.

**Never in this directory:** people (owners, licensees, staff), prices, offers, ratings, opinions, photos, logos or ad text. A row whose name names no make and has no business word (Motors, Auto, Sales, Inc, LLC…) and that has a street address is never published: it could be a person's name at a home address, so the build sets it aside for human review outside the repo. Names are used only to identify each business, with no affiliation or endorsement.

**Commands:**
- Rebuild (maintainer, by hand, rarely): `node directory/tools/build.mjs [--refresh]`. One download per source; no dealer website is contacted.
- Check: `node directory/tools/validate.mjs`, then `node directory/tools/test.mjs`. CI-safe: local files only. The validator enforces every rule above (current licenses, no person-like rows, no non-car rows, no maker sites, no "franchised" claim).

**How the engine uses it:** at search time, on the user's machine, the engine merges `dealers.json` and the OSM file, keeps dealers within the radius that sell the searched makes and have a website, and skips `never_visit` domains. If none are found, the user can paste dealer websites ("Search these dealer sites").

**Coverage (v1):** CT and NY come from state lists; OpenStreetMap and Wikidata rows cover the whole country. Most state-list rows have no website, so in those states the OSM rows supply most websites. **California** (no open state list; the CA DMV sells its lists, and buying them is the owner's call) is covered by OpenStreetMap only: **948 rows, 346 with a website** (Honda: 83 rows, 35 with a website), as of 2026-12-22 (rows tagged CA, or with a California ZIP or location). Fixes are welcome by pull request: facts only, with a source.
