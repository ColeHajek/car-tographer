# Geography for search areas

Small lookup files that let a search area be a city, county, state, region or drawn shape instead of only a ZIP code.
They are used offline. Nothing is looked up online.

| File | What it holds | Source | License |
|---|---|---|---|
| `places.json` | Each state's cities and towns as `[name, lat, lng, land sq mi]`. Unincorporated places under 2 sq mi are left out. | US Census Bureau, [2024 Gazetteer, places](https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2024_Gazetteer/2024_Gaz_place_national.zip) | Public domain (US Government work) |
| `counties.json` | County FIPS code mapped to `[state, name, lat, lng]` | US Census Bureau, [2024 Gazetteer, counties](https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2024_Gazetteer/2024_Gaz_counties_national.zip) | Public domain (US Government work) |
| `zip-county.json` | ZIP (ZCTA) mapped to the county that holds most of its land, nested by the first 3 digits | US Census Bureau, [2020 ZCTA to county relationship file](https://www2.census.gov/geo/docs/maps-data/data/rel2020/zcta520/tab20_zcta520_county20_natl.txt) | Public domain (US Government work) |
| `zcta.json` | ZIP-like centroids (Census ZCTAs, close to but not the same as USPS ZIP codes) as `zcta[first 3 digits][last 2 digits] = [lat, lng]` | US Census Bureau, [2024 Gazetteer, ZCTAs](https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2024_Gazetteer/2024_Gaz_zcta_national.zip) | Public domain (US Government work) |
| `regions.json` | Named regions such as `socal`, `bay_area` and `central_valley`, each defined as a list of counties | Written for this project. These are common usage, not official boundaries. Edit freely. | CC0 1.0 |

`zcta.json` is not rebuilt by the script below; it was prepared once from the ZCTA Gazetteer file linked above.

To rebuild after a new Census release, download the three files above, unzip them into one folder, then run:

```
node engine/tools/build-geo.mjs <that folder>
```

The area model and its parser are in `engine/lib/area.mjs`. The request format is in `docs/API.md`.

## Sales tax on cars

`engine/lib/vehicle-tax.mjs` holds a small table of official car sales and use tax rates. It has the combined local rates for about 30 large cities and the statewide vehicle rules: Texas motor vehicle tax, North Carolina highway use tax, Georgia title ad valorem tax, and the flat statewide rates in IN, MA, MI and MN.
- Each row cites the state or city tax-department page it came from, for example NY Publication 718, the CDTFA rate table, the City of Phoenix rate chart, the Texas Comptroller, Florida DR-15DSS and the Washington DOR dealer flyer.
- These are facts as of 2026-12-22. Only rows checked to high or medium confidence are included.
- For any other place, the state base rate is used and labeled as an estimate.
- Every rate can be edited in the UI.

No nationwide open dataset of combined local rates with a clear license to redistribute was found:
- The Streamlined Sales Tax files carry no license, cover about 24 states, and have no vehicle rules.
- California's data.ca.gov rate data has "No License Provided".
- Washington's rate database is "All rights reserved".
- Commercial tables (Avalara and others) don't grant redistribution.
