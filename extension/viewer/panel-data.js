/* Data tab: what was captured from the page, which response is the station list, how coordinates and health are matched. */
import { h, clear, fmtNum, ago, plural, fmtClock } from './dom.js';
import { S, actions, store } from './state.js';

let root;
export function initData(el) { root = el; updateData(); }

const SOURCE_NAME = { fetch: 'page request', xhr: 'page request', ws: 'live feed', globals: 'page variable', 'dom-table': 'table on the page', 'dom-attrs': 'page content', 'dom-input': 'page content', dom: 'page content', script: 'page content', leaflet: 'map markers', openlayers: 'map features', esri: 'map graphics', 'json-parse': 'page script' };

function visibleFields(ds) { return ds.fields.filter((f) => f.indexOf('__') !== 0); }

function describeGeo(g) {
  if (!g || !g.mode) return 'No coordinate columns were found in this response.';
  if (g.mode === 'deg') return g.latField === '__lat' ? 'Coordinates come from the geometry in the response.' : 'Latitude from “' + g.latField + '”, longitude from “' + g.lonField + '”.';
  if (g.mode === 'xy') return (g.xField === '__x' ? 'X and Y from the geometry in the response' : 'X from “' + g.xField + '”, Y from “' + g.yField + '”') + ', as ' + window.__ksa.geo.crsLabel(g.crs) + '.';
  return 'Latitude and longitude together in “' + g.singleField + '”.';
}

function select(options, value, aria, onchange, fid) {
  const sel = h('select', { class: 'input', 'aria-label': aria, 'data-fid': fid, onchange: () => onchange(sel.value) }, options.map((o) => h('option', { value: o[0], text: o[1] })));
  sel.value = value;
  return sel;
}

function coordForm(primary) {
  const fields = visibleFields(primary).map((f) => [f, f]);
  const g = S.table.geo || { mode: 'deg', crs: { type: 'wgs84' } };
  const geo = window.__ksa.geo;
  const mode = select([['deg', 'Latitude and longitude columns'], ['xy', 'X and Y columns (UTM or Web Mercator)'], ['single', 'One column with both']], g.mode || 'deg', 'How coordinates are stored', () => render(), 'g-mode');
  const lat = select(fields, g.latField && fields.some((f) => f[0] === g.latField) ? g.latField : (fields[0] || ['', ''])[0], 'Latitude column', () => {}, 'g-lat');
  const lon = select(fields, g.lonField && fields.some((f) => f[0] === g.lonField) ? g.lonField : (fields[1] || fields[0] || ['', ''])[0], 'Longitude column', () => {}, 'g-lon');
  const x = select(fields, g.xField && fields.some((f) => f[0] === g.xField) ? g.xField : (fields[0] || ['', ''])[0], 'X (easting) column', () => {}, 'g-x');
  const y = select(fields, g.yField && fields.some((f) => f[0] === g.yField) ? g.yField : (fields[1] || fields[0] || ['', ''])[0], 'Y (northing) column', () => {}, 'g-y');
  const one = select(fields, g.singleField && fields.some((f) => f[0] === g.singleField) ? g.singleField : (fields[0] || ['', ''])[0], 'Column with both', () => {}, 'g-one');
  const crsOpts = [['unknown','Choose source CRS'],['wgs84','WGS84 degrees'],['merc','Web Mercator EPSG:3857'],...Array.from({length:60},(_,i)=>i+1).flatMap(z=>[['utm'+z+'n','WGS84 / UTM '+z+'N'],['utm'+z+'s','WGS84 / UTM '+z+'S']])];
  const crs = select(crsOpts, geo.crsToValue(g.crs), 'Coordinate system', () => {}, 'g-crs');
  const order = select([['latlon', 'Latitude first'], ['lonlat', 'Longitude first']], g.order || 'latlon', 'Order in that column', () => {}, 'g-order');
  const box = h('div', { class: 'coord-form' });
  function render() {
    clear(box);
    const m = mode.value;
    box.append(h('label', { class: 'field' }, h('span', { text: 'Coordinates are stored as' }), mode));
    if (m === 'deg') box.append(h('label', { class: 'field' }, h('span', { text: 'Latitude column' }), lat), h('label', { class: 'field' }, h('span', { text: 'Longitude column' }), lon));
    if (m === 'xy') box.append(h('label', { class: 'field' }, h('span', { text: 'X (easting) column' }), x), h('label', { class: 'field' }, h('span', { text: 'Y (northing) column' }), y), h('label', { class: 'field' }, h('span', { text: 'Coordinate system' }), crs));
    if (m === 'single') box.append(h('label', { class: 'field' }, h('span', { text: 'Column with both' }), one), h('label', { class: 'field' }, h('span', { text: 'Order' }), order));
    box.append(h('div', { class: 'btnrow' },
      h('button', { type: 'button', class: 'btn primary small', onclick: () => {
        const spec = { mode: m, confidence: 1, warnings: [], crs: { type: 'wgs84' } };
        if (m === 'deg') { spec.latField = lat.value; spec.lonField = lon.value; }
        if (m === 'xy') { spec.xField = x.value; spec.yField = y.value; spec.crs = geo.crsFromValue(crs.value); }
        if (m === 'single') { spec.singleField = one.value; spec.order = order.value; }
        actions.setGeoOverride(primary.key, spec);
      } }, 'Use these columns'),
      S.cfg.geoOverride && S.cfg.geoOverride[primary.key] ? h('button', { type: 'button', class: 'btn small', onclick: () => actions.setGeoOverride(primary.key, null) }, 'Use detected columns') : null));
  }
  render();
  return box;
}

