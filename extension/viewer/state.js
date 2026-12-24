/* Shared viewer state, a tiny event bus, and the list of stations derived from the captured data. */
import { natCompare } from './dom.js';

const ksa = window.__ksa;
export const store = ksa.store;
export const health = ksa.health;
export const layersLib = ksa.layers;

export const S = {
  reg: null,            // registry of captured datasets (written only by the service worker)
  cfg: {},              // user settings: primary dataset, joins, coordinate overrides, health rules
  table: null,          // result of store.buildStations
  cls: null,            // result of store.classifyStations
  stations: [],         // [{ i, key, name, cat, res, row }]
  layers: [],           // user layers, with data
  filterCat: null,      // 'inactive' | 'latency' | 'active' | 'unknown' | null
  query: '',
  sort: 'health',
  selectedKey: null,
  tab: 'overview',
  basemap: 'satellite',
  labels: false,
  stationsVisible:true,
  tabStatus: null       // what the page-side scripts reported (for the Data tab)
};

/** Everything the panels call to change things; main.js fills it in. */
export const actions = {};

const listeners = Object.create(null);
export function on(evt, fn) { (listeners[evt] = listeners[evt] || []).push(fn); }
export function emit(evt, data) { (listeners[evt] || []).forEach((fn) => { try { fn(data); } catch (e) { console.error('GNSS CORS SensorMap Tool Kit: handler failed for', evt, e); } }); }

const RANK = { inactive: 0, latency: 1, active: 2, unknown: 3 };
const hayCache = new WeakMap();

export function recompute() {
  S.table = store.buildStations(S.reg || store.newRegistry(), S.cfg);
  S.cls = S.table.primary ? store.classifyStations(S.table, S.cfg) : null;
  S.stations = [];
  if (S.table.primary && S.cls) {
    S.table.rows.forEach((row, i) => {
      const res = S.cls.results[i], name = store.stationName(row, S.cls, i);
      S.stations.push({ i, key: name + '\u0000' + (row.srcIndex != null ? row.srcIndex : i), name, cat: res.category, res, row });
    });
  }
  if (S.selectedKey && !S.stations.some((s) => s.key === S.selectedKey)) {
    const nm = S.selectedKey.split('\u0000')[0];
    const same = S.stations.filter((s) => s.name === nm);
    S.selectedKey = same.length === 1 ? same[0].key : null;
  }
}

function haystack(st) {
  let h = hayCache.get(st.row);
  if (h === undefined) {
    h = (st.name + ' ' + Object.keys(st.row.rec).filter((k) => k.indexOf('__') !== 0).map((k) => st.row.rec[k]).filter((v) => v != null && typeof v !== 'object').join(' ')).toLowerCase();
    hayCache.set(st.row, h);
  }
  return h;
}

/** Stations after the health filter and the search box, in list order. */
export function visibleStations() {
  const q = S.query.trim().toLowerCase();
  let out = S.stations.filter((s) => (!S.filterCat || s.cat === S.filterCat) && (!q || haystack(s).indexOf(q) >= 0));
  const byName = (a, b) => natCompare(a.name, b.name);
  const nullsLast = (get, dir) => (a, b) => {
    const x = get(a), y = get(b);
    if (x == null && y == null) return byName(a, b);
    if (x == null) return 1; if (y == null) return -1;
    return (y - x) * dir || byName(a, b);
  };
  if (S.sort === 'name') out = out.sort(byName);
  else if (S.sort === 'latency') out = out.sort(nullsLast((s) => s.res.latencySec, 1));
  else if (S.sort === 'age') out = out.sort(nullsLast((s) => s.res.ageSec, 1));
  else out = out.sort((a, b) => (RANK[a.cat] - RANK[b.cat]) || byName(a, b));
  return out;
}

/** Stations in tape order: worst first, then by name. */
export function tapeStations() {
  return S.stations.slice().sort((a, b) => (RANK[a.cat] - RANK[b.cat]) || natCompare(a.name, b.name));
}

export function selectedStation() { return S.selectedKey ? S.stations.find((s) => s.key === S.selectedKey) || null : null; }

/** One short line saying why a station has its rating. */
export function reasonLine(st) {
  const r = st.res, label = health.LABEL[st.cat];
  if(r.reasons?.some(x=>x.includes('verified SensorMap schema')))return ({active:'Operational according to the source SensorMap.',inactive:'Unhealthy according to the source SensorMap.',latency:'Source health warning; cause unspecified.',unknown:'Source health is unknown or invalid.'})[st.cat];
  if (st.cat === 'active' || st.cat === 'unknown') {
    const bits = [];
    if (r.statusRaw != null && r.statusRaw !== '') bits.push('Status ' + r.statusRaw);
    if (r.latencySec != null) bits.push('latency ' + health.fmtDuration(r.latencySec));
    if (r.ageSec != null) bits.push('updated ' + health.fmtDuration(r.ageSec) + ' before capture');
    if (bits.length) return bits.join(', ');
    return r.reasons[0] || '';
  }
  // Short form for lists and tooltips: the rating itself is shown next to it, so the sentence only keeps the evidence.
  const short = (x) => x.replace(/ means (?:Active|Communication \/ warning|Inactive)$/, '').replace(/ is at or above (.+?) \((?:Active|Communication \/ warning|Inactive)\)$/, ', limit $1');
  const why = r.reasons.filter((x, i) => r.reasonCats && r.reasonCats[i] === st.cat).map(short);
  return (why.length ? why : r.reasons.map(short)).join('; ');
}
