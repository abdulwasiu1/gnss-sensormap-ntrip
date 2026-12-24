/* GNSS CORS SensorMap Tool Kit - shared helpers (no dependencies) */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  (root.__ksa = root.__ksa || {}).util = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DIGITS = {
    '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
    '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9'
  };

  /** Arabic-Indic digits and separators -> ASCII. */
  function normalizeDigits(s) {
    return String(s)
      .replace(/[٠-٩۰-۹]/g, function (c) { return DIGITS[c]; })
      .replace(/٫/g, '.')
      .replace(/٬/g, ',')
      .replace(/−/g, '-');
  }

  /** lower-case, keep latin letters, digits and Arabic letters only. */
  function normKey(s) {
    return String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9؀-ۿ]+/g, '');
  }

  var ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  function decodeEntities(s) {
    return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, function (m, e) {
      if (e[0] === '#') {
        var code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        try { return String.fromCodePoint(code); } catch (err) { return m; }
      }
      var v = ENTITIES[e.toLowerCase()];
      return v === undefined ? m : v;
    });
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function escapeXml(s) {
    return String(s == null ? '' : s)
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
      .replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c];
      });
  }

  function looksLikeHtml(s) {
    return typeof s === 'string' && s.length > 6 && /<\s*(br|b|i|td|tr|table|div|span|p|a|strong|li|ul|h\d)\b[^>]*>/i.test(s);
  }

  /** HTML -> plain text, block-level tags become line breaks, cells become " | ". */
  function stripTags(html) {
    return decodeEntities(
      String(html)
        .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
        .replace(/<\s*br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|tr|li|h\d|table|ul|ol)>/gi, '\n')
        .replace(/<\/t[dh]>\s*<t[dh][^>]*>/gi, ' | ')
        .replace(/<[^>]*>/g, '')
    ).replace(/[ \t ]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
  }

  /** Extract label/value pairs from an HTML fragment (tables, "Label: value" lines). */
  function htmlToPairs(html) {
    var pairs = [];
    var text = stripTags(html);
    var lines = text.split('\n');
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      if (line.indexOf(' | ') > -1) {
        var cells = line.split(' | ');
        if (cells.length === 2 && cells[0].length <= 60) { pairs.push([cells[0].replace(/[:：]\s*$/, '').trim(), cells[1].trim()]); continue; }
      }
      var m = /^([^:：=|]{1,50}?)\s*[:：=]\s*(.+)$/.exec(line);
      if (m) pairs.push([m[1].trim(), m[2].trim()]);
    }
    return pairs;
  }

  /** Parse many date shapes to epoch ms (ASP.NET /Date()/, ISO, dd/mm/yyyy, epoch). */
  function parseDateAny(v) {
    if (v == null || v === '') return null;
    if (v instanceof Date) return isNaN(v.getTime()) ? null : v.getTime();
    if (typeof v === 'number') {
      if (!isFinite(v)) return null;
      if (v > 1e11 && v < 1e14) return v;
      if (v > 1e9 && v <= 1e11) return v * 1000;
      return null;
    }
    var s = normalizeDigits(String(v)).trim();
    if (!s) return null;
    var m = /\/Date\((-?\d+)(?:[+-]\d{4})?\)\//.exec(s);
    if (m) return +m[1];
    m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i.exec(s);
    if (m) {
      var ms = m[7] ? Math.round(parseFloat('0.' + m[7]) * 1000) : 0;
      if (m[8]) return utcWithOffset(m, ms);
      return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0), ms).getTime();
    }
    m = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM|ص|م)?)?$/i.exec(s);
    if (m) {
      var a = +m[1], b = +m[2], day = a, mon = b;
      if (b > 12 && a <= 12) { day = b; mon = a; }
      var h = +(m[4] || 0);
      if (m[7]) { var pm = /pm|م/i.test(m[7]); if (pm && h < 12) h += 12; if (!pm && h === 12) h = 0; }
      return new Date(+m[3], mon - 1, day, h, +(m[5] || 0), +(m[6] || 0)).getTime();
    }
    if (/[a-z]{3}/i.test(s)) {
      var t = Date.parse(s);
      return isNaN(t) ? null : t;
    }
    return null;
  }
  function pad(n) { n = String(n); return n.length < 2 ? '0' + n : n; }
  function utcWithOffset(m, ms) {
    var base = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0), ms);
    var tz = m[8];
    if (/^z$/i.test(tz)) return base;
    var sign = tz[0] === '-' ? -1 : 1;
    var digits = tz.replace(/[^0-9]/g, '');
    var off = (+digits.slice(0, 2)) * 60 + (+digits.slice(2, 4) || 0);
    return base - sign * off * 60000;
  }

  /** "1.2 s", "350 ms", "00:00:03", "2 min", "1d 2h" -> seconds. Plain numbers return null. */
  function parseDurationString(v) {
    if (v == null) return null;
    var s = normalizeDigits(String(v)).trim().toLowerCase();
    if (!s) return null;
    var m = /^(\d{1,3}):(\d{2}):(\d{2})(?:\.(\d+))?$/.exec(s);
    if (m) return (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) + (m[4] ? parseFloat('0.' + m[4]) : 0);
    m = /^(\d{1,2}):(\d{2})(?:\.(\d+))?$/.exec(s);
    if (m) return (+m[1]) * 60 + (+m[2]) + (m[3] ? parseFloat('0.' + m[3]) : 0);
    var re = /(-?\d+(?:[.,]\d+)?)\s*(milliseconds?|millisecs?|msecs?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|ثانية|ثواني|ثانيه|دقيقة|دقائق|دقيقه|ساعة|ساعات|ساعه|يوم|أيام|ث|د|س)(?![a-z])/g;
    var total = 0, found = false, x;
    while ((x = re.exec(s))) {
      var mult = unitSeconds(x[2]);
      if (mult == null) continue;
      found = true;
      var q = parseFloat(x[1].replace(',', '.'));
      total += mult < 1 ? q / Math.round(1 / mult) : q * mult; // divide for ms: 350 / 1000 is exact, 350 * 0.001 is not
    }
    return found ? total : null;
  }
  /** Seconds per unit word (null when unknown). */
  function unitSeconds(u) {
    u = String(u || '').toLowerCase();
    if (/^(ms|msec|msecs|millisec|millisecs|millisecond|milliseconds)$/.test(u)) return 0.001;
    if (/^(s|sec|secs|second|seconds|ثانية|ثانيه|ثواني|ث)$/.test(u)) return 1;
    if (/^(m|min|mins|minute|minutes|دقيقة|دقيقه|دقائق|د)$/.test(u)) return 60;
    if (/^(h|hr|hrs|hour|hours|ساعة|ساعه|ساعات|س)$/.test(u)) return 3600;
    if (/^(d|day|days|يوم|أيام)$/.test(u)) return 86400;
    return null;
  }

  /** Flatten nested JSON into a single-level object of primitives. */
  function flatten(obj, opts) {
    opts = opts || {};
    var maxDepth = opts.maxDepth == null ? 3 : opts.maxDepth;
    var out = Object.create(null);
    (function walk(v, prefix, depth) {
      if (v == null) { if (prefix) out[prefix] = null; return; }
      var t = typeof v;
      if (t === 'string') {
        if (looksLikeHtml(v)) {
          out[prefix] = stripTags(v).replace(/\s*\n\s*/g, ' / ').slice(0, 400);
          var pairs = htmlToPairs(v);
          for (var i = 0; i < pairs.length && i < 40; i++) {
            var k = 'info.' + pairs[i][0];
            if (!(k in out)) out[k] = pairs[i][1];
          }
        } else out[prefix] = v;
        return;
      }
      if (t === 'number' || t === 'boolean') { out[prefix] = v; return; }
      if (t !== 'object') return;
      if (v instanceof Date) { out[prefix] = v.toISOString(); return; }
      if (Array.isArray(v)) {
        var prim = v.every(function (x) { return x == null || typeof x !== 'object'; });
        if (prim) out[prefix] = v.slice(0, 30).join(', ');
        else if (depth < maxDepth && v.length <= 3) v.forEach(function (x, i) { walk(x, prefix + '[' + i + ']', depth + 1); });
        else { try { out[prefix] = JSON.stringify(v).slice(0, 300); } catch (e) { /* ignore */ } }
        return;
      }
      if (depth >= maxDepth) { try { out[prefix] = JSON.stringify(v).slice(0, 300); } catch (e) { /* ignore */ } return; }
      var keys = Object.keys(v);
      for (var j = 0; j < keys.length && j < 200; j++) walk(v[keys[j]], prefix ? prefix + '.' + keys[j] : keys[j], depth + 1);
    })(obj, opts.prefix || '', 0);
    return out;
  }

  function uniq(arr) { return Array.from(new Set(arr)); }

  /** Column names made unique (ignoring case) and kept clear of the names in `taken`.
   *  A clashing name gets `suffix` added, then `suffix` plus a number. Order and length are kept. */
  function uniqueNames(names, taken, suffix) {
    var seen = Object.create(null);
    (taken || []).forEach(function (t) { seen[String(t).toLowerCase()] = 1; });
    return (names || []).map(function (raw) {
      var name = String(raw == null ? '' : raw), cand = name, n = 1;
      while (seen[cand.toLowerCase()]) { cand = name + suffix + (n > 1 ? n : ''); n++; }
      seen[cand.toLowerCase()] = 1;
      return cand;
    });
  }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  function sanitizeFileName(s, fallback) {
    var t = String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/\s+/g, '_').replace(/^\.+/, '').slice(0, 80);
    return t || fallback || 'export';
  }

  function isoDate(d) { d = d || new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }

  return {
    normalizeDigits: normalizeDigits, normKey: normKey, decodeEntities: decodeEntities, escapeHtml: escapeHtml,
    escapeXml: escapeXml, looksLikeHtml: looksLikeHtml, stripTags: stripTags, htmlToPairs: htmlToPairs,
    parseDateAny: parseDateAny, parseDurationString: parseDurationString, unitSeconds: unitSeconds, flatten: flatten, uniq: uniq,
    uniqueNames: uniqueNames, sleep: sleep, clamp: clamp, sanitizeFileName: sanitizeFileName, isoDate: isoDate, pad: pad
  };
});
