/* GNSS CORS SensorMap Tool Kit - station health: field suggestion and Active / Warning / Inactive classification.
 *
 * Three independent signals are read from whatever the page provides, and the WORST one wins:
 *   1. a status field (text, Arabic, colour/icon names, 0/1 ...)  -> value map, auto-suggested and editable
 *   2. a latency field (seconds / ms / "00:00:05" ...)            -> two thresholds
 *   3. a last-update timestamp                                    -> age at capture time, two thresholds
 * Every result carries the reasons it was classified that way.
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module.exports;
  var util = isNode ? require('./util.js') : root.__ksa.util;
  var api = factory(util);
  if (isNode) module.exports = api;
  (root.__ksa = root.__ksa || {}).health = api;
})(typeof self !== 'undefined' ? self : this, function (util) {
  'use strict';

  var CAT = { ACTIVE: 'active', LATENCY: 'latency', INACTIVE: 'inactive', UNKNOWN: 'unknown' };
  var LABEL = { active: 'Active', latency: 'Warning', inactive: 'Inactive', unknown: 'Unknown' };
  var RANK = { unknown: 0, active: 1, latency: 2, inactive: 3 };
  var normKey = util.normKey;

  var DEFAULTS = {
    statusField: 'auto', statusMap: {},
    latencyField: 'auto', latencyUnit: 'auto', latencyWarn: null, latencyInactive: null,
    timeField: 'auto', ageWarn: null, ageInactive: null,
    tz: 'UTC'
  };

  function settingsWithDefaults(s) {
    var out = {};
    Object.keys(DEFAULTS).forEach(function (k) { out[k] = DEFAULTS[k]; });
    if (s) Object.keys(s).forEach(function (k) { if (s[k] !== undefined) out[k] = s[k]; });
    out.statusMap = Object.assign({}, out.statusMap || {});
    return out;
  }

  /* ------------------------------------------------------------------ text normalisation */

  /** Lower-case, ASCII digits, Arabic marks removed, letter variants folded, separators -> spaces. */
  function normText(v) {
    if (v == null) return '';
    var s = util.normalizeDigits(String(v)).toLowerCase();
    s = s.replace(/[ً-ٰٟـ]/g, '')
      .replace(/[آأإٱ]/g, 'ا')
      .replace(/ى/g, 'ي')
      .replace(/ة/g, 'ه')
      .replace(/[_\-.\/\\|:;,()\[\]{}]+/g, ' ')
      .replace(/\s+/g, ' ').trim();
    return s;
  }

  /* Arabic keywords below are written in the folded form produced by normText (no hamza on alef, ta marbuta -> ha). */
  var L = '(?:^|[^a-z])', R = '(?:$|[^a-z])';
  function latinWords(list) { return new RegExp(L + '(?:' + list + ')' + R); }
  var RE_NEG_ACTIVE = new RegExp(L + '(?:in|non|not|un|dis|de)\\s?(?:active|activated|available|connected|reachable|responding|working|operational|online|live|healthy|ok|running)' + R +
    '|\\u063A\\u064A\\u0631 (?:\\u0646\\u0634\\u0637|\\u0645\\u062A\\u0635\\u0644|\\u0641\\u0639\\u0627\\u0644|\\u0645\\u062A\\u0627\\u062D|\\u0645\\u062A\\u0648\\u0641\\u0631|\\u0639\\u0627\\u0645\\u0644|\\u0633\\u0644\\u064A\\u0645)');
  var RE_INACTIVE = new RegExp(latinWords('off ?line|down|dead|lost|fail(?:ed|ure|s)?|error|fault(?:y)?|no data|no signal|no connection|no response|no link|not responding|unreachable|time ?out|timed out|stopped|disabled|out of service|outage|maintenance|suspended|shut ?down|halted|critical|blackout|power (?:off|loss|failure)|red|offline').source +
    '|\\u0645\\u062A\\u0648\\u0642\\u0641|\\u0644\\u0627 \\u064A\\u0639\\u0645\\u0644|\\u062E\\u0627\\u0631\\u062C \\u0627\\u0644\\u062E\\u062F\\u0645\\u0647|\\u0645\\u0646\\u0642\\u0637\\u0639|\\u0627\\u0646\\u0642\\u0637\\u0627\\u0639|\\u0645\\u0639\\u0637\\u0644|\\u0639\\u0637\\u0644|\\u0644\\u0627 \\u062A\\u0648\\u062C\\u062F \\u0628\\u064A\\u0627\\u0646\\u0627\\u062A|\\u0644\\u0627 \\u064A\\u0648\\u062C\\u062F \\u0627\\u062A\\u0635\\u0627\\u0644|\\u0644\\u0627 \\u064A\\u0633\\u062A\\u062C\\u064A\\u0628|\\u0645\\u0641\\u0635\\u0648\\u0644|\\u0645\\u063A\\u0644\\u0642|\\u0641\\u0634\\u0644|\\u0645\\u0637\\u0641\\u0627');
  var RE_NO_LATENCY = latinWords('(?:no|without|zero|low|normal|minimal|ok|good) (?:latency|delay|lag)');
  var RE_LATENCY = new RegExp(latinWords('latency|latent|delay(?:ed|s)?|lag(?:ging|s)?|late|slow|degrad(?:ed|ation)?|warn(?:ing)?|stale|poor|intermittent|unstable|partial|caution|minor|yellow|orange|amber').source +
    '|\\u062A\\u0627\\u062E\\u064A\\u0631|\\u0645\\u062A\\u0627\\u062E\\u0631|\\u062A\\u0627\\u062E\\u0631|\\u0628\\u0637\\u064A\\u0621|\\u0628\\u0637\\u0626|\\u062A\\u062D\\u0630\\u064A\\u0631|\\u0636\\u0639\\u064A\\u0641|\\u0645\\u062A\\u0642\\u0637\\u0639|\\u063A\\u064A\\u0631 \\u0645\\u0633\\u062A\\u0642\\u0631|\\u062C\\u0632\\u0626\\u064A');
  var RE_ACTIVE = new RegExp(latinWords('active|online|connected|ok|okay|good|healthy|normal|running|up|live|streaming|available|operational|working|green|ready|alive|on|enabled|fine|stable|excellent|reachable|yes|true').source +
    '|\\u0646\\u0634\\u0637|\\u0645\\u062A\\u0635\\u0644|\\u064A\\u0639\\u0645\\u0644|\\u0641\\u0639\\u0627\\u0644|\\u0645\\u062A\\u0627\\u062D|\\u0645\\u062A\\u0648\\u0641\\u0631|\\u0633\\u0644\\u064A\\u0645|\\u062C\\u064A\\u062F|\\u0637\\u0628\\u064A\\u0639\\u064A|\\u0627\\u062E\\u0636\\u0631|\\u0645\\u0633\\u062A\\u0642\\u0631');

  /** "#00ff00", "rgb(255,0,0)" -> category by hue (green=active, yellow/orange=latency, red/grey/black=inactive). */
  function colorCategory(s) {
    var r, g, b, m;
    if ((m = /^#?([0-9a-f]{6})$/i.exec(s.trim())) && /#/.test(s) ) { r = parseInt(m[1].slice(0, 2), 16); g = parseInt(m[1].slice(2, 4), 16); b = parseInt(m[1].slice(4, 6), 16); }
    else if ((m = /^#([0-9a-f]{3})$/i.exec(s.trim()))) { r = parseInt(m[1][0] + m[1][0], 16); g = parseInt(m[1][1] + m[1][1], 16); b = parseInt(m[1][2] + m[1][2], 16); }
    else if ((m = /^rgba?\(\s*(\d+)\s*[, ]\s*(\d+)\s*[, ]\s*(\d+)/i.exec(s.trim()))) { r = +m[1]; g = +m[2]; b = +m[3]; }
    else return null;
    var max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    if (d < 30) return CAT.UNKNOWN; // grey / black / white-ish
    var h;
    if (max === r) h = ((g - b) / d + 6) % 6; else if (max === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
    h *= 60;
    if (h >= 75 && h < 170) return CAT.ACTIVE;
    if (h >= 18 && h < 75) return CAT.LATENCY;
    if (h < 18 || h >= 330) return CAT.INACTIVE;
    return null;
  }

  /** One status value -> 'active' | 'latency' | 'inactive' | null (not recognised). */
  function categorizeStatusText(raw) {
    if (raw == null || raw === '') return null;
    if (typeof raw === 'boolean') return raw ? CAT.ACTIVE : CAT.INACTIVE;
    var t = normText(raw);
    if (!t) return null;
    if (/^[+-]?\d+(?:\.\d+)?$/.test(t)) return null;
    if (t === 'false' || t === 'no' || t === 'off' || t === 'n') return CAT.INACTIVE;
    if (t === 'true' || t === 'yes' || t === 'on' || t === 'y') return CAT.ACTIVE;
    if (/^no (faults?|errors?)( detected| reported)?$/.test(t)) return CAT.ACTIVE;
    var color = colorCategory(String(raw));
    if (color) return color;
    if (/communicat(?:ion|ions)? (?:problem|error|failure|lost|issue)|connection (?:problem|error|issue)|loss of communication/.test(t)) return CAT.LATENCY;
    if (RE_NEG_ACTIVE.test(t)) return CAT.INACTIVE;
    if (RE_INACTIVE.test(t)) return CAT.INACTIVE;
    if (RE_NO_LATENCY.test(t)) return CAT.ACTIVE;
    if (RE_LATENCY.test(t)) return CAT.LATENCY;
    if (RE_ACTIVE.test(t)) return CAT.ACTIVE;
    return null;
  }

  /* ------------------------------------------------------------------ time and duration parsing */

  function tzOffsetMinutes(tz, atMs) {
    if (tz === 'UTC') return 0;
    if (tz === 'local') return -new Date(atMs || Date.now()).getTimezoneOffset();
    return 180; // Asia/Riyadh: UTC+3 all year (no daylight saving)
  }

  var RE_ISO = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?)?$/;
  var RE_DMY = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM|ص|م)?)?$/i;

  /** Epoch ms or null. Strings without a zone are read in `tz` (default Riyadh), not the browser's zone. */
  function parseTimestamp(v, tz, ref) {
    if (v == null || v === '') return null;
    if (typeof v === 'number' || v instanceof Date) return util.parseDateAny(v);
    var s = util.normalizeDigits(String(v)).trim();
    if (!s) return null;
    var off = tzOffsetMinutes(tz, ref), m;
    var local = tz === 'local';
    function build(y, mo, d, h, mi, sec, ms) {
      if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 24 || mi > 59 || sec > 60) return null;
      return local ? new Date(y, mo - 1, d, h, mi, sec, ms).getTime() : Date.UTC(y, mo - 1, d, h, mi, sec, ms) - off * 60000;
    }
    if ((m = RE_ISO.exec(s))) return build(+m[1], +m[2], +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0), m[7] ? Math.round(parseFloat('0.' + m[7]) * 1000) : 0);
    if ((m = RE_DMY.exec(s))) {
      var a = +m[1], b = +m[2], day = a, mon = b;
      if (b > 12 && a <= 12) { day = b; mon = a; }
      var h = +(m[4] || 0);
      if (m[7]) { var pm = /pm|م/i.test(m[7]); if (pm && h < 12) h += 12; if (!pm && h === 12) h = 0; }
      return build(+m[3], mon, day, h, +(m[5] || 0), +(m[6] || 0), 0);
    }
    return util.parseDateAny(s);
  }

  /** Seconds from a latency value. unit: 'auto' | 'ms' | 's' | 'min' | 'h'. Returns {sec, unit} or null. */
  function parseLatency(v, unit, fieldHint) {
    if (v == null || v === '' || typeof v === 'boolean') return null;
    var u = unit || 'auto', mult = 1, num = null, usedUnit = 's';
    if (u === 'auto') {
      var nk = normKey(fieldHint || '');
      if (/(^|[^a-z])ms$|millisec|msec/.test(nk) || /ms$/.test(nk)) u = 'ms'; else if (/min(ute)?s?$/.test(nk)) u = 'min'; else if (/(hour|hrs?)$/.test(nk)) u = 'h'; else u = 's';
    }
    if (typeof v === 'number') num = v;
    else {
      var str = String(v).trim();
      var d = util.parseDurationString(str);
      if (d !== null) return d < 0 ? null : { sec: d, unit: 'text' };
      var cleaned = util.normalizeDigits(str).replace(/,/g, '.');
      if (/^[-+]?\d*\.?\d+(?:e[-+]?\d+)?$/i.test(cleaned)) num = parseFloat(cleaned); else return null;
    }
    if (!isFinite(num) || num < 0) return null;
    if (u === 'ms') { mult = 0.001; usedUnit = 'ms'; } else if (u === 'min') { mult = 60; usedUnit = 'min'; } else if (u === 'h') { mult = 3600; usedUnit = 'h'; }
    return { sec: u === 'ms' ? num / 1000 : num * mult, unit: usedUnit };
  }

  function fmtDuration(sec) {
    if (sec == null || !isFinite(sec)) return '';
    var a = Math.abs(sec);
    var sign = sec < 0 ? '-' : '';
    if (a < 1) return sign + (Math.round(a * 1000) / 1000) + ' s';
    if (a < 60) return sign + (Math.round(a * 10) / 10) + ' s';
    if (a < 3600) { var mi = Math.floor(a / 60), s2 = Math.round(a % 60); return sign + mi + ' min' + (s2 ? ' ' + s2 + ' s' : ''); }
    if (a < 86400) { var h = Math.floor(a / 3600), m2 = Math.round((a % 3600) / 60); return sign + h + ' h' + (m2 ? ' ' + m2 + ' min' : ''); }
    var d = Math.floor(a / 86400), h2 = Math.round((a % 86400) / 3600);
    return sign + d + ' d' + (h2 ? ' ' + h2 + ' h' : '');
  }

  /* ------------------------------------------------------------------ field suggestion */

  function leafOf(f) { return String(f).split(/[.\[]/).filter(Boolean).pop() || String(f); }

  function sampleStats(records, field, n) {
    var vals = [], distinct = Object.create(null), nd = 0, i, v;
    n = Math.min(records.length, n || 300);
    for (i = 0; i < n; i++) {
      v = records[i][field];
      if (v === null || v === undefined || v === '') continue;
      vals.push(v);
      var k = String(v);
      if (!(k in distinct)) { distinct[k] = 1; nd++; }
    }
    return { vals: vals, distinct: nd, nonEmpty: vals.length, total: n };
  }

  function fractionWhere(vals, fn) {
    if (!vals.length) return 0;
    var ok = 0, lim = Math.min(vals.length, 200);
    for (var i = 0; i < lim; i++) if (fn(vals[i])) ok++;
    return ok / lim;
  }

  var STATUS_NAME_EXACT = /^(status|health|healthstatus|stationstatus|sensorstatus|connectionstatus|onlinestatus|operationalstatus|online|isonline|connected|isconnected|active|isactive|alive|condition|availability|availabilitystatus|statuscode|statusname|statustext|statusdesc|statusdescription)$/;
  function scoreStatus(f, st) {
    if (/(?:^|\.)HealthInfoObject\.SensorHealth\.Health$/i.test(f)) return 100;
    if (/SensorInfo|Combined|IntegrityMonitor|Storage|NetworkProcessor/i.test(f)) return 0;
    var nk = normKey(leafOf(f)), s = 0;
    if (STATUS_NAME_EXACT.test(nk)) s = 10;
    else if (/status/.test(nk)) s = 8;
    else if (/(^|[a-z])(health|online|connect|alive|condition|availab)/.test(nk)) s = 6;
    else if (/(state|active)/.test(nk) && !/(statement|estate|country)/.test(nk)) s = 5;
    else if (/حاله|حالة|متصل|نشط/.test(nk)) s = 8;
    else if (/(icon|colou?r|marker|symbol|image|img|pin)/.test(nk)) s = fractionWhere(st.vals, function (v) { return categorizeStatusText(v) !== null; }) >= 0.7 ? 3 : 0;
    if (s === 0 && st.distinct <= 6 && st.nonEmpty >= 3 && fractionWhere(st.vals, function (v) { return typeof v === 'string' && categorizeStatusText(v) !== null; }) >= 0.7) s = 4;
    if (!s) return 0;
    if (/(latenc|delay|lag|time|date|update|stamp|epoch)/.test(nk) && !/status/.test(nk)) return 0;
    if (st.distinct > 15) return 0;
    // a weak name hint ("state", "connection"...) must be backed by status-like values (so a "State" column of provinces is not chosen)
    if (s < 8 && fractionWhere(st.vals, function (v) { return categorizeStatusText(v) !== null; }) < 0.4) return 0;
    if (typeof st.vals[0] === 'number' && st.distinct > 6 && !/status/.test(nk)) return 0;
    return s;
  }

  function scoreLatency(f, st, unitHint) {
    var nk = normKey(leafOf(f)), s = 0;
    if (/^(latency|latencysec|latencys|latencyms|latencyseconds|delay|delaysec|delayseconds|delayms|lag|ping|rtt|dataage|dataagesec|timelag|datalatency|currentlatency|avglatency|averagelatency)$/.test(nk)) s = 10;
    else if (/(latenc|delay|lag$|^lag|dataage|ping|rtt)/.test(nk)) s = 8;
    else if (/تاخير|تأخير/.test(nk)) s = 8;
    else if (/^age(sec|seconds|ms)?$/.test(nk)) s = 5;
    if (!s) return 0;
    var numericish = fractionWhere(st.vals, function (v) { return parseLatency(v, 'auto', f) !== null; });
    // offline stations often show "N/A" or "Timeout", so a clearly named column only needs some readable numbers
    if (numericish < (s >= 8 ? 0.3 : 0.6)) return 0;
    return s;
  }

  var TIME_POS = /(last(update|updated|seen|data|received|receive|contact|connect|connected|report|reported|sync|obs|observation|epoch|time|online|activity|message|packet|heartbeat)|updatetime|updatedat|updated|updatedon|timestamp|datetime|dtm|lastts|obstime|epochtime|آخر|اخر|وقت التحديث)/;
  var TIME_NEG = /(install|commission|creat|start|begin|birth|expir|valid|establish|since|launch|deploy|manufact|calibrat|warranty|firmware|version)/;
  function scoreTime(f, st, tz) {
    var nk = normKey(leafOf(f)), s = 0;
    if (/^(lastupdate|lastupdated|lastseen|lastdata|lastreceived|lastcontact|lastconnect|lastconnected|lastreport|lastsync|lastobservation|lastobs|lasttime|lastdatatime|lastupdatetime|lastdatereceived)$/.test(nk)) s = 10;
    else if (TIME_POS.test(nk)) s = 8;
    else if (/^(time|date|datetime|timestamp|epoch)$/.test(nk)) s = 6;
    else if (/(time|date|تاريخ|وقت)/.test(nk)) s = 4;
    if (!s) return 0;
    if (TIME_NEG.test(nk) && s < 9) return 0;
    var dateish = fractionWhere(st.vals, function (v) { return parseTimestamp(v, tz) !== null; });
    if (dateish < (s >= 8 ? 0.3 : 0.6)) return 0; // stations that never reported may show "-" or "Never"
    return s;
  }

  var NAME_ORDER = ['stationname', 'name', 'station', 'sitename', 'site', 'sensorname', 'sensor', 'mountpoint', 'fourcharid', '4charid', 'stationcode', 'code', 'label', 'title', 'stationid', 'siteid', 'sensorid', 'id', 'uid', 'objectid', 'fid', 'key', '_key',
    'اسم المحطه', 'الاسم', 'اسم', 'المحطه'].map(normKey);
  function uniqueRatio(st) { return st.nonEmpty ? st.distinct / st.nonEmpty : 0; }

  /**
   * Suggest which field plays which role. records: array of flat objects.
   * Returns { name, id, status, latency, time } (field names or null).
   */
  function suggestFields(fields, records, tz) {
    var out = { name: null, id: null, status: null, latency: null, time: null };
    if (!fields || !records || !records.length) return out;
    var stats = {}, best = { status: [0, null], latency: [0, null], time: [0, null] };
    fields.forEach(function (f) {
      if (f.indexOf('__') === 0) return;
      var st = sampleStats(records, f);
      stats[f] = st;
      if (!st.nonEmpty) return;
      var s1 = scoreStatus(f, st); if (s1 > best.status[0]) best.status = [s1, f];
      var s2 = scoreLatency(f, st); if (s2 > best.latency[0]) best.latency = [s2, f];
      var s3 = scoreTime(f, st, tz || DEFAULTS.tz); if (s3 > best.time[0]) best.time = [s3, f];
    });
    out.status = best.status[1]; out.latency = best.latency[1]; out.time = best.time[1];
    // name / id: first match in preference order, with mostly-unique values
    var bestRank = 1e9;
    fields.forEach(function (f) {
      var st = stats[f];
      if (!st || !st.nonEmpty) return;
      var nk = normKey(leafOf(f)), rank = NAME_ORDER.indexOf(nk);
      if (rank < 0) return;
      if (uniqueRatio(st) < 0.7 && records.length > 2) return;
      if (f === out.status || f === out.latency || f === out.time) return;
      if (rank < bestRank) { bestRank = rank; out.name = f; }
    });
    if (!out.name) {
      // a text column with unique values
      var cand = null;
      fields.forEach(function (f) {
        var st = stats[f];
        if (!st || st.nonEmpty < Math.min(3, records.length) || uniqueRatio(st) < 0.9) return;
        if (f === out.status || f === out.latency || f === out.time) return;
        if (typeof st.vals[0] !== 'string' || /^[\d.\-+\s]+$/.test(String(st.vals[0]))) return;
        var avg = st.vals.slice(0, 50).reduce(function (a, v) { return a + String(v).length; }, 0) / Math.min(st.vals.length, 50);
        if (avg > 40) return;
        if (!cand) cand = f;
      });
      out.name = cand;
    }
    // id for joining: prefer a short-code/id column, else the name
    var idRank = 1e9;
    fields.forEach(function (f) {
      var st = stats[f];
      if (!st || !st.nonEmpty || uniqueRatio(st) < 0.9) return;
      var nk = normKey(leafOf(f)), rank = ['stationid', 'siteid', 'sensorid', 'mountpoint', 'fourcharid', '4charid', 'stationcode', 'code', 'id', 'uid', 'name', 'stationname', 'station'].indexOf(nk);
      if (rank >= 0 && rank < idRank) { idRank = rank; out.id = f; }
    });
    if (!out.id) out.id = out.name;
    return out;
  }

  /** Initial value -> category suggestions for a status field. Returns {norm: {category, auto:true}} */
  function suggestStatusMap(records, field) {
    var map = {}, st = sampleStats(records, field, records.length);
    var codes = Object.create(null);
    st.vals.forEach(function (v) { codes[normText(v)] = 1; });
    var pivot=/(?:^|\.)HealthInfoObject\.SensorHealth\.Health$/i.test(field);
    var onlyBinary = Object.keys(codes).length > 0 && Object.keys(codes).every(function (k) { return /^(0|1|true|false|yes|no|y|n|on|off)$/.test(k); });
    st.vals.forEach(function (v) {
      var k = normText(v);
      if (!k || k in map) return;
      if(pivot){map[k]=({0:CAT.UNKNOWN,1:CAT.ACTIVE,2:CAT.LATENCY,3:CAT.INACTIVE})[k]||null;return;}
      // numeric codes are only trusted when the whole field is 0/1: a field with 0,1,2,3 has an unknown meaning
      if (/^\d+$/.test(k) && !onlyBinary) { map[k] = null; return; }
      map[k] = categorizeStatusText(v);
    });
    return map;
  }

  /* ------------------------------------------------------------------ classification */

  function worst(a, b) { return RANK[b] > RANK[a] ? b : a; }


  /**
   * records: flat objects. settings: see DEFAULTS. ctx: { now (ms, capture time), fields?, tz? }
   * Returns { results, used, summary, statusValues, warnings }.
   */
  function classify(records, settings, ctx) {
    ctx = ctx || {};
    var s = settingsWithDefaults(); // Legacy user maps and arbitrary thresholds must not override source evidence.
    var now = ctx.now || Date.now();
    var fields = ctx.fields || (records.length ? Object.keys(records[0]) : []);
    var sugg = suggestFields(fields, records, s.tz);
    var used = {
      statusField: s.statusField === 'auto' ? sugg.status : (s.statusField || null),
      latencyField: s.latencyField === 'auto' ? sugg.latency : (s.latencyField || null),
      timeField: s.timeField === 'auto' ? sugg.time : (s.timeField || null),
      nameField: sugg.name, idField: sugg.id
    };
    if (used.statusField && fields.indexOf(used.statusField) < 0) used.statusField = null;
    if (used.latencyField && fields.indexOf(used.latencyField) < 0) used.latencyField = null;
    if (used.timeField && fields.indexOf(used.timeField) < 0) used.timeField = null;

    var autoMap = used.statusField ? suggestStatusMap(records, used.statusField) : {};
    var warnings = [], future = 0, unmapped = {}, latencyUnits = {}, dateFail = 0;
    var results = new Array(records.length);
    var counts = { active: 0, latency: 0, inactive: 0, unknown: 0 };
    var statusCounts = Object.create(null);

    for (var i = 0; i < records.length; i++) {
      var rec = records[i], reasons = [], reasonCats = [], cat = CAT.UNKNOWN, any = false;
      var res = { category: CAT.UNKNOWN, reasons: reasons, reasonCats: reasonCats, statusRaw: null, statusCategory: null, latencySec: null, ageSec: null, timestamp: null };
      var note = function (text, c) { reasons.push(text); reasonCats.push(c || null); };

      var pivotKey = Object.keys(rec).find(function(k) { return /(?:^|\.)HealthInfoObject\.SensorHealth\.Health$/i.test(k); });
      if (pivotKey) {
        var code = Number(rec[pivotKey]);
        var pc = ({0: CAT.UNKNOWN, 1: CAT.ACTIVE, 2: CAT.LATENCY, 3: CAT.INACTIVE})[code] || CAT.UNKNOWN;
        res.statusRaw = rec[pivotKey]; res.statusCategory = pc; cat = pc; any = pc !== CAT.UNKNOWN;
        note(pivotKey + ' = ' + rec[pivotKey] + ': ' + (code === 2 ? 'Pivot source health warning; cause unspecified, not a measured communication failure' : LABEL[pc]) + ' (verified SensorMap schema)', pc);
      } else if (used.statusField) {
        var raw = rec[used.statusField];
        if (raw !== null && raw !== undefined && raw !== '') {
          res.statusRaw = raw;
          var key = normText(raw);
          var c = autoMap[key];
          if (c === 'ignore') c = null;
          statusCounts[key] = statusCounts[key] || { value: String(raw), count: 0 };
          statusCounts[key].count++;
          if (c) {
            res.statusCategory = c; any = true; cat = worst(cat, c);
            note('Status "' + String(raw) + '" means ' + LABEL[c], c);
          } else {
            unmapped[key] = (unmapped[key] || 0) + 1;
            note('Status "' + String(raw) + '" is not mapped to a category', null);
          }
        }
      }

      if (used.latencyField) {
        var lat = parseLatency(rec[used.latencyField], s.latencyUnit, used.latencyField);
        if (lat) {
          res.latencySec = lat.sec; latencyUnits[lat.unit] = true;
          // Measured delay is reported independently of the source health code.
          note('Reported latency: ' + fmtDuration(lat.sec), null);
        }
      }

      if (used.timeField) {
        var ts = parseTimestamp(rec[used.timeField], s.tz, now);
        if (ts !== null && isFinite(ts)) {
          res.timestamp = ts;
          var age = (now - ts) / 1000;
          if (age < -120) {
            future++;
            note('Source timestamp is ahead of capture time. Age is unknown.', null);
          } else {
            res.ageSec = Math.max(0, age);
            note('Last update ' + fmtDuration(res.ageSec) + ' before capture', null);
          }
        } else if (rec[used.timeField] != null && rec[used.timeField] !== '') dateFail++;
      }

      const commField=Object.keys(rec).find(k=>/^(communicationproblem|communicationerror|connectionerror|communicationfailure)$/i.test(leafOf(k)) && (rec[k]===true || /^(true|yes)$/i.test(String(rec[k]))));
      if(commField){cat=worst(cat,CAT.LATENCY);any=true;note(commField+' is reported by the source',CAT.LATENCY);}
      if (!any) { cat = CAT.UNKNOWN; if (!reasons.length) note(used.statusField || used.latencyField || used.timeField ? 'No usable value in the health fields' : 'No status, latency or last-update field was found', null); }
      res.category = cat;
      counts[cat]++;
      results[i] = res;
    }

    if (future > 0 && future >= Math.max(2, records.length * 0.3)) warnings.push(future + ' stations have a last-update time in the future. Check the time-zone setting for timestamps.');
    if (dateFail > 0 && dateFail >= records.length * 0.5) warnings.push('Most values in "' + used.timeField + '" could not be read as dates.');
    var unmappedKeys = Object.keys(unmapped);
    if (unmappedKeys.length) warnings.push(unmappedKeys.length + ' status value' + (unmappedKeys.length > 1 ? 's' : '') + ' need a category (' + unmappedKeys.slice(0, 4).map(function (k) { return '"' + (statusCounts[k] ? statusCounts[k].value : k) + '"'; }).join(', ') + (unmappedKeys.length > 4 ? ', …' : '') + ').');
    if (!used.statusField && !used.latencyField && !used.timeField && records.length) warnings.push('No status, latency or last-update field was detected. Unrecognized status remains unknown.');

    var statusValues = Object.keys(statusCounts).map(function (k) {
      var chosen = k in s.statusMap ? s.statusMap[k] : autoMap[k];
      return { key: k, value: statusCounts[k].value, count: statusCounts[k].count, category: chosen || null, auto: !(k in s.statusMap) };
    }).sort(function (a, b) { return b.count - a.count; });

    return {
      results: results, used: used, settings: s, counts: counts, total: records.length,
      statusValues: statusValues, warnings: warnings, latencyUnits: Object.keys(latencyUnits)
    };
  }

  return {
    CAT: CAT, LABEL: LABEL, RANK: RANK, DEFAULTS: DEFAULTS, settingsWithDefaults: settingsWithDefaults,
    normText: normText, categorizeStatusText: categorizeStatusText, colorCategory: colorCategory,
    parseTimestamp: parseTimestamp, parseLatency: parseLatency, fmtDuration: fmtDuration, tzOffsetMinutes: tzOffsetMinutes,
    suggestFields: suggestFields, suggestStatusMap: suggestStatusMap, classify: classify
  };
});
