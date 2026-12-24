/* GNSS CORS SensorMap Tool Kit - find station-like records inside arbitrary payloads.
 *
 * Understands: plain JSON, ASP.NET {"d": ...} wrappers (including JSON-in-a-string), GeoJSON, Esri JSON
 * (FeatureSet / identify results), dictionaries keyed by station id, positional rows, XML / KML,
 * HTML tables, ASP.NET AJAX partial-postback responses, JSONP, and data literals inside inline scripts
 * (parsed with a small safe literal parser - nothing from the page is ever evaluated).
 *
 * Everything returns "datasets": { id, key, label, source, fields[], records[], geo{}, coordCount, hints{}, score }.
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module.exports;
  var util = isNode ? require('./util.js') : root.__ksa.util;
  var geo = isNode ? require('./geo.js') : root.__ksa.geo;
  var csvlib = isNode ? require('./csv.js') : root.__ksa.csv;
  var api = factory(util, geo, csvlib);
  if (isNode) module.exports = api;
  (root.__ksa = root.__ksa || {}).extract = api;
})(typeof self !== 'undefined' ? self : this, function (util, geo, csvlib) {
  'use strict';

  var MAX_RECORDS = 20000, MAX_FIELDS = 150, MAX_STR = 800;
  var normKey = util.normKey;

  /* ------------------------------------------------------------------ small helpers */

  function hash32(s) {
    var h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return ('00000000' + (h >>> 0).toString(16)).slice(-8);
  }
  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function isPrim(v) { return v == null || typeof v !== 'object'; }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }

  /** Endpoint identity: path plus the *names* of query parameters (values change between calls). */
  function urlKey(url) {
    try {
      var u = new URL(url, 'http://x.invalid/');
      var names = [];
      u.searchParams.forEach(function (v, k) { if (names.indexOf(k) < 0) names.push(k); });
      names.sort();
      return (u.origin === 'http://x.invalid' ? '' : u.origin) + u.pathname + (names.length ? '?' + names.join('&') : '');
    } catch (e) { return String(url || '').split('?')[0]; }
  }

  function stripGuards(t) {
    return t.replace(/^\)\]\}',?\s*/, '').replace(/^for\s*\(\s*;;\s*\)\s*;?\s*/, '').replace(/^while\s*\(\s*1\s*\)\s*;?\s*/, '');
  }
  /** JSON.parse that returns undefined instead of throwing; only attempts text that starts like JSON. */
  function tryJson(t) {
    if (typeof t !== 'string') return undefined;
    t = stripGuards(t.replace(/^﻿/, '').trim());
    var c = t.charCodeAt(0);
    if (c !== 123 && c !== 91 && c !== 34) return undefined;
    try { return JSON.parse(t); } catch (e) { return undefined; }
  }
  function unwrapString(s) {
    var t = typeof s === 'string' ? s.trim() : '';
    if (t.length > 1 && (t.charCodeAt(0) === 123 || t.charCodeAt(0) === 91)) {
      var v = tryJson(t);
      if (v !== undefined) return v;
    }
    return s;
  }

  /* ------------------------------------------------------------------ coordinate systems for GeoJSON / Esri */

  function wkidToCrs(wkid) {
    wkid = +wkid;
    if (!wkid) return null;
    if (wkid === 102100 || wkid === 102113 || wkid === 3857 || wkid === 3785 || wkid === 900913) return { type: 'merc' };
    if (wkid >= 32601 && wkid <= 32660) return { type: 'utm', zone: wkid - 32600, north: true };
    if (wkid >= 32701 && wkid <= 32760) return { type: 'utm', zone: wkid - 32700, north: false };
    if (wkid === 4326) return { type: 'wgs84' }; // geographic: degrees (datum differences are metres, not tracked)
    return null;
  }
  function wktToCrs(wkt) {
    if (typeof wkt !== 'string') return null;
    var m = /WGS[_ ]?(?:19)?84[_ ]UTM[_ ]Zone[_ ](\d{1,2})([NS])/i.exec(wkt);
    if (m) return { type: 'utm', zone: +m[1], north: m[2].toUpperCase() === 'N' };
    if (/^\s*GEOGCS/i.test(wkt) && /WGS[_ ]?84|WGS_1984/i.test(wkt)) return { type: 'wgs84' };
    if (/Web[_ ]Mercator|Pseudo[_ ]Mercator|3857/i.test(wkt)) return { type: 'merc' };
    return null;
  }
  function srToCrs(sr) {
    if (!sr || typeof sr !== 'object') return null;
    return wkidToCrs(sr.latestWkid || sr.wkid) || wktToCrs(sr.wkt);
  }
  function geojsonCrs(obj) {
    var name = obj && obj.crs && obj.crs.properties && obj.crs.properties.name;
    if (typeof name !== 'string') return { type: 'wgs84' };
    var m = /EPSG(?:::|:)(\d{4,6})/i.exec(name);
    if (m) return wkidToCrs(m[1]) || null;
    if (/CRS84/i.test(name)) return { type: 'wgs84' };
    return { type: 'wgs84' };
  }

  /** Put a point in WGS84 on a record (as __lon/__lat) or keep raw (__x/__y) when the CRS is unknown. */
  function stampPoint(rec, x, y, crs) {
    if (!isNum(x) || !isNum(y)) return;
    var ll = geo.convertXY(x, y, crs || { type: 'wgs84' });
    if (crs && ll && geo.isValidLonLat(ll.lon, ll.lat)) { rec.__lon = ll.lon; rec.__lat = ll.lat; return; }
    if (!crs) { rec.__x = x; rec.__y = y; }
  }

  /* ------------------------------------------------------------------ GeoJSON / Esri JSON */

  function isGeoJsonCollection(v) { return v.type === 'FeatureCollection' && Array.isArray(v.features); }
  function isGeoJsonFeature(v) { return v.type === 'Feature' && isObj(v.geometry || {}) && (v.properties === undefined || v.properties === null || isObj(v.properties)); }

  function recordsFromGeoJSON(fc) {
    var feats = isGeoJsonCollection(fc) ? fc.features : [fc];
    var crs = geojsonCrs(fc);
    var out = [];
    for (var i = 0; i < feats.length && out.length < MAX_RECORDS; i++) {
      var f = feats[i];
      if (!isObj(f)) continue;
      var base = {};
      if (isObj(f.properties)) Object.keys(f.properties).forEach(function (k) { base[k] = f.properties[k]; });
      if (f.id !== undefined && f.id !== null && base.id === undefined && base.ID === undefined) base.id = f.id;
      var g = f.geometry;
      if (g && g.type === 'Point' && Array.isArray(g.coordinates)) {
        var rec = Object.assign({}, base);
        stampPoint(rec, g.coordinates[0], g.coordinates[1], crs);
        out.push(rec);
      } else if (g && g.type === 'MultiPoint' && Array.isArray(g.coordinates)) {
        g.coordinates.forEach(function (c) { var r2 = Object.assign({}, base); stampPoint(r2, c[0], c[1], crs); out.push(r2); });
      } else {
        out.push(Object.assign({}, base)); // line/polygon or no geometry: keep the attributes
      }
    }
    return out;
  }

  function isEsriFeatureArray(arr) {
    return Array.isArray(arr) && arr.length && isObj(arr[0]) && isObj(arr[0].attributes);
  }
  function isEsriSet(v) {
    if (isEsriFeatureArray(v.features)) return true;
    if (isEsriFeatureArray(v.results)) return true;
    return false;
  }

  function recordsFromEsri(set) {
    var arr = isEsriFeatureArray(set.features) ? set.features : (isEsriFeatureArray(set.results) ? set.results : (Array.isArray(set) ? set : []));
    var topCrs = srToCrs(set.spatialReference);
    var dateFields = {};
    if (Array.isArray(set.fields)) set.fields.forEach(function (f) { if (f && f.type === 'esriFieldTypeDate') dateFields[f.name] = true; });
    var out = [];
    for (var i = 0; i < arr.length && out.length < MAX_RECORDS; i++) {
      var f = arr[i];
      if (!isObj(f)) continue;
      var rec = {};
      var at = isObj(f.attributes) ? f.attributes : {};
      Object.keys(at).forEach(function (k) {
        var v = at[k];
        if (dateFields[k] && isNum(v)) { try { v = new Date(v).toISOString(); } catch (e) { /* keep raw */ } }
        rec[k] = v;
      });
      var g = f.geometry;
      if (isObj(g)) {
        var crs = srToCrs(g.spatialReference) || topCrs || null;
        var x = g.x, y = g.y;
        if (!isNum(x) && Array.isArray(g.points) && g.points.length) { x = g.points[0][0]; y = g.points[0][1]; }
        if (isNum(x) && isNum(y)) {
          if (!crs && Math.abs(x) <= 180 && Math.abs(y) <= 90) crs = { type: 'wgs84' };
          stampPoint(rec, x, y, crs);
        }
      }
      out.push(rec);
    }
    return out;
  }

  /* ------------------------------------------------------------------ record-set discovery in parsed values */

  function classifyArray(arr) {
    var n = arr.length;
    if (!n) return null;
    var sample = Math.min(n, 50), objs = 0, rows = 0, keyTotal = 0, i;
    for (i = 0; i < sample; i++) {
      var e = arr[i];
      if (isObj(e)) { objs++; keyTotal += Object.keys(e).length; }
      else if (Array.isArray(e) && e.length >= 2 && e.every(isPrim)) rows++;
    }
    if (objs / sample >= 0.8 && keyTotal / Math.max(objs, 1) >= 2) return 'objects';
    if (rows / sample >= 0.8 && n >= 3) return 'rows';
    return null;
  }

  function dictOfRecords(v) {
    var keys = Object.keys(v);
    if (keys.length < 3) return null;
    var sample = keys.slice(0, 50), ok = 0, firstKeys = null, similar = 0;
    for (var i = 0; i < sample.length; i++) {
      var x = v[sample[i]];
      if (!isObj(x) || Object.keys(x).length < 2) continue;
      ok++;
      var ks = Object.keys(x);
      if (!firstKeys) { firstKeys = ks; similar++; continue; }
      var shared = ks.filter(function (k) { return firstKeys.indexOf(k) >= 0; }).length;
      if (shared / Math.max(ks.length, firstKeys.length) >= 0.5) similar++;
    }
    if (ok / sample.length < 0.8 || similar / Math.max(ok, 1) < 0.8) return null;
    return keys.slice(0, MAX_RECORDS).map(function (k) { return Object.assign({ _key: k }, v[k]); });
  }

  function recordsFromRows(rows) {
    var first = rows[0], hdr = null, body = rows;
    var isTxt = function (c) { return typeof c === 'string' && c.trim() !== '' && isNaN(+c); };
    var hasNum = function (c) { return typeof c === 'number' || (typeof c === 'string' && c.trim() !== '' && !isNaN(+c)); };
    if (first.every(isTxt) && rows.slice(1, 25).some(function (r) { return r.some(hasNum); })) {
      hdr = []; var seen = {};
      first.forEach(function (h, i) { var k = String(h).trim() || 'c' + (i + 1), b = k, n = 2; while (seen[k]) k = b + '_' + (n++); seen[k] = 1; hdr.push(k); });
      body = rows.slice(1);
    }
    var width = 0;
    body.forEach(function (r) { if (r.length > width) width = r.length; });
    return body.slice(0, MAX_RECORDS).map(function (r) {
      var o = Object.create(null);
      for (var i = 0; i < width; i++) o[hdr && hdr[i] ? hdr[i] : 'c' + (i + 1)] = r[i] == null ? null : r[i];
      return o;
    });
  }

  function looksLikeStationObject(v) {
    var keys = Object.keys(v), prim = 0, lat = false, lon = false, status = false, ident = false;
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i], nk = normKey(k);
      if (isPrim(v[k])) prim++;
      if (geo.isLatName(nk)) lat = true;
      if (geo.isLonName(nk)) lon = true;
      if (/status|state|latenc|delay|online|health|حالة/.test(nk)) status = true;
      if (/^(id|name|code|station|sensor|site|title|label)|(name|id|code)$/.test(nk)) ident = true;
    }
    if (prim < 3) return false;
    if (lat && lon) return true;
    return prim >= 4 && status && ident;
  }

  /** Walk a parsed value and collect arrays/dicts of records. Returns [{kind, path, records, fieldTypes?}] */
  function findRecordSets(value, opts) {
    opts = opts || {};
    var sets = [], nodes = 0, maxNodes = opts.maxNodes || 300000;
    var seen = typeof WeakSet !== 'undefined' ? new WeakSet() : null;

    function add(kind, path, records) {
      if (records && records.length) sets.push({ kind: kind, path: path, records: records });
    }
    function addObjectArray(arr, path) {
      var first = arr[0];
      if (isObj(first) && first.type === 'Feature' && 'geometry' in first) { add('geojson', path, recordsFromGeoJSON({ type: 'FeatureCollection', features: arr })); return; }
      if (isEsriFeatureArray(arr)) { add('esri', path, recordsFromEsri(arr)); return; }
      add('objects', path, arr.slice(0, MAX_RECORDS));
    }

    function walk(v, path, depth) {
      if (++nodes > maxNodes || depth > 9) return;
      if (typeof v === 'string') {
        if (v.length > 20 && depth < 7) {
          var u = unwrapString(v);
          if (u !== v) walk(u, path + '(json)', depth + 1);
        }
        return;
      }
      if (v === null || typeof v !== 'object') return;
      if (seen) { if (seen.has(v)) return; seen.add(v); }
      if (Array.isArray(v)) {
        var kind = classifyArray(v);
        if (kind === 'objects') { addObjectArray(v, path); return; }
        if (kind === 'rows') { add('rows', path, recordsFromRows(v)); return; }
        for (var i = 0; i < v.length && i < 300; i++) walk(v[i], path + '[' + i + ']', depth + 1);
        return;
      }
      if (isGeoJsonCollection(v)) { add('geojson', path, recordsFromGeoJSON(v)); return; }
      if (isGeoJsonFeature(v) && v.geometry) { add('geojson', path, recordsFromGeoJSON(v)); return; }
      if (isEsriSet(v)) { add('esri', path, recordsFromEsri(v)); return; }
      var dict = dictOfRecords(v);
      if (dict) { add('dict', path, dict); return; }
      var before = sets.length, keys = Object.keys(v);
      for (var k = 0; k < keys.length && k < 400; k++) walk(v[keys[k]], path ? path + '.' + keys[k] : keys[k], depth + 1);
      if (sets.length === before && looksLikeStationObject(v)) add('single', path, [v]);
    }
    walk(value, '', 0);
    return sets;
  }

  /* ------------------------------------------------------------------ records -> dataset */

  function fieldHints(fields) {
    var h = { status: false, latency: false, time: false, name: false, coords: false };
    for (var i = 0; i < fields.length; i++) {
      var f = fields[i], leaf = f.split(/[.\[]/).pop(), nk = normKey(leaf), full = normKey(f);
      if (/status|state|health|online|offline|active|alive|connect|condition|availab|حالة|الحالة|متصل|نشط/.test(nk)) h.status = true;
      if (/latenc|delay|lag|ping|rtt|dataage|تأخير|تاخير/.test(nk)) h.latency = true;
      if (/(last|update|updated|time|timestamp|date|seen|received|sync|epoch|آخر|وقت|تاريخ)/.test(nk)) h.time = true;
      if (/^(name|stationname|station|stationid|sensor|sensorname|site|sitename|siteid|id|code|title|label|mountpoint|fourcharid|اسم|الاسم|المحطة|رمز)$/.test(nk)) h.name = true;
      if (geo.isLatName(full) || geo.isLonName(full)) h.coords = true;
    }
    return h;
  }

  /** Apply a detected geo spec (by field NAME) to a flat record -> {lon, lat} | null */
  function recordLonLat(rec, g) {
    if (!g || !rec) return null;
    var lon, lat, ll;
    if (g.mode === 'deg') {
      lat = geo.parseCoordinate(rec[g.latField]); lon = geo.parseCoordinate(rec[g.lonField]);
      return geo.isValidLonLat(lon, lat) ? { lon: lon, lat: lat } : null;
    }
    if (g.mode === 'xy') {
      ll = geo.convertXY(geo.toNumber(rec[g.xField]), geo.toNumber(rec[g.yField]), g.crs);
      return ll && geo.isValidLonLat(ll.lon, ll.lat) ? ll : null;
    }
    if (g.mode === 'single') {
      ll = geo.parseLocationString(rec[g.singleField], g.order);
      return ll && geo.isValidLonLat(ll.lon, ll.lat) ? ll : null;
    }
    return null;
  }

  function detectGeo(fields, flat) {
    var sampleN = Math.min(flat.length, 400), i;
    var hasStamped = false;
    for (i = 0; i < sampleN; i++) if (isNum(flat[i].__lon) && isNum(flat[i].__lat)) { hasStamped = true; break; }
    if (hasStamped) return { mode: 'deg', latField: '__lat', lonField: '__lon', crs: { type: 'wgs84' }, confidence: 1, warnings: [], labelField: null };
    var rawXs = [], rawYs = [];
    for (i = 0; i < sampleN; i++) if (isNum(flat[i].__x) && isNum(flat[i].__y)) { rawXs.push(flat[i].__x); rawYs.push(flat[i].__y); }
    if (rawXs.length) {
      var gd = geo.guessCRSDetail(rawXs, rawYs);
      return { mode: 'xy', xField: '__x', yField: '__y', crs: gd.crs, confidence: 0.7, warnings: [geo.crsNote(gd, gd.crs) || 'Coordinate system of this source was not stated; guessed from the values.'], labelField: null };
    }
    var visible = fields.filter(function (f) { return f.indexOf('__') !== 0; });
    var rows = [];
    for (i = 0; i < sampleN; i++) rows.push(visible.map(function (f) { var v = flat[i][f]; return v == null ? '' : v; }));
    var spec = geo.detectColumns(visible, rows);
    if (!spec.mode) return { mode: null, confidence: 0, warnings: [], labelField: spec.label >= 0 ? visible[spec.label] : null };
    var g = { mode: spec.mode, confidence: spec.confidence, warnings: spec.warnings || [], crs: spec.crs || { type: 'wgs84' } };
    if (spec.mode === 'deg') { g.latField = visible[spec.lat]; g.lonField = visible[spec.lon]; }
    if (spec.mode === 'xy') { g.xField = visible[spec.x]; g.yField = visible[spec.y]; }
    if (spec.mode === 'single') { g.singleField = visible[spec.single]; }
    g.labelField = spec.label >= 0 ? visible[spec.label] : null;
    return g;
  }

  /**
   * raw: array of (possibly nested) objects. meta: {source,url,method,label,key,path,contentType,capturedAt,keepAll}
   * Returns a dataset or null (when the records are not interesting and meta.keepAll is not set).
   */
  function datasetFromRecords(raw, meta) {
    meta = meta || {};
    if (!raw || !raw.length) return null;
    if (raw[0]?.StationCode) {const unique=new Map();raw.forEach(r=>unique.set(String(r.StationCode),r));raw=Array.from(unique.values());}
    var n = Math.min(raw.length, MAX_RECORDS), flat = [], fields = [], fieldSet = Object.create(null), i, j;
    for (i = 0; i < n; i++) {
      var r = raw[i];
      if (!isObj(r)) continue;
      var f = util.flatten(r, { maxDepth: 3 });
      var keys = Object.keys(f);
      for (j = 0; j < keys.length; j++) {
        var k = keys[j];
        if(/password|passwd|token|cookie|authorization|credential|secret|sessionid|username|login/i.test(k)){delete f[k];continue;}
        if (!fieldSet[k]) {
          if (fields.length >= MAX_FIELDS) { delete f[k]; continue; }
          fieldSet[k] = true; fields.push(k);
        }
        var v = f[k];
        if (typeof v === 'string' && v.length > MAX_STR) f[k] = v.slice(0, MAX_STR) + '…';
        else if (typeof v === 'number' && !isFinite(v)) f[k] = null;
      }
      flat.push(f);
    }
    if (!flat.length) return null;
    // drop fields that are empty everywhere
    fields = fields.filter(function (fn) {
      for (var q = 0; q < flat.length; q++) { var x = flat[q][fn]; if (x !== null && x !== undefined && x !== '') return true; }
      return false;
    });
    if (fields.length < 2) return null;
    var g = detectGeo(fields, flat);
    var coordCount = 0;
    if (g.mode) for (i = 0; i < flat.length; i++) if (recordLonLat(flat[i], g)) coordCount++;
    var visible = fields.filter(function (fn) { return fn.indexOf('__') !== 0; });
    var hints = fieldHints(visible);
    hints.coords = coordCount > 0;
    var keep = !!meta.keepAll || coordCount > 0 || hints.status || hints.latency || (hints.time && hints.name);
    if (!keep) return null;
    var key = meta.key || ((meta.source || 'data') + ':' + urlKey(meta.url || '') + ':' + (meta.path || ''));
    var score = (coordCount ? 100 + Math.min(coordCount, 500) / 5 : 0) + (hints.status ? 20 : 0) + (hints.latency ? 20 : 0) + (hints.time ? 10 : 0) + (hints.name ? 10 : 0) + Math.min(flat.length, 300) / 10;
    return {
      id: hash32(key + '|' + visible.join(',')),
      key: key,
      label: meta.label || key,
      source: meta.source || 'data',
      url: (()=>{try{const u=new URL(meta.url);return u.origin+u.pathname;}catch{return '';}})(),
      method: meta.method || '',
      path: meta.path || '',
      kind: meta.kind || '',
      capturedAt: meta.capturedAt || Date.now(),
      count: flat.length,
      truncated: raw.length>n,
      fields: fields,
      records: flat,
      geo: g,
      coordCount: coordCount,
      hints: hints,
      score: Math.round(score * 10) / 10
    };
  }

  /* ------------------------------------------------------------------ entry points */

  function extractFromValue(value, meta) {
    meta = meta || {};
    var sets = findRecordSets(value);
    sets.sort(function (a, b) { return b.records.length - a.records.length; });
    var out = [];
    for (var i = 0; i < sets.length && out.length < 12; i++) {
      var s = sets[i];
      var base = meta.label || (meta.url ? (meta.method ? meta.method + ' ' : '') + urlKey(meta.url) : (meta.source || 'data'));
      var m = Object.assign({}, meta, { path: s.path, kind: s.kind, label: base + (s.path ? ': ' + s.path : '') });
      var ds = datasetFromRecords(s.records, m);
      if (ds) out.push(ds);
    }
    return out;
  }

  /** Parse a JavaScript *literal* (object/array/string/number/...) at src[start]. Never evaluates anything. */
  function parseLooseLiteral(src, start, limits) {
    limits = limits || {};
    var maxNodes = limits.maxNodes || 300000, nodes = 0;
    var n = Math.min(src.length, start + (limits.maxLen || 3000000));
    var i = start, FAIL = {};
    var NUM = /[-+]?(?:0[xX][0-9a-fA-F]+|(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/y;
    var IDENT = /[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*/y;

    function fail() { throw FAIL; }
    function skipWs() {
      for (;;) {
        var c = src.charCodeAt(i);
        if (c === 32 || c === 9 || c === 10 || c === 13 || c === 0xA0 || c === 0xFEFF || c === 0x2028 || c === 0x2029) { i++; continue; }
        if (c === 47) {
          var d = src.charCodeAt(i + 1);
          if (d === 47) { i += 2; while (i < n && src.charCodeAt(i) !== 10) i++; continue; }
          if (d === 42) { var e = src.indexOf('*/', i + 2); if (e < 0) fail(); i = e + 2; continue; }
        }
        return;
      }
    }
    function parseString(q) {
      var out = '';
      i++;
      for (;;) {
        if (i >= n) fail();
        var j = i;
        while (j < n) { var cc = src.charCodeAt(j); if (cc === q.charCodeAt(0) || cc === 92 || (cc === 10 && q !== '`') || (q === '`' && cc === 36 && src.charCodeAt(j + 1) === 123)) break; j++; }
        if (j >= n) fail();
        out += src.slice(i, j);
        var ch = src[j];
        if (ch === q) { i = j + 1; return out; }
        if (ch === '\n' || ch === '$') fail();
        // backslash escape
        var e = src[j + 1];
        i = j + 2;
        switch (e) {
          case 'n': out += '\n'; break; case 'r': out += '\r'; break; case 't': out += '\t'; break;
          case 'b': out += '\b'; break; case 'f': out += '\f'; break; case 'v': out += '\v'; break; case '0': out += '\0'; break;
          case 'x': { var hx = src.substr(i, 2); if (!/^[0-9a-fA-F]{2}$/.test(hx)) fail(); out += String.fromCharCode(parseInt(hx, 16)); i += 2; break; }
          case 'u': {
            if (src[i] === '{') { var cl = src.indexOf('}', i); if (cl < 0) fail(); out += String.fromCodePoint(parseInt(src.slice(i + 1, cl), 16)); i = cl + 1; }
            else { var h4 = src.substr(i, 4); if (!/^[0-9a-fA-F]{4}$/.test(h4)) fail(); out += String.fromCharCode(parseInt(h4, 16)); i += 4; }
            break;
          }
          case '\r': if (src[i] === '\n') i++; break;
          case '\n': break;
          default: out += e;
        }
      }
    }
    function parseNumber() {
      NUM.lastIndex = i;
      var m = NUM.exec(src);
      if (!m) fail();
      i += m[0].length;
      return /^[-+]?0[xX]/.test(m[0]) ? (m[0][0] === '-' ? -1 : 1) * parseInt(m[0].replace(/^[-+]/, ''), 16) : parseFloat(m[0]);
    }
    function parseArgs(depth) {
      var args = [];
      skipWs();
      if (src[i] !== '(') fail();
      i++;
      skipWs();
      if (src[i] === ')') { i++; return args; }
      for (;;) {
        args.push(parseValue(depth + 1));
        skipWs();
        if (src[i] === ',') { i++; skipWs(); if (src[i] === ')') { i++; return args; } continue; }
        if (src[i] === ')') { i++; return args; }
        fail();
      }
    }
    function parseObject(depth) {
      var o = Object.create(null);
      i++;
      for (;;) {
        skipWs();
        var c = src[i];
        if (c === '}') { i++; return o; }
        var key;
        if (c === '"' || c === "'") key = parseString(c);
        else if (c === '[' || c === undefined) fail();
        else if ((c >= '0' && c <= '9') || c === '-') { key = String(parseNumber()); }
        else { IDENT.lastIndex = i; var m = IDENT.exec(src); if (!m || m[0].indexOf('.') >= 0) fail(); key = m[0]; i += key.length; }
        skipWs();
        if (src[i] !== ':') fail();
        i++;
        o[key] = parseValue(depth + 1);
        skipWs();
        if (src[i] === ',') { i++; continue; }
        if (src[i] === '}') { i++; return o; }
        fail();
      }
    }
    function parseArray(depth) {
      var a = [];
      i++;
      for (;;) {
        skipWs();
        if (src[i] === ']') { i++; return a; }
        a.push(parseValue(depth + 1));
        skipWs();
        if (src[i] === ',') { i++; continue; }
        if (src[i] === ']') { i++; return a; }
        fail();
      }
    }
    function toDate(args) {
      var a = args[0];
      var t = typeof a === 'number' ? a : (typeof a === 'string' ? Date.parse(a) : NaN);
      return isFinite(t) ? new Date(t).toISOString() : null;
    }
    function parseValue(depth) {
      if (++nodes > maxNodes || depth > 14) fail();
      skipWs();
      if (i >= n) fail();
      var c = src[i];
      if (c === '{') return parseObject(depth);
      if (c === '[') return parseArray(depth);
      if (c === '"' || c === "'" || c === '`') return parseString(c);
      if (c === '-' || c === '+' || c === '.' || (c >= '0' && c <= '9')) return parseNumber();
      IDENT.lastIndex = i;
      var m = IDENT.exec(src);
      if (!m) fail();
      var word = m[0].replace(/\s+/g, ''), isNew = false;
      if (word === 'true') { i += m[0].length; return true; }
      if (word === 'false') { i += m[0].length; return false; }
      if (word === 'null' || word === 'undefined') { i += m[0].length; return null; }
      if (word === 'NaN') { i += m[0].length; return null; }
      if (word === 'Infinity') { i += m[0].length; return null; }
      if (word === 'new') {
        i += 3; isNew = true;
        skipWs();
        IDENT.lastIndex = i; m = IDENT.exec(src); if (!m) fail();
        word = m[0].replace(/\s+/g, '');
      }
      i += m[0].length;
      var args = parseArgs(depth);
      var lc = word.toLowerCase();
      if (/(^|\.)latlng$/.test(lc) && args.length >= 2 && typeof args[0] === 'number' && typeof args[1] === 'number') return { lat: args[0], lng: args[1] };
      if (/(^|\.)lonlat$/.test(lc) && args.length >= 2 && typeof args[0] === 'number' && typeof args[1] === 'number') return { lon: args[0], lat: args[1] };
      if (lc === 'date' && isNew) return toDate(args);
      if (lc === 'parsefloat' || lc === 'number' || lc === 'window.parsefloat') { var x = parseFloat(args[0]); return isFinite(x) ? x : null; }
      if (lc === 'parseint') { var y = parseInt(args[0], args[1] || 10); return isFinite(y) ? y : null; }
      if (lc === 'string') return args[0] == null ? '' : String(args[0]);
      return fail();
    }

    try {
      var value = parseValue(0);
      return { value: value, end: i };
    } catch (e) {
      if (e === FAIL) return null;
      return null; // RangeError etc.
    }
  }

  var LITERAL_START_SRC = '(?:\\b(?:var|let|const)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*|([A-Za-z_$][\\w$.]*)\\s*[=:]\\s*|\\(\\s*|\\breturn\\s+|,\\s*)(?=[\\[{])';
  var JSON_PARSE_SRC = 'JSON\\s*\\.\\s*parse\\s*\\(\\s*(?=[\'"`])';

  /** Find data literals inside script source and turn them into datasets. */
  function extractFromScriptText(text, meta) {
    meta = meta || {};
    var out = [], t0 = Date.now(), budget = meta.budgetMs || 250;
    if (typeof text !== 'string' || text.length < 80) return out;
    var m, skipUntil = 0;
    var JSON_PARSE_CALL = new RegExp(JSON_PARSE_SRC, 'g'), LITERAL_START = new RegExp(LITERAL_START_SRC, 'g');

    while ((m = JSON_PARSE_CALL.exec(text))) {
      if (Date.now() - t0 > budget) return out;
      var lit = parseLooseLiteral(text, m.index + m[0].length);
      if (lit && typeof lit.value === 'string') {
        var pv = tryJson(lit.value);
        if (pv !== undefined) {
          out = out.concat(extractFromValue(pv, Object.assign({}, meta, { label: (meta.label || 'script') + ': JSON.parse' })));
          JSON_PARSE_CALL.lastIndex = lit.end;
        }
      }
    }

    while ((m = LITERAL_START.exec(text))) {
      if (Date.now() - t0 > budget) break;
      var pos = m.index + m[0].length;
      if (pos < skipUntil) continue;
      var r = parseLooseLiteral(text, pos);
      if (!r) continue;
      skipUntil = r.end;
      if (r.end - pos < 80) continue;
      var name = m[1] || m[2] || '';
      var ds = extractFromValue(r.value, Object.assign({}, meta, { label: (meta.label || 'inline script') + (name ? ': ' + name : '') }));
      out = out.concat(ds);
    }
    return out;
  }

  /** ASP.NET AJAX partial-postback body: "len|type|id|content|..." */
  function parseMsAjax(text) {
    var segs = [], i = 0, n = text.length;
    while (i < n) {
      var p1 = text.indexOf('|', i);
      if (p1 < 0) break;
      var lenStr = text.slice(i, p1);
      if (!/^\d+$/.test(lenStr)) return segs.length ? segs : null;
      var len = +lenStr;
      var p2 = text.indexOf('|', p1 + 1); if (p2 < 0) break;
      var p3 = text.indexOf('|', p2 + 1); if (p3 < 0) break;
      var start = p3 + 1, end = start + len;
      if (end > n || text[end] !== '|') return segs.length ? segs : null;
      segs.push({ type: text.slice(p1 + 1, p2), id: text.slice(p2 + 1, p3), content: text.slice(start, end) });
      i = end + 1;
    }
    return segs;
  }
  function extractFromMsAjax(text, meta) {
    var segs = parseMsAjax(text) || [], out = [];
    segs.forEach(function (s) {
      var m = Object.assign({}, meta, { label: (meta.label || 'ajax') + ': ' + s.type + (s.id ? ' ' + s.id : '') });
      if (/^updatePanel$/i.test(s.type)) out = out.concat(extractFromHtmlString(s.content, m));
      else if (/script/i.test(s.type)) out = out.concat(extractFromScriptText(s.content, m));
      else if (/^hiddenField$/i.test(s.type)) { var v = tryJson(s.content); if (v !== undefined) out = out.concat(extractFromValue(v, m)); }
    });
    return out;
  }

  /* ------------------------------------------------------------------ HTML / XML (DOM based, browser only) */

  function cellText(cell) {
    var t = (cell.textContent || '').replace(/\s+/g, ' ').trim();
    if (t) return t;
    var img = cell.querySelector && cell.querySelector('img');
    if (img) {
      var alt = img.getAttribute('alt') || img.getAttribute('title');
      if (alt) return alt.trim();
      var src = img.getAttribute('src') || '';
      var file = src.split('?')[0].split('/').pop();
      if (file) return file;
    }
    var el = cell.querySelector && cell.querySelector('[title],[class]');
    if (el) return (el.getAttribute('title') || el.getAttribute('class') || '').trim();
    return '';
  }

  /** Turn <table> elements of a Document/Element into datasets. */
  function extractTables(doc, meta) {
    meta = meta || {};
    var out = [];
    if (!doc || !doc.querySelectorAll) return out;
    var tables = doc.querySelectorAll('table');
    for (var t = 0; t < tables.length && out.length < 25; t++) {
      var tb = tables[t];
      if (tb.querySelector('table')) continue; // layout table
      var rows = Array.prototype.slice.call(tb.rows || []);
      if (rows.length < 2) continue;
      var hIdx = -1;
      for (var r = 0; r < Math.min(rows.length, 4); r++) if (rows[r].querySelector('th')) { hIdx = r; break; }
      if (hIdx < 0) hIdx = 0;
      var hdrCells = Array.prototype.slice.call(rows[hIdx].cells), headers = [], seen = {};
      if (hdrCells.length < 2) continue;
      hdrCells.forEach(function (c, i) {
        var h = cellText(c) || 'Column ' + (i + 1), b = h, k = 2;
        while (seen[h.toLowerCase()]) h = b + '_' + (k++);
        seen[h.toLowerCase()] = 1; headers.push(h);
      });
      var recs = [];
      for (var q = hIdx + 1; q < rows.length && recs.length < MAX_RECORDS; q++) {
        var cells = Array.prototype.slice.call(rows[q].cells);
        if (cells.length < Math.max(2, Math.ceil(headers.length * 0.6))) continue; // pager / footer rows
        var o = Object.create(null);
        for (var c = 0; c < headers.length; c++) o[headers[c]] = cells[c] ? cellText(cells[c]) : '';
        recs.push(o);
      }
      if (recs.length < 1) continue;
      var cap = tb.querySelector('caption');
      var name = (cap && cap.textContent.trim()) || tb.id || tb.getAttribute('summary') || (tb.className ? String(tb.className).split(/\s+/)[0] : '') || 'table ' + (t + 1);
      var ds = datasetFromRecords(recs, Object.assign({}, meta, { source: meta.source || 'dom-table', label: 'Table: ' + name, key: (meta.keyPrefix || 'dom') + ':table:' + name, path: name, kind: 'table' }));
      if (ds) out.push(ds);
    }
    return out;
  }

  function extractFromDocument(doc, meta, opts) {
    meta = meta || {}; opts = opts || {};
    var out = extractTables(doc, meta), i;
    if (!doc || !doc.querySelectorAll) return out;
    var inputs = doc.querySelectorAll('input[type=hidden],textarea');
    for (i = 0; i < inputs.length; i++) {
      var val = inputs[i].value;
      if (typeof val === 'string' && val.length > 40 && (val[0] === '[' || val[0] === '{')) {
        var pv = tryJson(val);
        if (pv !== undefined) out = out.concat(extractFromValue(pv, Object.assign({}, meta, { source: 'dom-input', label: 'Hidden field: ' + (inputs[i].id || inputs[i].name || 'input') })));
      }
    }
    var dataEls = doc.querySelectorAll('[data-lat],[data-latitude],[data-lng],[data-lon],[data-longitude]');
    if (dataEls.length >= 2) {
      var recs = [];
      for (i = 0; i < dataEls.length && recs.length < MAX_RECORDS; i++) {
        var el = dataEls[i], o = {};
        for (var a = 0; a < el.attributes.length; a++) {
          var at = el.attributes[a];
          if (/^data-/.test(at.name)) o[at.name.slice(5)] = at.value;
        }
        if (el.id) o.id = el.id;
        var txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
        if (txt && txt.length < 120) o.text = txt;
        recs.push(o);
      }
      var ds = datasetFromRecords(recs, Object.assign({}, meta, { source: 'dom-attrs', label: 'Elements with data-lat/lng', key: 'dom:data-attrs', path: 'data-*', kind: 'attrs' }));
      if (ds) out.push(ds);
    }
    if (opts.scripts !== false) {
      var scripts = doc.querySelectorAll('script:not([src])');
      for (i = 0; i < scripts.length; i++) {
        if (opts.skipScript && opts.skipScript(scripts[i])) continue;
        out = out.concat(extractFromScriptText(scripts[i].textContent || '', Object.assign({}, meta, { source: meta.source || 'script', label: (meta.label || 'inline script') })));
      }
    }
    return out;
  }

  function extractFromHtmlString(html, meta) {
    if (typeof DOMParser === 'undefined') return [];
    var doc;
    try { doc = new DOMParser().parseFromString(html, 'text/html'); } catch (e) { return []; }
    return extractFromDocument(doc, meta);
  }

  function xmlRecord(el, depth) {
    var o = Object.create(null), a, c;
    for (a = 0; a < el.attributes.length; a++) o[el.attributes[a].name] = el.attributes[a].value;
    var kids = el.children || [];
    for (c = 0; c < kids.length; c++) {
      var k = kids[c], name = k.localName;
      if (k.children && k.children.length && depth < 2) { var sub = xmlRecord(k, depth + 1); Object.keys(sub).forEach(function (sk) { o[name + '.' + sk] = sub[sk]; }); }
      else if (k.attributes && k.attributes.length && !(k.children && k.children.length)) {
        o[name] = (k.textContent || '').trim();
        for (a = 0; a < k.attributes.length; a++) o[name + '.' + k.attributes[a].name] = k.attributes[a].value;
      } else o[name] = (k.textContent || '').trim();
    }
    return o;
  }

  function extractFromKml(doc, meta) {
    var marks = doc.getElementsByTagName('Placemark'), recs = [];
    for (var i = 0; i < marks.length && recs.length < MAX_RECORDS; i++) {
      var pm = marks[i], rec = {};
      var nm = pm.getElementsByTagName('name')[0];
      if (nm) rec.name = nm.textContent.trim();
      var ds = pm.getElementsByTagName('description')[0];
      if (ds) { var pairs = util.htmlToPairs(ds.textContent || ''); pairs.forEach(function (p) { rec[p[0]] = p[1]; }); if (!pairs.length) rec.description = ds.textContent.trim(); }
      var data = pm.getElementsByTagName('Data');
      for (var d = 0; d < data.length; d++) { var vv = data[d].getElementsByTagName('value')[0]; rec[data[d].getAttribute('name')] = vv ? vv.textContent.trim() : ''; }
      var sd = pm.getElementsByTagName('SimpleData');
      for (var s = 0; s < sd.length; s++) rec[sd[s].getAttribute('name')] = sd[s].textContent.trim();
      var co = pm.getElementsByTagName('coordinates')[0];
      if (co) { var parts = co.textContent.trim().split(/[\s,]+/).map(parseFloat); if (parts.length >= 2) stampPoint(rec, parts[0], parts[1], { type: 'wgs84' }); }
      recs.push(rec);
    }
    var out = [];
    var dset = datasetFromRecords(recs, Object.assign({}, meta, { label: (meta.label || 'KML') + ': Placemark', path: 'Placemark', kind: 'kml' }));
    if (dset) out.push(dset);
    return out;
  }

  function extractFromXml(text, meta) {
    if (typeof DOMParser === 'undefined') return [];
    var doc;
    try { doc = new DOMParser().parseFromString(text, 'application/xml'); } catch (e) { return []; }
    if (!doc || !doc.documentElement || doc.getElementsByTagName('parsererror').length) return [];
    var rootEl = doc.documentElement;
    if (rootEl.localName.toLowerCase() === 'kml') return extractFromKml(doc, meta);
    if (!rootEl.children.length && rootEl.textContent) { // ASMX string result: <string>{json}</string>
      var inner = rootEl.textContent;
      var jv = tryJson(inner);
      return jv !== undefined ? extractFromValue(jv, meta) : [];
    }
    // groups of repeated sibling elements
    var groups = [];
    (function scan(el, depth) {
      if (depth > 6) return;
      var counts = Object.create(null), byName = Object.create(null);
      for (var c = 0; c < el.children.length; c++) { var k = el.children[c], nm = k.localName; counts[nm] = (counts[nm] || 0) + 1; (byName[nm] = byName[nm] || []).push(k); }
      Object.keys(counts).forEach(function (nm) {
        var list = byName[nm];
        if (list.length >= 2 && (list[0].children.length || list[0].attributes.length)) groups.push({ name: nm, list: list });
        else if (list.length === 1 && list[0].children.length) scan(list[0], depth + 1);
      });
      if (!groups.length) for (var c2 = 0; c2 < el.children.length; c2++) scan(el.children[c2], depth + 1);
    })(rootEl, 0);
    var out = [];
    groups.sort(function (a, b) { return b.list.length - a.list.length; });
    groups.slice(0, 4).forEach(function (g) {
      var recs = g.list.slice(0, MAX_RECORDS).map(function (e) { return xmlRecord(e, 0); });
      var ds = datasetFromRecords(recs, Object.assign({}, meta, { label: (meta.label || 'XML') + ': ' + g.name, path: g.name, kind: 'xml' }));
      if (ds) out.push(ds);
    });
    return out;
  }

  /* ------------------------------------------------------------------ the one function the page-side code calls */

  /** Any response body / string captured from the page -> datasets. */
  function extractFromText(text, meta) {
    meta = meta || {};
    if (typeof text !== 'string' || text.length < 2) return [];
    var t = text.replace(/^﻿/, '').trim();
    if (t.length < 2) return [];
    var ct = String(meta.contentType || '').toLowerCase();
    var v = tryJson(t);
    if (v !== undefined) return extractFromValue(v, meta);
    if (/^\d+\|[A-Za-z#]*\|[^|]*\|/.test(t)) return extractFromMsAjax(t, meta);
    var c = t.charCodeAt(0);
    if (c === 60) {
      var isHtml = /html/.test(ct) || /^<!doctype html|^<html[\s>]/i.test(t) || (!/xml/.test(ct) && !/^<\?xml/i.test(t) && /<(table|div|span|body|input|script)[\s>]/i.test(t.slice(0, 2000)));
      return isHtml ? extractFromHtmlString(t, meta) : extractFromXml(t, meta);
    }
    var jp = /^[\w$.]+\s*\(\s*([\[{][\s\S]*[\]}])\s*\)\s*;?\s*$/.exec(t);
    if (jp) { var jv = tryJson(jp[1]); if (jv !== undefined) return extractFromValue(jv, meta); }
    if (/csv|tab-separated/.test(ct) || (/\n/.test(t) && /^[^\n]*[,;\t][^\n]*\n[^\n]*[,;\t]/.test(t) && !/[{};]\s*$/.test(t.split('\n')[0]) && /csv|text\/plain/.test(ct))) {
      try {
        var tab = csvlib.toTable(csvlib.parseCSV(t).rows);
        if (tab.rows.length) {
          var recs = tab.rows.map(function (row) { var o = Object.create(null); tab.headers.forEach(function (h, i) { o[h] = row[i]; }); return o; });
          var d = datasetFromRecords(recs, Object.assign({}, meta, { kind: 'csv' }));
          return d ? [d] : [];
        }
      } catch (e) { /* not csv */ }
    }
    if (/javascript|ecmascript/.test(ct) || /[=;{}]/.test(t.slice(0, 300))) return extractFromScriptText(t, meta);
    return [];
  }

  return {
    hash32: hash32, urlKey: urlKey, tryJson: tryJson,
    extractFromText: extractFromText, extractFromValue: extractFromValue, extractFromScriptText: extractFromScriptText,
    extractFromDocument: extractFromDocument, extractTables: extractTables, extractFromHtmlString: extractFromHtmlString,
    extractFromXml: extractFromXml, extractFromMsAjax: extractFromMsAjax, parseMsAjax: parseMsAjax,
    parseLooseLiteral: parseLooseLiteral, findRecordSets: findRecordSets, datasetFromRecords: datasetFromRecords,
    recordLonLat: recordLonLat, recordsFromGeoJSON: recordsFromGeoJSON, recordsFromEsri: recordsFromEsri,
    wkidToCrs: wkidToCrs, fieldHints: fieldHints, MAX_RECORDS: MAX_RECORDS
  };
});
