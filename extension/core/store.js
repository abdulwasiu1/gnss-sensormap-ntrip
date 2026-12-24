/* GNSS CORS SensorMap Tool Kit - registry of captured datasets and the station table built from them.
 * Pure functions: the service worker, popup and viewer all use the same code.
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module.exports;
  var util = isNode ? require('./util.js') : root.__ksa.util;
  var geo = isNode ? require('./geo.js') : root.__ksa.geo;
  var extract = isNode ? require('./extract.js') : root.__ksa.extract;
  var health = isNode ? require('./health.js') : root.__ksa.health;
  var api = factory(util, geo, extract, health);
  if (isNode) module.exports = api;
  (root.__ksa = root.__ksa || {}).store = api;
})(typeof self !== 'undefined' ? self : this, function (util, geo, extract, health) {
  'use strict';

  var MAX_DATASETS = 128, MAX_STORED_RECORDS = 5000;
  var SCAN_SOURCES = { globals: 1, 'dom-table': 1, 'dom-input': 1, 'dom-attrs': 1, script: 1, leaflet: 1, openlayers: 1, esri: 1 };

  function newRegistry() { return { v: 1, datasets: {}, updatedAt: 0, skipped: [] }; }

  function contentHash(ds) {
    var h = 0x811c9dc5, recs = ds.records, n = Math.min(recs.length, 5000);
    for (var i = 0; i < n; i++) {
      var s = JSON.stringify(recs[i]);
      for (var j = 0; j < s.length; j++) { h ^= s.charCodeAt(j); h = Math.imul(h, 0x01000193) >>> 0; }
    }
    return (h >>> 0).toString(16) + ':' + recs.length;
  }

  function fieldOverlap(a, b) {
    if (!a.length || !b.length) return 0;
    var set = Object.create(null), shared = 0;
    a.forEach(function (f) { set[f] = 1; });
    b.forEach(function (f) { if (set[f]) shared++; });
    return shared / Math.max(a.length, b.length);
  }

  function identityField(ds) {
    if (ds.idField === undefined) {
      var s = health.suggestFields(ds.fields, ds.records, 'Asia/Riyadh');
      ds.idField = s.id || null;
    }
    return ds.idField;
  }
  function keyOf(v) { return v == null || v === '' ? '' : String(v).trim().toLowerCase(); }

  /**
   * Merge freshly extracted datasets into the registry (mutates and returns it).
   * Same endpoint + same fields:
   *   - a full refresh (at least half as many records) replaces the old copy;
   *   - a small response (one station's details, a page) is upserted by its id field;
   * scan-based sources (globals, DOM) keep the old capture time while the content is unchanged,
   * because re-reading old data from memory is not a fresh snapshot.
   */
  function mergeIncoming(reg, incoming, now) {
    now = now || Date.now();
    var changed = false;
    // Remove old scanner captures of map controls/tiles. They are UI objects,
    // not stations, even when their pixel positions look like coordinates.
    Object.keys(reg.datasets).forEach(function (key) {
      if (mapInternals(reg.datasets[key])) { delete reg.datasets[key]; changed = true; }
    });
    incoming.forEach(function (ds) {
      if (!ds || !ds.key || !ds.records || !ds.records.length || mapInternals(ds)) return;
      if (ds.records.length > MAX_STORED_RECORDS) { ds.records = ds.records.slice(0, MAX_STORED_RECORDS); ds.count = ds.records.length; ds.truncated = true; }
      ds.capturedAt = ds.capturedAt || now;
      ds.contentHash = contentHash(ds);
      var old = reg.datasets[ds.key];
      if (!old) { reg.datasets[ds.key] = ds; changed = true; return; }
      if (fieldOverlap(old.fields, ds.fields) < 0.8) { reg.datasets[ds.key] = ds; changed = true; return; }
      var scanSource = !!SCAN_SOURCES[ds.source];
      if (/StationMarkerList/.test(ds.path || '') || ds.count >= Math.ceil(old.count * 0.5) || !identityField(ds)) {
        if (old.contentHash === ds.contentHash && !old.partialMerge && Boolean(old.truncated) === Boolean(ds.truncated)) {
          if (!scanSource && ds.capturedAt > old.capturedAt) { old.capturedAt = ds.capturedAt; changed = true; }
          return;
        }
        reg.datasets[ds.key] = ds; changed = true; return;
      }
      // Upserts mix the latest response with older retained rows.
      old.partialMerge = true;
      // partial response: upsert by identity
      var idf = identityField(old) || identityField(ds), index = Object.create(null);
      old.records.forEach(function (r, i) { var k = keyOf(r[idf]); if (k) index[k] = i; });
      ds.records.forEach(function (r) {
        var k = keyOf(r[idf]);
        if (k && k in index) old.records[index[k]] = r; else { old.records.push(r); if (k) index[k] = old.records.length - 1; }
      });
      var fset = Object.create(null);
      old.fields.forEach(function (f) { fset[f] = 1; });
      ds.fields.forEach(function (f) { if (!fset[f]) old.fields.push(f); });
      old.count = old.records.length;
      old.lastPartialAt = ds.capturedAt;
      old.coordCount = ds.coordCount ? Math.max(old.coordCount, old.records.filter(function (r) { return extract.recordLonLat(r, old.geo); }).length) : old.coordCount;
      old.contentHash = contentHash(old);
      changed = true;
    });
    // keep the registry bounded
    var keys = Object.keys(reg.datasets);
    if (keys.length > MAX_DATASETS) {
      keys.sort(function (a, b) {
        var A = reg.datasets[a], B = reg.datasets[b];
        return primaryRank(B) - primaryRank(A);
      });
      keys.slice(MAX_DATASETS).forEach(function (k) { delete reg.datasets[k]; });
      changed = true;
    }
    if (changed) reg.updatedAt = now;
    return reg;
  }

  function listDatasets(reg) {
    return Object.keys(reg.datasets).map(function (k) { return reg.datasets[k]; }).sort(function (a, b) { return b.score - a.score || b.capturedAt - a.capturedAt; });
  }

  /* ------------------------------------------------------------------ primary dataset */

  function mapInternals(ds) {
    return ds.source === 'globals' && /(?:^|[.\[])\b(?:controls|handlers|events|grid|baseLayer|layers)\b/i.test(ds.path || '');
  }

  function canonicalStations(ds) {
    return /StationMarkerList/i.test(ds.path || '') ||
      (ds.fields || []).some(function (f) { return /^HealthInfoObject\.SensorHealth\.Health$/i.test(f); });
  }

  function primaryRank(ds) {
    var h = ds.hints || {};
    return (canonicalStations(ds) ? 10000 : 0) + Math.min(ds.coordCount || 0, 3000) + (h.status ? 60 : 0) + (h.latency ? 60 : 0) + (h.time ? 30 : 0) + (h.name ? 20 : 0) + (ds.coordCount >= ds.count * 0.8 ? 25 : 0) + (ds.capturedAt || 0) / 1e13;
  }
  function pickPrimary(reg, config) {
    config = config || {};
    if (config.primaryKey && reg.datasets[config.primaryKey] && (!config.network || reg.datasets[config.primaryKey].network === config.network)) return reg.datasets[config.primaryKey];
    var best = null, bestRank = -1;
    listDatasets(reg).forEach(function (ds) {
      if (mapInternals(ds) || !ds.coordCount || (config.network && ds.network !== config.network)) return;
      var r = primaryRank(ds);
      if (r > bestRank) { best = ds; bestRank = r; }
    });
    return best;
  }

  /* ------------------------------------------------------------------ joining health data from other datasets */

  function normJoin(v) { return keyOf(v).replace(/[^a-z0-9؀-ۿ]+/g, ''); }

  function keyCandidates(ds) {
    var out = [], n = Math.min(ds.records.length, 500);
    var sugg = health.suggestFields(ds.fields, ds.records, 'Asia/Riyadh');
    ds.fields.forEach(function (f) {
      if (f.indexOf('__') === 0) return;
      var seen = Object.create(null), nonEmpty = 0, distinct = 0;
      for (var i = 0; i < n; i++) {
        var k = normJoin(ds.records[i][f]);
        if (!k) continue;
        nonEmpty++;
        if (!seen[k]) { seen[k] = 1; distinct++; }
      }
      if (nonEmpty < Math.min(2, ds.records.length) || distinct / nonEmpty < 0.8) return;
      var pri = (f === sugg.id ? 3 : 0) + (f === sugg.name ? 2 : 0);
      out.push({ field: f, priority: pri, values: seen, distinct: distinct });
    });
    return out;
  }

  function bestJoin(primary, other) {
    var pc = keyCandidates(primary), oc = keyCandidates(other), best = null;
    pc.forEach(function (p) {
      oc.forEach(function (o) {
        var matched = 0;
        for (var k in o.values) if (p.values[k]) matched++;
        var denom = Math.min(p.distinct, o.distinct), score = denom ? matched / denom : 0;
        var min = Math.min(primary.records.length, other.records.length) <= 2 ? 1 : 2;
        if (matched < min || score < 0.5) return;
        var rank = score * 100 + p.priority + o.priority + matched / 1000;
        if (!best || rank > best.rank) best = { primaryKey: p.field, otherKey: o.field, matched: matched, score: score, rank: rank };
      });
    });
    return best;
  }

  function providesNewHints(primary, other) {
    var a = primary.hints || {}, b = other.hints || {};
    return !!((b.status && !a.status) || (b.latency && !a.latency) || (b.time && !a.time));
  }

  /** Candidate joins for every dataset that could add health fields. config.joins can force/disable/retarget them. */
  function planJoins(reg, primary, config) {
    var plans = [];
    if (!primary) return plans;
    var overrides = (config && config.joins) || {};
    listDatasets(reg).forEach(function (ds) {
      if (ds.key === primary.key || ds.records.length < 2 || ds.network !== primary.network) return;
      var ov = overrides[ds.key] || {};
      var auto = bestJoin(primary, ds);
      var chosen = auto;
      if (ov.primaryKey && ov.otherKey) {
        // forced key pair
        var m = 0, set = Object.create(null);
        primary.records.forEach(function (r) { var k = normJoin(r[ov.primaryKey]); if (k) set[k] = 1; });
        ds.records.forEach(function (r) { var k = normJoin(r[ov.otherKey]); if (k && set[k]) m++; });
        chosen = { primaryKey: ov.primaryKey, otherKey: ov.otherKey, matched: m, score: m / Math.max(1, Math.min(ds.records.length, primary.records.length)) };
      }
      if (!chosen) return;
      var enabled = ov.enabled !== undefined ? !!ov.enabled : (auto ? providesNewHints(primary, ds) : false);
      plans.push({ key: ds.key, label: ds.label, primaryKey: chosen.primaryKey, otherKey: chosen.otherKey, matched: chosen.matched, total: ds.records.length, score: chosen.score, enabled: enabled, auto: ov.enabled === undefined, dataset: ds });
    });
    return plans;
  }

  /* ------------------------------------------------------------------ the station table */

  function visibleFields(ds) { return ds.fields.filter(function (f) { return f.indexOf('__') !== 0; }); }

  /**
   * Returns { primary, geo, joins, fields, rows:[{rec, lon, lat, hasCoords, srcIndex}], noCoords, capturedAt }
   * rec is a flat object of the primary record plus the joined fields.
   */
  function buildStations(reg, config) {
    config = config || {};
    var primary = pickPrimary(reg, config);
    if (!primary) return { primary: null, geo: null, joins: [], fields: [], rows: [], noCoords: 0, capturedAt: 0 };
    var g = (config.geoOverride && config.geoOverride[primary.key]) || primary.geo;
    var plans = planJoins(reg, primary, config);
    var fields = visibleFields(primary), used = Object.create(null);
    fields.forEach(function (f) { used[f] = 1; });
    var applied = [];
    plans.forEach(function (p) {
      if (!p.enabled) return;
      var index = Object.create(null);
      p.dataset.records.forEach(function (r) { var k = normJoin(r[p.otherKey]); if (k) index[k] = r; });
      var map = {};
      visibleFields(p.dataset).forEach(function (f) {
        if (f === p.otherKey) return;
        var name = f, n = 2;
        while (used[name]) name = f + ' (' + (n++) + ')';
        used[name] = 1; map[f] = name; fields.push(name);
      });
      applied.push({ plan: p, index: index, map: map });
    });
    var rows = [], noCoords = 0, capturedAt = primary.capturedAt;
    // Retain the oldest input time when a join contributes health evidence.
    var partial = Boolean(primary.partialMerge || primary.truncated);
    applied.forEach(function (join) {
      var dataset = join.plan.dataset;
      if (dataset.hints && (dataset.hints.status || dataset.hints.latency || dataset.hints.time)) {
        partial = partial || Boolean(dataset.partialMerge || dataset.truncated);
        capturedAt = Math.min(capturedAt || 0, dataset.capturedAt || 0);
      }
    });
    primary.records.forEach(function (r, i) {
      var rec = {};
      Object.keys(r).forEach(function (k) { rec[k] = r[k]; });
      applied.forEach(function (a) {
        var k = normJoin(r[a.plan.primaryKey]);
        var other = k ? a.index[k] : null;
        if (other) Object.keys(a.map).forEach(function (f) { rec[a.map[f]] = other[f]; });
      });
      var ll = extract.recordLonLat(r, g);
      if (!ll) noCoords++;
      rows.push({ rec: rec, lon: ll ? ll.lon : null, lat: ll ? ll.lat : null, hasCoords: !!ll, srcIndex: i });
    });
    return { primary: primary, geo: g, joins: plans, fields: fields, rows: rows, noCoords: noCoords, partial: partial, capturedAt: capturedAt };
  }

  function classifyStations(table, config) {
    var records = table.rows.map(function (r) { return r.rec; });
    return health.classify(records, (config && config.health) || {}, { now: table.capturedAt || Date.now(), fields: table.fields });
  }

  /** Display name of a station row. */
  function stationName(row, cls, i) {
    var f = cls && cls.used && (cls.used.idField || cls.used.nameField);
    var v = f ? row.rec[f] : null;
    return v != null && v !== '' ? String(v) : 'Station ' + ((row.srcIndex != null ? row.srcIndex : i) + 1);
  }

  /* ------------------------------------------------------------------ features for exports */

  function fmtLocal(ms) {
    if (!ms) return '';
    var d = new Date(ms); // Riyadh wall clock
    function p(n) { return n < 10 ? '0' + n : '' + n; }
    return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds());
  }

  /** One feature per station that has coordinates: derived health columns first, then every captured field. */
  // Columns the toolkit writes itself. A source field with the same name is renamed (name + "_src") so it can never replace them.
  var HEALTH_KEYS = ['STATION', 'HEALTH', 'REASON', 'LATENCY_S', 'AGE_S', 'CAPTURED', 'SOURCE', 'LON_DD', 'LAT_DD'];

  function stationFeatures(table, cls, opts) {
    opts = opts || {};
    var out = [], names = util.uniqueNames(table.fields, HEALTH_KEYS, '_src');
    table.rows.forEach(function (row, i) {
      if (!row.hasCoords) return;
      var res = cls.results[i];
      if (opts.category && res.category !== opts.category) return;
      var props = {
        STATION: stationName(row, cls, i),
        HEALTH: health.LABEL[res.category],
        REASON: res.reasons.join('; ').slice(0, 250),
        LATENCY_S: res.latencySec == null ? null : Math.round(res.latencySec * 1000) / 1000,
        AGE_S: res.ageSec == null ? null : Math.round(res.ageSec),
        CAPTURED: new Date(table.capturedAt).toISOString(), SOURCE: table.primary.sourcePage || table.primary.url
      };
      table.fields.forEach(function (f, k) { var v = row.rec[f]; props[names[k]] = v === undefined ? null : v; });
      out.push({ lon: row.lon, lat: row.lat, props: props });
    });
    return out;
  }

  return {
    newRegistry: newRegistry, mergeIncoming: mergeIncoming, listDatasets: listDatasets, pickPrimary: pickPrimary,
    planJoins: planJoins, buildStations: buildStations, classifyStations: classifyStations, stationName: stationName,
    stationFeatures: stationFeatures, fmtLocal: fmtLocal, keyCandidates: keyCandidates, bestJoin: bestJoin,
    MAX_DATASETS: MAX_DATASETS, MAX_STORED_RECORDS: MAX_STORED_RECORDS
  };
});
