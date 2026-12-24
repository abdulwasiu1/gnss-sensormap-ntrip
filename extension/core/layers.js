/* GNSS CORS SensorMap Tool Kit - user layers from CSV / Excel / GeoJSON files.
 *   parseFileBytes(name, bytes) -> { kind, sheets: [{name, hidden, load()}] }   (load() -> {headers, rows})
 *   buildLayer(table, spec, meta) -> layer   (points are converted to WGS84 lon/lat)
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module.exports;
  var util = isNode ? require('./util.js') : root.__ksa.util;
  var geo = isNode ? require('./geo.js') : root.__ksa.geo;
  var csvlib = isNode ? require('./csv.js') : root.__ksa.csv;
  var xlsx = isNode ? require('./xlsx.js') : root.__ksa.xlsx;
  var extract = isNode ? require('./extract.js') : root.__ksa.extract;
  var api = factory(util, geo, csvlib, xlsx, extract);
  if (isNode) module.exports = api;
  (root.__ksa = root.__ksa || {}).layers = api;
})(typeof self !== 'undefined' ? self : this, function (util, geo, csvlib, xlsx, extract) {
  'use strict';

  var MAX_POINTS = 2000000;
  // Categorical colours for user layers, in fixed order. Chosen with the data-viz validator against the viewer surface:
  // lightness band and chroma floor pass, adjacent-pair colour-blind separation >= 15, and the first three also pass all-pairs.
  // They stay clear of the three health colours (teal-green, amber, red) so a layer is never mistaken for a station status.
  // A fifth and later layer reuses a colour with a different point shape (see nextStyle).
  var LAYER_COLORS = ['#1983fb', '#9c1487', '#4a690c', '#9c69d3'];
  var LAYER_SHAPES = ['circle', 'square', 'diamond', 'star'];

  function extOf(name) { var m = /\.([a-z0-9]+)$/i.exec(String(name || '')); return m ? m[1].toLowerCase() : ''; }

  /** Rows (arrays) -> { headers, rows } with the first non-empty row as the header. */
  function tableFromRows(rows) { return csvlib.toTable(rows); }

  function tableFromRecords(records) {
    var headers = [], seen = Object.create(null);
    records.forEach(function (r) { Object.keys(r).forEach(function (k) { if (!seen[k]) { seen[k] = 1; headers.push(k); } }); });
    return { headers: headers, rows: records.map(function (r) { return headers.map(function (h) { var v = r[h]; return v === undefined ? '' : v; }); }) };
  }

  async function parseFileBytes(name, bytes) {
    var u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    var ext = extOf(name);
    if (u8.length === 0) throw new Error('The file is empty.');
    var isZip = u8.length > 4 && u8[0] === 0x50 && u8[1] === 0x4B;
    var isCfb = u8.length > 8 && u8[0] === 0xD0 && u8[1] === 0xCF && u8[2] === 0x11 && u8[3] === 0xE0;
    if (ext === 'xls' || isCfb) throw new Error('Old Excel (.xls) files cannot be read. In Excel choose File, then Save As, and pick "Excel Workbook (.xlsx)" or "CSV UTF-8". Then add the file again.');
    if (ext === 'xlsx' || ext === 'xlsm' || (isZip && ext !== 'zip' && ext !== 'shp')) {
      var wb = await xlsx.openXlsx(u8);
      return {
        kind: 'xlsx',
        sheets: wb.sheets.map(function (s) {
          return { name: s.name, hidden: s.hidden, load: async function () { var rows = await wb.readSheet(s.index, { maxRows: MAX_POINTS + 1 }); var t = tableFromRows(rows); t.truncated = !!rows.truncated; return t; } };
        })
      };
    }
    if (ext === 'zip' || ext === 'shp' || ext === 'dbf') throw new Error('Shapefiles cannot be added yet. Add a CSV or Excel file with latitude/longitude columns.');
    if (ext === 'json' || ext === 'geojson') {
      var text = csvlib.decodeBytes(u8), val;
      try { val = JSON.parse(text); } catch (e) { throw new Error('This file is not valid JSON.'); }
      var sets = extract.findRecordSets(val);
      if (!sets.length) throw new Error('No features or records were found in this JSON file.');
      return { kind: 'json', sheets: sets.slice(0, 8).map(function (s, i) { return { name: s.path || ('data ' + (i + 1)), hidden: false, load: async function () { return tableFromRecords(extract.datasetFromRecords(s.records, { keepAll: true, source: 'file' }).records.map(function (r) { return r; })); } }; }) };
    }
    var t = csvlib.readCSVBytes(u8);
    if (!t.headers.length) throw new Error('No rows were found in this file.');
    return { kind: 'csv', delimiter: t.delimiter, sheets: [{ name: name, hidden: false, load: async function () { return t; } }] };
  }

  /** Auto-detected coordinate settings for a table, shaped for the viewer's mapping form. */
  function detect(table) { return geo.detectColumns(table.headers, table.rows); }

  function makeId() { return 'L' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

  /**
   * table: {headers, rows}; spec: {mode:'deg'|'xy'|'single', lat, lon, x, y, single, crs, order, label}
   * meta: {name, fileName, sheet, color}
   */
  function buildLayer(table, spec, meta) {
    meta = meta || {};
    var lons = [], lats = [], rowsOut = [], skipped = 0, bad = [];
    var n = Math.min(table.rows.length, MAX_POINTS);
    for (var i = 0; i < n; i++) {
      var row = table.rows[i], ll = geo.rowToLonLat(row, spec);
      if (!ll) { skipped++; if (bad.length < 5) bad.push(i + 2); continue; }
      lons.push(ll.lon); lats.push(ll.lat); rowsOut.push(row);
    }
    skipped += Math.max(0, table.rows.length - n);
    var b = geo.bounds(lons.map(function (lon, k) { return { lon: lon, lat: lats[k] }; }));
    return {
      id: makeId(), name: meta.name || 'Layer', fileName: meta.fileName || '', sheet: meta.sheet || '',
      color: meta.color || LAYER_COLORS[0], shape: meta.shape || 'circle', size: 6, visible: true, createdAt: Date.now(),
      headers: table.headers.slice(), lons: lons, lats: lats, rows: rowsOut,
      labelField: spec.label != null && spec.label >= 0 ? spec.label : -1,
      spec: JSON.parse(JSON.stringify(spec)), count: lons.length, skipped: skipped, badRows: bad, bounds: b,
      truncated: table.rows.length > MAX_POINTS
    };
  }

  /** Features for the shapefile writer: [{lon, lat, props}] (all attribute columns). */
  function layerFeatures(layer) {
    var out = new Array(layer.count);
    for (var i = 0; i < layer.count; i++) {
      var props = {}, row = layer.rows[i];
      for (var c = 0; c < layer.headers.length; c++) props[layer.headers[c]] = row[c] === undefined ? null : row[c];
      out[i] = { lon: layer.lons[i], lat: layer.lats[i], props: props };
    }
    return out;
  }

  function nextColor(existing) {
    var used = {};
    existing.forEach(function (l) { used[l.color] = (used[l.color] || 0) + 1; });
    var best = LAYER_COLORS[0], bestN = 1e9;
    LAYER_COLORS.forEach(function (c) { var k = used[c] || 0; if (k < bestN) { best = c; bestN = k; } });
    return best;
  }

  /** Colour and point shape for the next layer: the least-used combination, in palette order. */
  function nextStyle(existing) {
    var used = {};
    existing.forEach(function (l) { var k = l.color + '|' + (l.shape || 'circle'); used[k] = (used[k] || 0) + 1; });
    var best = null, bestN = 1e9;
    LAYER_SHAPES.forEach(function (shape) {
      LAYER_COLORS.forEach(function (color) {
        var n = used[color + '|' + shape] || 0;
        if (n < bestN) { best = { color: color, shape: shape }; bestN = n; }
      });
    });
    return best;
  }

  return { parseFileBytes: parseFileBytes, detect: detect, buildLayer: buildLayer, layerFeatures: layerFeatures, tableFromRecords: tableFromRecords, nextColor: nextColor, nextStyle: nextStyle, LAYER_COLORS: LAYER_COLORS, LAYER_SHAPES: LAYER_SHAPES, MAX_POINTS: MAX_POINTS, extOf: extOf };
});
