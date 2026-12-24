/* GNSS CORS SensorMap Tool Kit - everything that leaves the extension as a file: shapefile ZIP, health report (xlsx / csv), GeoJSON, debug report. */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module.exports;
  var util = isNode ? require('./util.js') : root.__ksa.util;
  var csvlib = isNode ? require('./csv.js') : root.__ksa.csv;
  var shapefile = isNode ? require('./shapefile.js') : root.__ksa.shapefile;
  var xlsx = isNode ? require('./xlsx.js') : root.__ksa.xlsx;
  var health = isNode ? require('./health.js') : root.__ksa.health;
  var store = isNode ? require('./store.js') : root.__ksa.store;
  var layersLib = isNode ? require('./layers.js') : root.__ksa.layers;
  var extract = isNode ? require('./extract.js') : root.__ksa.extract;
  var api = factory(util, csvlib, shapefile, xlsx, health, store, layersLib, extract);
  if (isNode) module.exports = api;
  (root.__ksa = root.__ksa || {}).exporter = api;
})(typeof self !== 'undefined' ? self : this, function (util, csvlib, shapefile, xlsx, health, store, layersLib, extract) {
  'use strict';

  var CATS = ['active', 'latency', 'inactive', 'unknown'];

  function stamp(ms) {
    var d = new Date((ms || Date.now()) + 3 * 3600 * 1000), p = util.pad;
    return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + '_' + p(d.getUTCHours()) + p(d.getUTCMinutes());
  }

  /* CSV/Excel "formula injection": a text cell that starts with = + - @ is read as a formula when the CSV is opened in Excel. */
  function safeCsvValue(v) {
    if (typeof v !== 'string') return v;
    if (/^[=+\-@\t\r]/.test(v) && !/^[-+]?\d+(?:[.,]\d+)?$/.test(v.trim())) return "'" + v;
    return v;
  }

  function readme(table, cls, extra) {
    var c = cls.counts;
    return [
      'GNSS CORS Toolkit export',
      'Created: ' + store.fmtLocal(Date.now()) + ' (UTC)',
      (table.partial ? 'Partial capture: ' : 'Station data captured from the page: ') + store.fmtLocal(table.capturedAt) + ' (UTC)',
      '',
      'Stations: ' + table.rows.length + '  (Active ' + c.active + ', Warning ' + c.latency + ', Inactive ' + c.inactive + ', Unknown ' + c.unknown + ')',
      'Coordinates: WGS84 geographic, degrees (EPSG:4326). Values are exactly what the page supplied; no datum shift is applied.',
      'Attribute text is UTF-8 (see the .cpg files). Field names are limited to 10 characters by the DBF format;',
      'field_names.csv lists the original name for each shortened one.',
      '',
      'Health columns: HEALTH (Active / Warning / Inactive / Unknown), REASON (why), LATENCY_S (seconds), AGE_S (seconds between the',
      'last update and the capture time), CAPTURED (capture time).',
      'Delay and age are reported separately. A warning alone does not establish a communication failure.'
    ].concat(extra || []).join('\r\n') + '\r\n';
  }

  /**
   * opts: { all: bool, byCategory: bool, layers: [layer,...] }
   * Returns { bytes, filename, summary: [{name, count, skipped}] }
   */
  async function shapefileZip(table, cls, opts) {
    opts = opts || {};
    var parts = [], base = 'GNSS-CORS';
    if (opts.all !== false) {
      parts.push({ name: 'GNSS_CORS_stations', features: store.stationFeatures(table, cls), opts: { addXY: true } });
    }
    if (opts.byCategory) {
      CATS.forEach(function (c) {
        var f = store.stationFeatures(table, cls, { category: c });
        if (f.length) parts.push({ name: 'GNSS_CORS_' + ({ active: 'Active', latency: 'Warning', inactive: 'Not_active', unknown: 'Unknown' })[c], features: f, opts: { addXY: true } });
      });
    }
    (opts.layers || []).forEach(function (layer) {
      parts.push({ name: 'Layer_' + layer.name, features: layersLib.layerFeatures(layer), opts: { addXY: true } });
    });
    parts = parts.filter(function (p) { return p.features.length; });
    if (!parts.length) throw new Error('There are no points with coordinates to export.');
    var res = await shapefile.buildShapefileZip(parts, { readme: readme(table, cls) });
    return { bytes: res.bytes, filename: base + '_shapefile_' + stamp(table.capturedAt) + '.zip', mime: 'application/zip', summary: res.layers };
  }

  // The report's own columns come first. A source field with the same name gets " (source)" so no header appears twice.
  var REPORT_OWN = ['Station', 'Health', 'Reason', 'Status value', 'Latency (s)', 'Last update age (s)', 'Longitude (WGS84)', 'Latitude (WGS84)'];
  function reportColumns(table, cls) {
    return REPORT_OWN.concat(util.uniqueNames(table.fields, REPORT_OWN, ' (source)'));
  }
  function reportRows(table, cls, category, asCsv) {
    var rows = [];
    table.rows.forEach(function (row, i) {
      var res = cls.results[i];
      if (category && res.category !== category) return;
      var base = [store.stationName(row, cls, i), health.LABEL[res.category], res.reasons.join('; '), res.statusRaw == null ? null : String(res.statusRaw),
        res.latencySec == null ? null : Math.round(res.latencySec * 1000) / 1000, res.ageSec == null ? null : Math.round(res.ageSec),
        row.hasCoords ? Math.round(row.lon * 1e8) / 1e8 : null, row.hasCoords ? Math.round(row.lat * 1e8) / 1e8 : null];
      table.fields.forEach(function (f) { var v = row.rec[f]; base.push(v === undefined ? null : v); });
      rows.push(asCsv ? base.map(safeCsvValue) : base.map(function (v, k) { return k === 1 ? { v: v, s: res.category } : v; }));
    });
    return rows;
  }

  async function healthXlsx(table, cls) {
    var cols = reportColumns(table, cls).map(function (h) { return { header: h }; });
    cols[2].width = 52;
    var c = cls.counts, st = cls.settings, used = cls.used;
    var summary = [
      [table.partial ? 'Network health summary (partial capture)' : 'Network health summary', null], ['Captured (UTC)', store.fmtLocal(table.capturedAt)], ['Source', table.primary ? table.primary.label : ''],
      ['Stations', table.rows.length],
      [{ v: 'Active', s: 'active' }, c.active], [{ v: 'Warning', s: 'latency' }, c.latency], [{ v: 'Inactive', s: 'inactive' }, c.inactive], [{ v: 'Unknown', s: 'unknown' }, c.unknown],
      [null, null], ['Rules', null],
      ['Status field', used.statusField || '(none)'], ['Latency field', used.latencyField || '(none)'], ['Last-update field', used.timeField || '(none)'],
      ['Health interpretation', 'Reported delay and age are separate from source status.'],
      ['Time zone for timestamps without one', st.tz]
    ];
    var sheets = [{ name: 'Summary', columns: [{ header: 'Item', width: 46 }, { header: 'Value', width: 34 }], rows: summary, autofilter: false }];
    sheets.push({ name: 'All stations', columns: cols, rows: reportRows(table, cls, null, false) });
    [['active', 'Active'], ['latency', 'Warning'], ['inactive', 'Inactive'], ['unknown', 'Unknown']].forEach(function (p) {
      if (c[p[0]]) sheets.push({ name: p[1], columns: cols, rows: reportRows(table, cls, p[0], false) });
    });
    var bytes = await xlsx.writeXlsx({ sheets: sheets, creator: 'GNSS CORS Toolkit' });
    return { bytes: bytes, filename: 'GNSS-CORS_health_report_' + stamp(table.capturedAt) + '.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
  }

  function healthCsv(table, cls, category) {
    var text = csvlib.toCSV(reportColumns(table, cls), reportRows(table, cls, category || null, true));
    return { bytes: new TextEncoder().encode(text), filename: 'GNSS-CORS_health_' + (category || 'all') + '_' + stamp(table.capturedAt) + '.csv', mime: 'text/csv' };
  }

  function stationsGeoJson(table, cls) {
    var feats = store.stationFeatures(table, cls).map(function (f) {
      return { type: 'Feature', geometry: { type: 'Point', coordinates: [Math.round(f.lon * 1e8) / 1e8, Math.round(f.lat * 1e8) / 1e8] }, properties: f.props };
    });
    var text = JSON.stringify({ type: 'FeatureCollection', name: 'GNSS_CORS_stations', features: feats });
    return { bytes: new TextEncoder().encode(text), filename: 'GNSS-CORS_stations_' + stamp(table.capturedAt) + '.geojson', mime: 'application/geo+json' };
  }

  function layerCsv(layer) {
    var own = ['Longitude (WGS84)', 'Latitude (WGS84)'];
    var headers = util.uniqueNames(layer.headers, own, ' (source)').concat(own);
    var rows = layer.rows.map(function (r, i) { return r.concat([layer.lons[i], layer.lats[i]]).map(safeCsvValue); });
    return { bytes: new TextEncoder().encode(csvlib.toCSV(headers, rows)), filename: util.sanitizeFileName(layer.name, 'layer') + '_wgs84.csv', mime: 'text/csv' };
  }

  /** What the page sent, minus anything that looks like a secret, for sending back to the developer. */
  function debugReport(reg, config, extra) {
    function redactUrl(u) {
      try {
        var x = new URL(u, 'https://x.invalid/');
        var q = []; x.searchParams.forEach(function (v, k) { q.push(k + '=' + (/^(?:\d{1,4}|true|false|json|pbf|pjson)$/i.test(v) ? v : '…')); });
        return (x.origin === 'https://x.invalid' ? '' : x.origin) + x.pathname + (q.length ? '?' + q.join('&') : '');
      } catch (e) { return String(u || '').split('?')[0]; }
    }
    var out = { generated: new Date().toISOString(), extension: 'GNSS CORS Toolkit', datasets: [], config: config || {}, notes: extra || null };
    store.listDatasets(reg).forEach(function (ds) {
      var sample = ds.records.slice(0, 2).map(function (r) {
        var o = {};
        Object.keys(r).slice(0, 40).forEach(function (k) { var v = r[k]; o[k] = typeof v === 'string' ? (v.length > 60 ? v.slice(0, 60) + '…' : v) : v; });
        return o;
      });
      out.datasets.push({
        label: ds.label, source: ds.source, url: redactUrl(ds.url), method: ds.method, path: ds.path, kind: ds.kind,
        records: ds.count, withCoordinates: ds.coordCount, capturedAt: new Date(ds.capturedAt).toISOString(), hints: ds.hints,
        geo: ds.geo ? { mode: ds.geo.mode, latField: ds.geo.latField, lonField: ds.geo.lonField, xField: ds.geo.xField, yField: ds.geo.yField, singleField: ds.geo.singleField, crs: ds.geo.crs } : null,
        fields: ds.fields.slice(0, 80), sample: sample
      });
    });
    return JSON.stringify(out, null, 2);
  }

  return { shapefileZip: shapefileZip, healthXlsx: healthXlsx, healthCsv: healthCsv, stationsGeoJson: stationsGeoJson, layerCsv: layerCsv, debugReport: debugReport, safeCsvValue: safeCsvValue, stamp: stamp, readme: readme };
});