function joinBox(plan) {
  const primaryFields = visibleFields(S.table.primary).map((f) => [f, f]);
  const otherFields = visibleFields(plan.dataset).map((f) => [f, f]);
  const pk = select(primaryFields, plan.primaryKey, 'Station list column', () => {}, 'j-p-' + plan.key);
  const ok = select(otherFields, plan.otherKey, 'Column in the other response', () => {}, 'j-o-' + plan.key);
  return h('div', { class: 'join' },
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: plan.enabled, 'aria-label': 'Use health values from ' + plan.label, onchange: (e) => actions.setJoin(plan.key, { enabled: e.target.checked }) }),
      h('span', null, h('strong', { text: plan.label }), h('br'), h('span', { class: 'muted', text: 'Matched ' + plan.matched + ' of ' + plural(plan.total, 'record') + ' by “' + plan.primaryKey + '” and “' + plan.otherKey + '”.' }))),
    h('details', null, h('summary', { text: 'Change how they are matched' }),
      h('div', { class: 'coord-form' }, h('label', { class: 'field' }, h('span', { text: 'Column in the station list' }), pk), h('label', { class: 'field' }, h('span', { text: 'Column in this response' }), ok),
        h('div', { class: 'btnrow' }, h('button', { type: 'button', class: 'btn small primary', onclick: () => actions.setJoin(plan.key, { primaryKey: pk.value, otherKey: ok.value, enabled: true }) }, 'Match on these columns')))));
}

function pageReport() {
  const frames = (S.tabStatus || []).filter(frame =>
    !S.cfg.network || window.__ksa.site.network(frame.href) === S.cfg.network);
  if (!frames.length) return null;
  const binary = frames.flatMap((f) => f.binary || []), skipped = frames.flatMap((f) => f.skipped || []);
  const items = [];
  if (binary.length) items.push('The page loaded ' + plural(binary.length, 'response') + ' in a binary format (such as ArcGIS protobuf, f=pbf) that the Toolkit cannot read. If the stations are missing, the page may be using it. A debug report helps to work out the next step.');
  if (skipped.length) items.push(plural(skipped.length, 'response') + ' larger than 15 MB ' + (skipped.length === 1 ? 'was' : 'were') + ' skipped.');
  if (!items.length) return null;
  return h('section', { class: 'data-sec' }, h('h3', { text: 'On the page' }), h('ul', { class: 'plain' }, items.map((t) => h('li', { text: t }))));
}

