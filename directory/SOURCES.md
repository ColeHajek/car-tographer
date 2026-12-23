# Dealer directory: sources

The directory id of each row is stable across rebuilds (`ct-<license>`, numbered `-2`, `-3`… by address when a license has several locations; `ny-<facility>`; `wd-<QID>`; `osm-<n|w|r><id>`), so saved searches and map picks keep pointing at the same dealer.

Every row records its `source`, `source_id`, `source_url` and `retrieved` date. Each source was downloaded **once**, by hand, with the user agent `Car-tographer-directory/0.1 (open-source dealer directory build; one-off download; …)`, with pauses between requests. **No dealer website was contacted** to build this directory. Rebuild: `node directory/tools/build.mjs` (see the header of that file).

| `source` | Dataset | Exact request | License / terms | Retrieved | Rows |
|---|---|---|---|---|---|
| `ct-dmv` | Connecticut DMV, "Licensed Automobile Dealers, Repairers, Leasing Companies and Manufacturers", https://data.ct.gov/d/apne-w8c6 | `https://data.ct.gov/resource/apne-w8c6.json` with `$where=license_type='NEW DEALER'`, `$limit=5000`, and `$select` of the business name, address, city, state, ZIP, point, license number and type, expiration and DBA flag | **Public Domain** (dataset metadata). Portal terms are an "as is" disclaimer only: https://data.ct.gov/terms | 2026-12-22 | 697 rows, all with a license current on 2026-12-22 = 380 locations after merging legal and trade names, **276 kept** |
| `ny-dmv` | New York DMV, "Facilities Licensed by the Department of Motor Vehicles (DMV)", https://data.ny.gov/d/nhjr-rpi2 | `https://data.ny.gov/resource/nhjr-rpi2.json` with `$where=business_type='DLN'` (new-vehicle dealer), `$limit=5000`, and `$select` of the facility number, name, street, city, state, ZIP, point and license expiration date. **The owner-name columns were never requested.** | **OPEN-NY Terms of Use** (last modified 2013-03-08): https://data.ny.gov/download/77gx-ii52/application/pdf. Reuse, including commercial reuse, is allowed, with no attribution or share-alike requirement. They are a contract with whoever downloads the data: a non-exclusive, **revocable** license, governed by New York law, with an **indemnity of the State owed by the downloader**. The State may give written notice to stop using its content; the build can drop all NY rows on demand. | 2026-12-22 | 1,340 downloaded; 311 licenses had expired before 2026-12-22 (the dataset keeps expired licenses for up to 6 years) and were removed; **971 kept** |
| `wikidata` | Wikidata items that are instances of "car dealership" (Q786803) in the US | SPARQL at https://query.wikidata.org/sparql (the query is in `tools/build.mjs`) | **CC0 1.0**: https://www.wikidata.org/wiki/Wikidata:Licensing | 2026-12-22 | 43 items, **26 kept** (none matched a state row) |
| `osm` (**separate file** `osm/dealers-osm.json`, ODbL) | OpenStreetMap features `shop=car` in the US with a `brand`, `website` or `contact:website` tag | One Overpass API query at https://overpass-api.de/api/interpreter (the query is in the file's `meta`) | **ODbL 1.0**, © OpenStreetMap contributors (see `osm/LICENSE.md`) | 2026-12-22 | 13,625 features, **10,295 kept** (California: 948, of which 346 have a website) |
| (radius only) | US Census Bureau 2024 Gazetteer, ZCTA national file | https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2024_Gazetteer/2024_Gaz_zcta_national.zip | Public domain (US Government work) | 2026-12-22 | 33,791 ZIP centroids (`zcta.json`) |

Search areas (city, county, region and ZIP-to-county lookups) use more public-domain Census files, listed in [`engine/geo/README.md`](../engine/geo/README.md).

## What was removed, and why
Counts are for the 2026-12-22 build; `node directory/tools/build.mjs` prints them.
- **Expired licenses:** state-list rows are kept only if the license expires on or after the build date. NY: 311 removed. CT: none (all current).
- **People:** no owner, licensee or staff columns are stored. NY's owner columns were never downloaded. CT's legal licensee names are replaced by the dealership's trade name. These rows are **not published** and are listed for human review in the build's local cache only, never in the repo:
  - names that read like an individual's name ("JOHN A SMITH"): 25 (CT 2, OSM 23);
  - names with no make and no business word (Motors, Auto, Sales, Inc, LLC, Corp, Co, Group, Dealership…) that have a street address, because they could be a person's name at a home address: 59 (CT 3, NY 3, OSM 53).
- **Not car dealers** (142 rows): motorcycle, scooter, marine, RV, trailer, powersports, fire-apparatus, ladder, equipment, tractor and heavy-truck businesses; commercial-truck, fleet and parts businesses whose name names no car make; and manufacturers, distributors and suppliers that hold a dealer license (for example "GENERAL MOTORS LLC", "FCA US LLC", "DELPHI POWERTRAIN SYSTEMS LLC"). A further 42 state-list rows whose name has no make and no car word ("KILLAM INC") are not clearly car dealers and went to human review (CT 17, NY 25).
- **Stale rows:** rows named "closed" or "former", or tagged disused in OSM (3); and 3 Wikidata items checked by hand (a historic building, and two dealerships named for makes that no longer exist).
- **OSM:** used-only lots (`second_hand=only`), and features that name no car make in their `brand` tag or their name.
- **Phone numbers:** not published in v1, although some sources have them. The `phone` field is always `null`.
- **Websites** (the dealer row was kept, with no website):
  - a platform Car-tographer never visits, for example a Facebook page (19);
  - a **vehicle maker's own site**, such as tesla.com, rivian.com or lucidmotors.com (123), so the directory never sends the engine to a maker's site;
  - a site that obviously belongs to another dealer: the host names a different make than the dealer (11), or a hand check found another business's site (1).
  Websites come from the sources, mostly OpenStreetMap tags, and may be out of date. The engine handles a dead or moved site safely.
- **Makes:** `makes` lists a make named in the business name or source tag; **it is not a statement of franchise status** or of any authorization by the maker. Only some OSM/Wikidata `brand` tags name makes (`makes_source: "source"`); elsewhere `makes` is read from the business name (`makes_source: "name"`). An empty `makes` means the name doesn't say.

## Considered, not used (v1)
| Source | Why not |
|---|---|
| Wisconsin DOT dealer list (PDF, https://wisconsindot.gov/Pages/dmv/dlr-agents/tips-tls-dlr/buyerslicissued.aspx) | The PDF's multi-line cells come out interleaved, so a name can't be reliably matched to its address (a wrong address is worse than none). It also doesn't separate new-car from used-car dealers. WisDOT's separate "dealership owners (individuals)" list was not opened. |
| District of Columbia DMV active dealers (PDF, https://dmv.dc.gov/publication/dmv-active-dealers) | The same column misalignment; no new/used split; DC proper has very few new-car dealerships. |
| Google Places/Maps, Yelp, Foursquare **API**, commercial lists, manufacturer locator bulk pulls | Ruled out: their terms forbid storing or redistributing the data. |
| California DMV dealer lists | For sale / by request only (yellow): needs the owner's approval and a read of the requester terms. |
