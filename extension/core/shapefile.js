/* GNSS CORS SensorMap Tool Kit - ESRI Shapefile writer (point layers): .shp .shx .dbf .prj .cpg, zipped.
 * Pure JavaScript, no dependencies. Attribute text is UTF-8 and declared in the .cpg file.
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module.exports;
  var zip = isNode ? require('./zip.js') : root.__ksa.zip;
  var csvlib = isNode ? require('./csv.js') : root.__ksa.csv;
  var util = isNode ? require('./util.js') : root.__ksa.util;
  var api = factory(zip, csvlib, util);
  if (isNode) module.exports = api;
  (root.__ksa = root.__ksa || {}).shapefile = api;
})(typeof self !== 'undefined' ? self : this, function (zip, csvlib, util) {
  'use strict';

  var PRJ_WGS84 = 'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';
  var enc = new TextEncoder();
  var PLAIN_NUMBER = /^-?(?:0|[1-9]\d{0,14})(?:\.\d{1,12})?$/;

  /* ---------------------------------------------------------------- field names */

  function sanitizeFieldName(raw, used, index) {
    var s = String(raw == null ? '' : raw);
    try { s = s.normalize('NFKD').replace(/[̀-ͯ]/g, ''); } catch (e) { /* old engines */ }
    s = s.replace(/[^A-Za-z0-9_]+/g, '_').replace(/_{2,}/g, '_').replace(/^_+|_+$/g, '');
    if (!s) s = 'FLD' + (index < 9 ? '0' : '') + (index + 1);
    if (/^\d/.test(s)) s = 'F' + s;
    s = s.slice(0, 10);
    var cand = s, n = 1;
    while (used[cand.toLowerCase()]) {
      var suf = '_' + (n++);
      cand = s.slice(0, 10 - suf.length) + suf;
    }
    used[cand.toLowerCase()] = true;
    return cand;
  }

  /* ---------------------------------------------------------------- value typing */

  function textOf(v) {
    if (v == null) return '';
    if (typeof v === 'string') return v;
    if (typeof v === 'number') return isFinite(v) ? String(v) : '';
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    if (v instanceof Date) return isNaN(v.getTime()) ? '' : v.toISOString();
    try { return JSON.stringify(v); } catch (e) { return String(v); }
  }

  function decimalsOf(n) {
    if (Number.isInteger(n)) return 0;
    var s = String(n);
    if (/e/i.test(s)) { s = n.toFixed(12).replace(/0+$/, ''); }
    var i = s.indexOf('.');
    return i < 0 ? 0 : Math.min(12, s.length - i - 1);
  }

  /** Decide C (text) or N (number) for one column and compute its width. */
  function inferColumn(values) {
    var allNum = true, any = false, maxDec = 0, maxInt = 1, neg = false, maxBytes = 1, i;
    var nums = new Array(values.length);
    for (i = 0; i < values.length; i++) {
      var v = values[i];
      if (v == null || v === '') { nums[i] = null; continue; }
      any = true;
      var t = textOf(v);
      var b = enc.encode(t).length;
      if (b > maxBytes) maxBytes = b;
      if (!allNum) continue;
      var n = null;
      if (typeof v === 'number') n = (isFinite(v) && Math.abs(v) < 1e15) ? v : null;
      else if (typeof v === 'string' && PLAIN_NUMBER.test(v.trim())) n = parseFloat(v.trim());
      if (n === null) { allNum = false; continue; }
      nums[i] = n;
      var dec = typeof v === 'string' ? ((v.trim().split('.')[1] || '').length) : decimalsOf(n);
      if (dec > maxDec) maxDec = dec;
      var ip = Math.floor(Math.abs(n)).toString().length;
      if (ip > maxInt) maxInt = ip;
      if (n < 0) neg = true;
    }
    if (any && allNum) {
      var width = maxInt + (maxDec ? 1 + maxDec : 0) + (neg ? 1 : 0);
      if (width <= 19) return { type: 'N', width: width, decimals: maxDec, nums: nums };
    }
    return { type: 'C', width: Math.min(254, Math.max(1, maxBytes)), decimals: 0 };
  }

  /** UTF-8 encode, cut to maxBytes without splitting a character. */
  function utf8Fit(str, maxBytes) {
    var b = enc.encode(str);
    if (b.length <= maxBytes) return b;
    var end = maxBytes;
    while (end > 0 && (b[end] & 0xC0) === 0x80) end--;
    return b.subarray(0, end);
  }

  /* ---------------------------------------------------------------- binary writers */

  function writeShpShx(points) {
    var n = points.length;
    var shpLen = 100 + n * 28, shxLen = 100 + n * 8;
    var shp = new Uint8Array(shpLen), shx = new Uint8Array(shxLen);
    var sv = new DataView(shp.buffer), xv = new DataView(shx.buffer);
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, i;
    for (i = 0; i < n; i++) {
      var p = points[i];
      if (p.lon < minX) minX = p.lon; if (p.lon > maxX) maxX = p.lon;
      if (p.lat < minY) minY = p.lat; if (p.lat > maxY) maxY = p.lat;
    }
    if (!n) { minX = minY = maxX = maxY = 0; }
    function header(dv, lengthBytes) {
      dv.setInt32(0, 9994, false);
      dv.setInt32(24, lengthBytes / 2, false);
      dv.setInt32(28, 1000, true);
      dv.setInt32(32, 1, true);
      dv.setFloat64(36, minX, true); dv.setFloat64(44, minY, true);
      dv.setFloat64(52, maxX, true); dv.setFloat64(60, maxY, true);
      // Z and M ranges stay 0
    }
    header(sv, shpLen); header(xv, shxLen);
    for (i = 0; i < n; i++) {
      var off = 100 + i * 28;
      sv.setInt32(off, i + 1, false);          // record number (1-based)
      sv.setInt32(off + 4, 10, false);         // content length in 16-bit words (20 bytes)
      sv.setInt32(off + 8, 1, true);           // shape type: Point
      sv.setFloat64(off + 12, points[i].lon, true);
      sv.setFloat64(off + 20, points[i].lat, true);
      xv.setInt32(100 + i * 8, off / 2, false); // offset in words
      xv.setInt32(104 + i * 8, 10, false);      // content length in words
    }
    return { shp: shp, shx: shx };
  }

  function writeDbf(columns, nRecords, date) {
    var nF = columns.length;
    var headerLen = 32 + nF * 32 + 1;
    var recLen = 1;
    columns.forEach(function (c) { recLen += c.width; });
    var out = new Uint8Array(headerLen + nRecords * recLen + 1);
    var dv = new DataView(out.buffer);
    var d = date || new Date();
    out[0] = 0x03;
    out[1] = d.getFullYear() - 1900; out[2] = d.getMonth() + 1; out[3] = d.getDate();
    dv.setUint32(4, nRecords, true);
    dv.setUint16(8, headerLen, true);
    dv.setUint16(10, recLen, true);
    var p = 32, c, r;
    for (c = 0; c < nF; c++) {
      var col = columns[c];
      for (var k = 0; k < col.dbf.length && k < 10; k++) out[p + k] = col.dbf.charCodeAt(k) & 0x7F;
      out[p + 11] = col.type.charCodeAt(0);
      out[p + 16] = col.width;
      out[p + 17] = col.decimals;
      p += 32;
    }
    out[p++] = 0x0D;
    for (r = 0; r < nRecords; r++) {
      out[p++] = 0x20;
      for (c = 0; c < nF; c++) {
        var cc = columns[c], w = cc.width, cell;
        if (cc.type === 'N') {
          var nv = cc.nums[r];
          var s = nv == null ? '' : nv.toFixed(cc.decimals);
          if (s.length > w) s = s.slice(0, w); // cannot happen: width was computed from the same values
          cell = enc.encode(('                    ' + s).slice(-w));
          if (nv == null) cell = new Uint8Array(w).fill(0x20);
        } else {
          var bytes = utf8Fit(textOf(cc.raw[r]), w);
          cell = new Uint8Array(w).fill(0x20);
          cell.set(bytes, 0);
        }
        out.set(cell, p);
        p += w;
      }
    }
    out[p] = 0x1A;
    return out;
  }

  /* ---------------------------------------------------------------- public API */

  function safeBase(name) {
    var s = String(name || 'layer').normalize ? String(name || 'layer').normalize('NFKD').replace(/[̀-ͯ]/g, '') : String(name || 'layer');
    s = s.replace(/[^A-Za-z0-9_\-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);
    return s || 'layer';
  }

  /**
   * features: [{ lon, lat, props: {key: value} }]. Features without finite coordinates are skipped.
   * opts: { name, fields?: [propKey,...] (order/selection), addXY?: bool, date?: Date, aliases?: {propKey: dbfName} }
   * Returns { name, files: [{name, data}], fields: [{dbf, source, type, width, decimals}], count, skipped }
   */
  function buildShapefile(features, opts) {
    opts = opts || {};
    var base = safeBase(opts.name);
    var pts = [], props = [], skipped = 0, i;
    for (i = 0; i < features.length; i++) {
      var f = features[i];
      if (!f || typeof f.lon !== 'number' || typeof f.lat !== 'number' || !isFinite(f.lon) || !isFinite(f.lat) || Math.abs(f.lon) > 180 || Math.abs(f.lat) > 90) { skipped++; continue; }
      pts.push({ lon: f.lon, lat: f.lat });
      props.push(f.props || {});
    }
    // attribute columns: explicit order, or union of keys in first-seen order
    var keys = opts.fields, seen = {};
    if (!keys) {
      keys = [];
      for (i = 0; i < props.length; i++) {
        var ks = Object.keys(props[i]);
        for (var j = 0; j < ks.length; j++) {
          if (ks[j].indexOf('__') === 0) continue;
          if (!seen[ks[j]]) { seen[ks[j]] = true; keys.push(ks[j]); }
        }
      }
    }
    var used = {}, columns = [], idx = 0;
    function addColumn(src, values) {
      var inf = inferColumn(values);
      var dbf = opts.aliases && opts.aliases[src] ? sanitizeFieldName(opts.aliases[src], used, idx) : sanitizeFieldName(src, used, idx);
      columns.push({ dbf: dbf, source: src, type: inf.type, width: inf.width, decimals: inf.decimals, nums: inf.nums, raw: values });
      idx++;
    }
    keys.forEach(function (k) { addColumn(k, props.map(function (p) { return p[k]; })); });
    if (opts.addXY) {
      addColumn('LON_DD', pts.map(function (p) { return Math.round(p.lon * 1e8) / 1e8; }));
      addColumn('LAT_DD', pts.map(function (p) { return Math.round(p.lat * 1e8) / 1e8; }));
    }
    if (!columns.length) addColumn('ID', pts.map(function (p, n) { return n + 1; }));
    if (columns.length > 255) columns.length = 255;

    var shpx = writeShpShx(pts);
    var dbf = writeDbf(columns, pts.length, opts.date);
    var files = [
      { name: base + '.shp', data: shpx.shp },
      { name: base + '.shx', data: shpx.shx },
      { name: base + '.dbf', data: dbf },
      { name: base + '.prj', data: enc.encode(PRJ_WGS84) },
      { name: base + '.cpg', data: enc.encode('UTF-8') }
    ];
    return {
      name: base, files: files, count: pts.length, skipped: skipped,
      fields: columns.map(function (c) { return { dbf: c.dbf, source: c.source, type: c.type, width: c.width, decimals: c.decimals }; })
    };
  }

  /** layers: [{name, features, opts?}] -> ZIP bytes with every shapefile plus a field-name map (CSV). */
  async function buildShapefileZip(layers, opts) {
    opts = opts || {};
    var entries = [], used = {}, map = [['shapefile', 'dbf_field', 'original_name', 'type', 'width', 'decimals']];
    var info = [];
    layers.forEach(function (layer) {
      var o = Object.assign({}, layer.opts || {}, { name: layer.name });
      var base = safeBase(layer.name), b2 = base, n = 2;
      while (used[b2.toLowerCase()]) b2 = base + '_' + (n++);
      used[b2.toLowerCase()] = true;
      o.name = b2;
      var res = buildShapefile(layer.features, o);
      info.push({ name: res.name, count: res.count, skipped: res.skipped, fields: res.fields });
      res.files.forEach(function (f) { entries.push(f); });
      res.fields.forEach(function (f) { map.push([res.name, f.dbf, f.source, f.type, f.width, f.decimals]); });
    });
    entries.push({ name: 'field_names.csv', data: csvlib.toCSV(map[0], map.slice(1)) });
    if (opts.readme) entries.push({ name: 'README.txt', data: opts.readme });
    var bytes = await zip.makeZip(entries, { compress: true });
    return { bytes: bytes, layers: info };
  }

  return {
    PRJ_WGS84: PRJ_WGS84, buildShapefile: buildShapefile, buildShapefileZip: buildShapefileZip,
    sanitizeFieldName: sanitizeFieldName, inferColumn: inferColumn, safeBase: safeBase, utf8Fit: utf8Fit
  };
});
