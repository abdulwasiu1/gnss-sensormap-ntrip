/* GNSS CORS SensorMap Tool Kit - coordinate parsing, projections and lat/lon column detection */
(function (root, factory) {
  'use strict';
  var util = (typeof module === 'object' && module.exports) ? require('./util.js') : root.__ksa.util;
  var api = factory(util);
  if (typeof module === 'object' && module.exports) module.exports = api;
  (root.__ksa = root.__ksa || {}).geo = api;
})(typeof self !== 'undefined' ? self : this, function (util) {
  'use strict';

  var normKey = util.normKey, normalizeDigits = util.normalizeDigits;
  var KSA_BBOX = { minLon: 34.3, maxLon: 56.0, minLat: 15.9, maxLat: 32.4 };
  var HALF_CIRC = 20037508.342789244;

  function toNumber(v) {
    if (typeof v === 'number') return isFinite(v) ? v : null;
    if (typeof v !== 'string') return null;
    var s = normalizeDigits(v).trim();
    if (!s) return null;
    if (/[\s  ]/.test(s)) {
      // whitespace is only accepted as a thousands separator ("1 234 567.5"); "24 30 0" is degrees/minutes/seconds, not a number
      if (!/^[-+]?\d{1,3}(?:[\s  ]\d{3})+(?:[.,]\d+)?$/.test(s)) return null;
      s = s.replace(/[\s  ]/g, '');
    }
    if (/^[-+]?\d+,\d+$/.test(s)) s = s.replace(',', '.');
    else s = s.replace(/,/g, '');
    if (!/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(s)) return null;
    var n = parseFloat(s);
    return isFinite(n) ? n : null;
  }

  /** Decimal degrees or DMS ("24°41'12.3\"N", "N 24 41.205", "-24 41 12") -> decimal degrees. */
  function parseCoordinate(v) {
    if (v == null) return null;
    if (typeof v === 'number') return isFinite(v) ? v : null;
    var plain = toNumber(v);
    if (plain != null) return plain;
    var s = normalizeDigits(String(v)).trim();
    if (!s || s.length > 40) return null;
    var hemi = null, m;
    if ((m = /^\s*([NSEWnsew])\s*(?=[-+\d])/.exec(s))) { hemi = m[1].toUpperCase(); s = s.slice(m[0].length); }
    else if ((m = /\s*([NSEWnsew])\s*$/.exec(s))) { hemi = m[1].toUpperCase(); s = s.slice(0, m.index); }
    s = s.replace(/(\d),(\d)/g, '$1.$2');
    var hasMarks = /[°º˚'′’"″”]/.test(s);
    var nums = s.match(/\d+(?:\.\d+)?/g);
    if (!nums || nums.length > 3) return null;
    if (nums.length === 1 && !hasMarks && !hemi) return null;
    var neg = /^\s*-/.test(s) || hemi === 'S' || hemi === 'W';
    var deg = parseFloat(nums[0]), min = nums[1] ? parseFloat(nums[1]) : 0, sec = nums[2] ? parseFloat(nums[2]) : 0;
    if (min >= 60 || sec >= 60) return null;
    if (nums.length >= 2 && !hasMarks && !hemi && !(Math.floor(deg) === deg)) return null;
    var val = deg + min / 60 + sec / 3600;
    return neg ? -val : val;
  }

  function isValidLonLat(lon, lat) {
    return typeof lon === 'number' && typeof lat === 'number' && isFinite(lon) && isFinite(lat) &&
      lon >= -180 && lon <= 180 && lat >= -90 && lat <= 90 && !(lon === 0 && lat === 0);
  }
  function inKSA(lon, lat) {
    return lon >= KSA_BBOX.minLon && lon <= KSA_BBOX.maxLon && lat >= KSA_BBOX.minLat && lat <= KSA_BBOX.maxLat;
  }

  // A generous outline of Saudi Arabia (lon, lat), clockwise from the south-west, about half a degree outside the border
  // so that stations near it are never counted as outside. It is only used to judge guesses (which UTM zone, are most
  // points in the country) and to word a note. It never removes any data.
  var KSA_OUTLINE = [
    [42.0, 15.7], [43.5, 15.8], [47.0, 16.3], [52.4, 18.0], [56.5, 20.8], [56.5, 23.4], [52.5, 23.8], [51.9, 24.8],
    [51.7, 25.8], [50.9, 27.0], [49.4, 28.5], [48.6, 29.4], [46.4, 29.7], [44.5, 30.2], [41.0, 31.8], [39.0, 32.6],
    [37.4, 32.2], [36.2, 30.6], [34.6, 29.8], [34.5, 29.0], [35.0, 28.0], [35.6, 27.0], [36.0, 26.0], [36.6, 25.0],
    [37.4, 24.0], [38.2, 22.8], [38.5, 21.5], [39.5, 20.2], [40.3, 19.2], [41.0, 17.6], [41.5, 16.2]
  ];
  /** Inside the generous outline of Saudi Arabia (much stricter than the bounding box: rejects the Red Sea, Egypt, Sudan, Oman...). */
  function nearKSA(lon, lat) {
    if (!inKSA(lon, lat)) return false;
    var inside = false;
    for (var i = 0, j = KSA_OUTLINE.length - 1; i < KSA_OUTLINE.length; j = i++) {
      var xi = KSA_OUTLINE[i][0], yi = KSA_OUTLINE[i][1], xj = KSA_OUTLINE[j][0], yj = KSA_OUTLINE[j][1];
      if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  function mercatorToLonLat(x, y) {
    var lon = x / HALF_CIRC * 180;
    var lat = y / HALF_CIRC * 180;
    lat = 180 / Math.PI * (2 * Math.atan(Math.exp(lat * Math.PI / 180)) - Math.PI / 2);
    return { lon: lon, lat: lat };
  }
  function lonLatToMercator(lon, lat) {
    var x = lon * HALF_CIRC / 180;
    var y = Math.log(Math.tan((90 + lat) * Math.PI / 360)) / (Math.PI / 180);
    y = y * HALF_CIRC / 180;
    return { x: x, y: y };
  }

  var WGS = { a: 6378137.0, f: 1 / 298.257223563, k0: 0.9996 };
  function utmToLonLat(E, N, zone, north) {
    var a = WGS.a, k0 = WGS.k0, e2 = WGS.f * (2 - WGS.f), ep2 = e2 / (1 - e2);
    var x = E - 500000, y = north === false ? N - 10000000 : N;
    var M = y / k0;
    var mu = M / (a * (1 - e2 / 4 - 3 * e2 * e2 / 64 - 5 * e2 * e2 * e2 / 256));
    var s = Math.sqrt(1 - e2), e1 = (1 - s) / (1 + s);
    var phi1 = mu + (3 * e1 / 2 - 27 * Math.pow(e1, 3) / 32) * Math.sin(2 * mu) +
      (21 * e1 * e1 / 16 - 55 * Math.pow(e1, 4) / 32) * Math.sin(4 * mu) +
      (151 * Math.pow(e1, 3) / 96) * Math.sin(6 * mu) + (1097 * Math.pow(e1, 4) / 512) * Math.sin(8 * mu);
    var sin1 = Math.sin(phi1), cos1 = Math.cos(phi1), tan1 = Math.tan(phi1);
    var C1 = ep2 * cos1 * cos1, T1 = tan1 * tan1;
    var N1 = a / Math.sqrt(1 - e2 * sin1 * sin1);
    var R1 = a * (1 - e2) / Math.pow(1 - e2 * sin1 * sin1, 1.5);
    var D = x / (N1 * k0);
    var lat = phi1 - (N1 * tan1 / R1) * (D * D / 2 - (5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * ep2) * Math.pow(D, 4) / 24 +
      (61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * ep2 - 3 * C1 * C1) * Math.pow(D, 6) / 720);
    var lon0 = (zone * 6 - 183) * Math.PI / 180;
    var lon = lon0 + (D - (1 + 2 * T1 + C1) * Math.pow(D, 3) / 6 +
      (5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * ep2 + 24 * T1 * T1) * Math.pow(D, 5) / 120) / cos1;
    return { lon: lon * 180 / Math.PI, lat: lat * 180 / Math.PI };
  }
  function lonLatToUtm(lon, lat, zone) {
    zone = zone || Math.floor((lon + 180) / 6) + 1;
    var a = WGS.a, k0 = WGS.k0, e2 = WGS.f * (2 - WGS.f), ep2 = e2 / (1 - e2);
    var phi = lat * Math.PI / 180, lam = lon * Math.PI / 180, lam0 = (zone * 6 - 183) * Math.PI / 180;
    var sp = Math.sin(phi), cp = Math.cos(phi), tp = Math.tan(phi);
    var N = a / Math.sqrt(1 - e2 * sp * sp), T = tp * tp, C = ep2 * cp * cp, A = (lam - lam0) * cp;
    var M = a * ((1 - e2 / 4 - 3 * e2 * e2 / 64 - 5 * e2 * e2 * e2 / 256) * phi -
      (3 * e2 / 8 + 3 * e2 * e2 / 32 + 45 * e2 * e2 * e2 / 1024) * Math.sin(2 * phi) +
      (15 * e2 * e2 / 256 + 45 * e2 * e2 * e2 / 1024) * Math.sin(4 * phi) - (35 * e2 * e2 * e2 / 3072) * Math.sin(6 * phi));
    var E = k0 * N * (A + (1 - T + C) * Math.pow(A, 3) / 6 + (5 - 18 * T + T * T + 72 * C - 58 * ep2) * Math.pow(A, 5) / 120) + 500000;
    var Nn = k0 * (M + N * tp * (A * A / 2 + (5 - T + 9 * C + 4 * C * C) * Math.pow(A, 4) / 24 +
      (61 - 58 * T + T * T + 600 * C - 330 * ep2) * Math.pow(A, 6) / 720));
    if (lat < 0) Nn += 10000000;
    return { easting: E, northing: Nn, zone: zone, north: lat >= 0 };
  }

  /** crs: {type:'wgs84'} | {type:'merc'} | {type:'utm', zone, north} */
  function convertXY(x, y, crs) {
    if (x == null || y == null || !isFinite(x) || !isFinite(y)) return null;
    if (!crs || crs.type === 'wgs84') return { lon: x, lat: y };
    if (crs.type === 'merc') return Math.abs(x) <= HALF_CIRC * 1.0001 && Math.abs(y) <= HALF_CIRC * 1.0001 ? mercatorToLonLat(x, y) : null;
    if (crs.type === 'utm') {
      if (x < 100000 || x > 900000 || Math.abs(y) > 10000000) return null;
      return utmToLonLat(x, y, crs.zone, crs.north !== false);
    }
    return null;
  }

  function crsLabel(crs) {
    if(crs?.type === 'unknown') return 'Choose the source CRS';
    if (!crs || crs.type === 'wgs84') return 'WGS84 lat/lon (degrees)';
    if (crs.type === 'merc') return 'Web Mercator (EPSG:3857)';
    return 'UTM zone ' + crs.zone + (crs.north === false ? 'S' : 'N') + ' (WGS84)';
  }
  function crsToValue(crs) {
    if(crs?.type === 'unknown') return 'unknown';
    if (!crs || crs.type === 'wgs84') return 'wgs84';
    if (crs.type === 'merc') return 'merc';
    return 'utm' + crs.zone + (crs.north === false ? 's' : 'n');
  }
  function crsFromValue(v) {
    if(v === 'unknown') return {type:'unknown'};
    if (!v || v === 'wgs84') return { type: 'wgs84' };
    if (v === 'merc') return { type: 'merc' };
    var m = /^utm(\d{1,2})([ns])$/.exec(v);
    return m ? { type: 'utm', zone: +m[1], north: m[2] === 'n' } : { type: 'wgs84' };
  }

  /**
   * Which coordinate system do these x/y pairs use? Every candidate is scored by how many points it puts inside Saudi Arabia.
   * Returns {crs, fits, score}. `fits` lists the UTM zones that score within 10% of the best: more than one means the zone
   * is a guess, because the same easting/northing is valid in every zone. Ties go to zone 38 (Riyadh), then 37, 39, 36, 40.
   */
  function guessCRSDetail(xs, ys) {
    const n=Math.min(xs.length,300);
    const degrees=n && xs.slice(0,n).every((x,i)=>Math.abs(x)<=180 && Math.abs(ys[i])<=90);
    return {crs: {type:degrees?'wgs84':'unknown'}, fits:[], score:degrees?n:0};
  }
  function guessCRS(xs, ys) { return guessCRSDetail(xs, ys).crs; }

  /** One sentence for the person importing a file, or null when nothing needs saying. */
  function crsNote(detail, crs) { return crs && crs.type === 'unknown' ? 'Projected coordinates require an explicit source CRS. UTM zone and datum cannot be inferred from easting/northing alone.' : null; }

  /** "24.7,46.6" / "46.6 24.7" / "POINT (46.6 24.7)" -> {lon, lat} (uses KSA bbox to order ambiguous pairs). */
  function parseLocationString(s, orderHint) {
    if (s == null) return null;
    s = normalizeDigits(String(s)).trim();
    if (!s || s.length > 120) return null;
    var m = /^POINT\s*Z?\s*\(\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/i.exec(s);
    if (m) { var wl = { lon: +m[1], lat: +m[2] }; return isValidLonLat(wl.lon, wl.lat) ? wl : null; }
    var parts = s.replace(/[()\[\]{}]/g, ' ').split(/\s*[,;|]\s*|\s+/).filter(Boolean);
    if (parts.length < 2 || parts.length > 3) return null;
    var a = parseCoordinate(parts[0]), b = parseCoordinate(parts[1]);
    if (a == null || b == null) return null;
    var latlon = { lat: a, lon: b }, lonlat = { lon: a, lat: b };
    var okLL = isValidLonLat(latlon.lon, latlon.lat), okOL = isValidLonLat(lonlat.lon, lonlat.lat);
    if (okLL && !okOL) return latlon;
    if (okOL && !okLL) return lonlat;
    if (!okLL && !okOL) return null;
    var kLL = false, kOL = false;
    if (kLL !== kOL) return kLL ? latlon : lonlat;
    return orderHint === 'lonlat' ? lonlat : latlon;
  }

  var LAT_RE = /^(?:[a-z0-9]{0,12})?(?:latitude|lat)(?:deg|dd|dec|decimal|wgs84|degrees|n)?$/;
  var LON_RE = /^(?:[a-z0-9]{0,12})?(?:longitude|long|lon|lng)(?:deg|dd|dec|decimal|wgs84|degrees|e)?$/;
  var LAT_AR = /^(خطالعرض|العرض|دائرةالعرض)$/, LON_AR = /^(خطالطول|الطول)$/;
  function isLatName(k) { return LAT_RE.test(k) || LAT_AR.test(k); }
  function isLonName(k) { return LON_RE.test(k) || LON_AR.test(k); }
  function isXName(k) { return /^(x|xcoord|xcoordinate|xcord|easting|east|eastings|utmx|xutm|الإحداثيالسيني)$/.test(k); }
  function isYName(k) { return /^(y|ycoord|ycoordinate|ycord|northing|north|northings|utmy|yutm|الإحداثيالصادي)$/.test(k); }
  function isSingleLocName(k) { return /^(location|coordinates?|coords?|position|latlon|latlng|lonlat|latlong|longlat|geom|geometry|wkt|point|xy|gps|الموقع|الإحداثيات)$/.test(k); }
  function isLabelName(k) {
    return /^(name|stationname|station|stationid|sensor|sensorname|site|sitename|siteid|id|code|title|label|description|point|pointname|pointid|designation|marker|mountpoint|fourcharid|4charid|اسم|الاسم|المحطة|اسمالمحطة|رمز|الرمز)$/.test(k);
  }

  /**
   * Work out which columns hold coordinates.
   * Returns {mode:'deg'|'xy'|'single'|null, lat, lon, x, y, single, label, crs, confidence, warnings:[]}
   */
  function detectColumns(headers, rows) {
    var sample = rows.slice(0, 400);
    var cols = headers.map(function (h, i) {
      var vals = [];
      for (var r = 0; r < sample.length; r++) {
        var v = sample[r][i];
        if (v !== '' && v != null) vals.push(v);
      }
      var nums = [], dms = false;
      vals.forEach(function (v) {
        var n = parseCoordinate(v);
        if (n != null) nums.push(n);
        if (typeof v === 'string' && /[°º˚'′"″NSEWnsew]/.test(v) && n != null) dms = true;
      });
      var min = Infinity, max = -Infinity, frac = 0;
      nums.forEach(function (n) { if (n < min) min = n; if (n > max) max = n; if (Math.floor(n) !== n) frac++; });
      return { i: i, key: normKey(h), n: vals.length, numFrac: vals.length ? nums.length / vals.length : 0, min: min, max: max, hasDecimals: nums.length ? frac / nums.length > 0.3 : false, dms: dms, nums: nums, vals: vals };
    });
    var out = { mode: null, lat: -1, lon: -1, x: -1, y: -1, single: -1, label: -1, crs: { type: 'wgs84' }, confidence: 0, warnings: [] };

    function latOK(c) { return c.numFrac >= 0.6 && c.min >= -90 && c.max <= 90; }
    function lonOK(c) { return c.numFrac >= 0.6 && c.min >= -180 && c.max <= 180; }
    var latC = cols.filter(function (c) { return isLatName(c.key) && latOK(c); })[0];
    var lonC = cols.filter(function (c) { return isLonName(c.key) && lonOK(c); })[0];
    if (latC && lonC) {
      out.mode = 'deg'; out.lat = latC.i; out.lon = lonC.i; out.confidence = 0.95;
    }

    if (!out.mode) {
      var sc = cols.filter(function (c) {
        if (!isSingleLocName(c.key) || !c.n) return false;
        var ok = 0;
        c.vals.slice(0, 60).forEach(function (v) { if (parseLocationString(v)) ok++; });
        return ok / Math.min(c.n, 60) >= 0.6;
      })[0];
      if (sc) { out.mode = 'single'; out.single = sc.i; out.confidence = 0.85; }
    }

    if (!out.mode) {
      var xC = cols.filter(function (c) { return isXName(c.key) && c.numFrac >= 0.6; })[0];
      var yC = cols.filter(function (c) { return isYName(c.key) && c.numFrac >= 0.6; })[0];
      if (xC && yC) {
        out.mode = 'xy'; out.x = xC.i; out.y = yC.i; out.confidence = 0.8;
        var gd = guessCRSDetail(xC.nums, yC.nums);
        out.crs = gd.crs;
        if (out.crs.type === 'wgs84' && (Math.abs(xC.max) > 180 || Math.abs(yC.max) > 90)) { out.crs = { type: 'unknown' }; gd = { fits: [], score: 0 }; }
        var note = crsNote(gd, out.crs);
        if (note) out.warnings.push(note);
      }
    }

    if (!out.mode) {
      // data-only: look at numeric columns
      var numeric = cols.filter(function (c) { return c.numFrac >= 0.9 && c.n >= 1 && c.hasDecimals; });
      var degCols = numeric.filter(function (c) { return c.min >= -180 && c.max <= 180; });
      var big = numeric.filter(function (c) { return Math.abs(c.max) > 1000 || Math.abs(c.min) > 1000; });
      if (degCols.length >= 2) {
        var best = null, bestScore = -1;
        for (var a = 0; a < degCols.length; a++) {
          for (var b = 0; b < degCols.length; b++) {
            if (a === b) continue;
            var la = degCols[a], lo = degCols[b];
            if (la.min < -90 || la.max > 90) continue;
            var score = 0;
            var m = Math.min(la.nums.length, lo.nums.length, 100);
            for (var k = 0; k < m; k++) if (isValidLonLat(lo.nums[k], la.nums[k])) score++;
            if (la.i < lo.i) score += 0.5;
            if (score > bestScore) { bestScore = score; best = { lat: la.i, lon: lo.i }; }
          }
        }
        if (best) { out.mode = 'deg'; out.lat = best.lat; out.lon = best.lon; out.confidence = bestScore >= 1 ? 0.6 : 0.4; out.warnings.push('Columns chosen from the data; please verify.'); }
      } else if (big.length >= 2) {
        var xs = big[0], ys = big[1];
        if (xs.max < ys.max) { /* easting is smaller than northing in Saudi UTM */ }
        else { var t = xs; xs = ys; ys = t; }
        out.mode = 'xy'; out.x = xs.i; out.y = ys.i; out.confidence = 0.4;
        var gd2 = guessCRSDetail(xs.nums, ys.nums);
        out.crs = gd2.crs;
        out.warnings.push(crsNote(gd2, out.crs) || 'Projected coordinates detected; please verify the coordinate system.');
      }
    }

    // label column
    var labelC = cols.filter(function (c) { return isLabelName(c.key) && c.n; })[0];
    if (!labelC) {
      labelC = cols.filter(function (c) {
        if (c.i === out.lat || c.i === out.lon || c.i === out.x || c.i === out.y || c.i === out.single) return false;
        if (!c.n || c.numFrac > 0.5) return false;
        var set = {}, u = 0;
        c.vals.forEach(function (v) { var s = String(v); if (!set[s]) { set[s] = 1; u++; } });
        return u / c.n > 0.6;
      })[0];
    }
    if (labelC) out.label = labelC.i;
    return out;
  }

  /** Apply detected columns to a row -> {lon, lat} | null. */
  function rowToLonLat(row, spec) {
    var lon, lat, ll;
    if (spec.mode === 'deg') {
      lat = parseCoordinate(row[spec.lat]); lon = parseCoordinate(row[spec.lon]);
      return isValidLonLat(lon, lat) ? { lon: lon, lat: lat } : null;
    }
    if (spec.mode === 'xy') {
      var x = toNumber(row[spec.x]), y = toNumber(row[spec.y]);
      ll = convertXY(x, y, spec.crs);
      return ll && isValidLonLat(ll.lon, ll.lat) ? ll : null;
    }
    if (spec.mode === 'single') {
      ll = parseLocationString(row[spec.single], spec.order);
      return ll && isValidLonLat(ll.lon, ll.lat) ? ll : null;
    }
    return null;
  }

  function bounds(points) {
    var b = { minLon: Infinity, minLat: Infinity, maxLon: -Infinity, maxLat: -Infinity };
    points.forEach(function (p) {
      if (p.lon < b.minLon) b.minLon = p.lon; if (p.lon > b.maxLon) b.maxLon = p.lon;
      if (p.lat < b.minLat) b.minLat = p.lat; if (p.lat > b.maxLat) b.maxLat = p.lat;
    });
    return points.length ? b : null;
  }

  return {
    KSA_BBOX: KSA_BBOX, HALF_CIRC: HALF_CIRC, toNumber: toNumber, parseCoordinate: parseCoordinate,
    isValidLonLat: isValidLonLat, inKSA: inKSA, nearKSA: nearKSA, mercatorToLonLat: mercatorToLonLat, lonLatToMercator: lonLatToMercator,
    utmToLonLat: utmToLonLat, lonLatToUtm: lonLatToUtm, convertXY: convertXY, crsLabel: crsLabel, crsToValue: crsToValue,
    crsFromValue: crsFromValue, guessCRS: guessCRS, guessCRSDetail: guessCRSDetail, crsNote: crsNote, parseLocationString: parseLocationString, detectColumns: detectColumns,
    rowToLonLat: rowToLonLat, bounds: bounds, isLatName: isLatName, isLonName: isLonName
  };
});