export function updateData() {
  if (!root) return;
  const fid = document.activeElement && root.contains(document.activeElement) ? document.activeElement.getAttribute('data-fid') : null;
  clear(root);
  const datasets = S.reg ? store.listDatasets(S.reg).filter(ds =>
    !S.cfg.network || ds.network === S.cfg.network) : [];
  const primary = S.table && S.table.primary;

  root.append(h('div', { class: 'data-actions' },
    h('button', { type: 'button', class: 'btn', onclick: () => actions.rescan() }, 'Scan page again'),
    h('button', { type: 'button', class: 'btn', onclick: () => actions.reloadSite() }, 'Reload the Sensor Map page')));

  const rep = pageReport(); if (rep) root.append(rep);

  if (!datasets.length) {
    root.append(h('p', { class: 'empty-note', text: 'Nothing captured yet. The Toolkit reads the data the Sensor Map page already receives. Open the page, wait for the map to finish loading, then choose Scan page again. If the page was already open when the extension was installed, reload it once.' }));
  } else {
    const auto = !S.cfg.primaryKey || !S.reg.datasets[S.cfg.primaryKey];
    const list = h('div', { class: 'dsets', role: 'radiogroup', 'aria-label': 'Station list' });
    list.append(h('div', { class: 'ds' + (auto ? ' on' : '') },
      h('label', null, h('input', { type: 'radio', name: 'primary', checked: auto, onchange: () => actions.setPrimary(null) }),
        h('span', null, h('strong', { text: 'Choose automatically' }), h('br'), h('span', { class: 'muted', text: primary ? 'Currently: ' + primary.label : 'Picks the response with the most coordinates and health fields.' })))));
    datasets.forEach((ds) => {
      const on = primary && ds.key === primary.key && !auto;
      list.append(h('div', { class: 'ds' + (on ? ' on' : '') },
        h('label', null, h('input', { type: 'radio', name: 'primary', checked: on, 'aria-label': 'Use ' + ds.label, onchange: () => actions.setPrimary(ds.key) }),
          h('span', null, h('strong', { text: ds.label }), h('br'),
            h('span', { class: 'muted', text: fmtNum(ds.count) + ' records, ' + fmtNum(ds.coordCount) + ' with coordinates. From a ' + (SOURCE_NAME[ds.source] || 'page source') + ', captured ' + ago(ds.capturedAt) + '.' }))),
        h('button', { type: 'button', class: 'btn small quiet', title: 'Forget this response', 'aria-label': 'Forget ' + ds.label, onclick: () => actions.forgetDataset(ds.key) }, 'Forget')));
    });
    root.append(h('section', { class: 'data-sec' }, h('h3', { text: 'Station list' }), h('p', { class: 'help', text: 'The response used for the map, the tape and the exports.' }), list));
  }

  if (primary) {
    root.append(h('section', { class: 'data-sec' }, h('h3', { text: 'Coordinates' }),
      h('p', { text: describeGeo(S.table.geo) }),
      S.table.noCoords ? h('p', { class: 'note', text: plural(S.table.noCoords, 'record') + ' in this response ' + (S.table.noCoords === 1 ? 'has' : 'have') + ' no usable coordinates.' }) : null,
      S.table.geo && S.table.geo.warnings && S.table.geo.warnings.length ? h('ul', { class: 'warnlist' }, S.table.geo.warnings.map((w) => h('li', { text: w }))) : null,
      S.table.geo && (S.table.geo.latField === '__lat' || S.table.geo.xField === '__x') && !(S.cfg.geoOverride && S.cfg.geoOverride[primary.key]) ? null
        : h('details', null, h('summary', { text: 'Change the coordinate columns' }), coordForm(primary))));

    const joins = S.table.joins || [];
    root.append(h('section', { class: 'data-sec' }, h('h3', { text: 'Health from other responses' }),
      joins.length ? [h('p', { class: 'help', text: 'When the page sends coordinates and health separately, they are matched by station code.' }), h('div', { class: 'joins' }, joins.map(joinBox))]
        : h('p', { class: 'help', text: 'No other response matches these stations. If the page loads health in a separate response, it is matched here by station code.' })));
  }

  root.append(h('section', { class: 'data-sec' }, h('h3', { text: 'Troubleshooting' }),
    h('p', { class: 'help', text: 'If the stations do not appear or look wrong, save a debug report and send it with your question. It lists what was captured, with field names and two sample records per response. Web addresses are shortened and query values are removed.' }),
    h('div', { class: 'btnrow' },
      h('button', { type: 'button', class: 'btn', onclick: () => actions.debugReport() }, 'Save debug report'),
      h('button', { type: 'button', class: 'btn danger', onclick: () => { if (confirm('Clear captured stations, saved shift baselines and delay settings for every network? Your layers are kept.')) actions.clearData(); } }, 'Clear captured data'))));
  if (fid) { const el = root.querySelector('[data-fid="' + CSS.escape(fid) + '"]'); if (el) el.focus(); }
}
