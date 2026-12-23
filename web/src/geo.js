// Browser geography for search areas (Census places, counties, ZIP centroids, region presets), loaded on demand.
// geo-core.json (counties + regions, ~150 KB) is enough for region and county membership; geo-places.json
// (places + ZIP centroids) is fetched only to place a typed city or ZIP.
import { makeGeo } from '../../engine/lib/area.mjs';
const getJSON = (u) =>
  fetch(u).then((r) => {
    if (!r.ok) throw new Error(`${u}: HTTP ${r.status}`);
    return r.json();
  });
let core = null,
  full = null;
export const loadGeoCore = () =>
  (core ||= getJSON('./data/geo-core.json')
    .then((g) => makeGeo(g))
    .catch((e) => {
      core = null;
      throw e;
    }));
export const loadGeoFull = () =>
  (full ||= Promise.all([getJSON('./data/geo-core.json'), getJSON('./data/geo-places.json')])
    .then(([a, b]) => makeGeo({ ...a, ...b }))
    .catch((e) => {
      full = null;
      throw e;
    }));
