/* GNSS CORS SensorMap Tool Kit - CSV / delimited text reader and writer */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  (root.__ksa = root.__ksa || {}).csv = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /** Decode file bytes: BOMs, strict UTF-8, then Windows-1256 (Arabic) / Windows-1252. */
  function decodeBytes(bytes) {
    var u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (u8.length >= 3 && u8[0] === 0xEF && u8[1] === 0xBB && u8[2] === 0xBF) return new TextDecoder('utf-8').decode(u8.subarray(3));
    if (u8.length >= 2 && u8[0] === 0xFF && u8[1] === 0xFE) return new TextDecoder('utf-16le').decode(u8.subarray(2));
    if (u8.length >= 2 && u8[0] === 0xFE && u8[1] === 0xFF) return new TextDecoder('utf-16be').decode(u8.subarray(2));
    try { return new TextDecoder('utf-8', { fatal: true }).decode(u8); } catch (e) { /* not UTF-8 */ }
    try {
      var ar = new TextDecoder('windows-1256').decode(u8);
      var arabic = (ar.match(/[؀-ۿ]/g) || []).length;
      if (arabic > 0 && arabic / Math.max(1, ar.length) > 0.02) return ar;
    } catch (e) { /* ignore */ }
    try { return new TextDecoder('windows-1252').decode(u8); } catch (e) { return new TextDecoder('utf-8').decode(u8); }
  }

  function detectDelimiter(text) {
    var cands = [',', ';', '\t', '|'];
    var lines = text.split(/\r\n|\n|\r/).filter(function (l) { return l.trim().length; }).slice(0, 15);
    var best = ',', bestScore = -1;
    cands.forEach(function (d) {
      var counts = lines.map(function (l) { return countOutsideQuotes(l, d); });
      if (!counts.length) return;
      var first = counts[0];
      if (first === 0) return;
      var consistent = counts.filter(function (c) { return c === first; }).length / counts.length;
      var score = consistent * 100 + Math.min(first, 20);
      if (score > bestScore) { bestScore = score; best = d; }
    });
    return best;
  }
  function countOutsideQuotes(line, d) {
    var n = 0, q = false;
    for (var i = 0; i < line.length; i++) {
      var c = line[i];
      if (c === '"') q = !q;
      else if (c === d && !q) n++;
    }
    return n;
  }

  /** RFC-4180 style parser. Returns array of rows (arrays of strings). */
  function parseCSV(text, delimiter) {
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    var d = delimiter || detectDelimiter(text);
    var rows = [], row = [], field = '', i = 0, n = text.length, inQ = false;
    while (i < n) {
      var c = text[i];
      if (inQ) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
          inQ = false; i++; continue;
        }
        field += c; i++; continue;
      }
      if (c === '"' && field === '') { inQ = true; i++; continue; }
      if (c === d) { row.push(field); field = ''; i++; continue; }
      if (c === '\r') { if (text[i + 1] === '\n') i++; row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
      if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
      field += c; i++;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return { rows: rows, delimiter: d };
  }

  /** Rows -> {headers, rows}. Header = first row with 2+ filled cells (or 1 if single column). */
  function toTable(rows) {
    var clean = rows.filter(function (r) { return r.some(function (c) { return c !== '' && c != null && String(c).trim() !== ''; }); });
    if (!clean.length) return { headers: [], rows: [] };
    var width = 0;
    clean.forEach(function (r) { if (r.length > width) width = r.length; });
    var hdr = clean[0];
    var seen = {};
    var headers = [];
    for (var i = 0; i < width; i++) {
      var h = hdr[i] == null ? '' : String(hdr[i]).trim();
      if (!h) h = 'Column ' + (i + 1);
      var base = h, k = 2;
      while (seen[h.toLowerCase()]) h = base + '_' + (k++);
      seen[h.toLowerCase()] = 1;
      headers.push(h);
    }
    var body = clean.slice(1).map(function (r) {
      var o = [];
      for (var j = 0; j < width; j++) o.push(r[j] == null ? '' : (typeof r[j] === 'string' ? r[j].trim() : r[j]));
      return o;
    });
    return { headers: headers, rows: body };
  }

  function readCSVBytes(bytes) {
    var text = decodeBytes(bytes);
    var parsed = parseCSV(text);
    var t = toTable(parsed.rows);
    t.delimiter = parsed.delimiter;
    return t;
  }

  function csvEscape(v, d) {
    if (v == null) return '';
    var s = typeof v === 'string' ? v : String(v);
    // Quoting alone does not stop spreadsheet formula execution. Keep genuine
    // signed numbers usable as coordinates, and neutralize executable text.
    if (typeof v === 'string' && /^[\s\uFEFF]*[=+@-]/.test(s) && !/^\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?\s*$/i.test(s)) s = "'" + s;
    if (s.indexOf(d) > -1 || /["\r\n]/.test(s) || /^\s|\s$/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }
  /** Build CSV text (UTF-8 BOM so Excel shows Arabic correctly). */
  function toCSV(headers, rows, opts) {
    opts = opts || {};
    var d = opts.delimiter || ',';
    var lines = [headers.map(function (h) { return csvEscape(h, d); }).join(d)];
    rows.forEach(function (r) { lines.push(r.map(function (v) { return csvEscape(v, d); }).join(d)); });
    return (opts.bom === false ? '' : '﻿') + lines.join('\r\n') + '\r\n';
  }

  return { decodeBytes: decodeBytes, detectDelimiter: detectDelimiter, parseCSV: parseCSV, toTable: toTable, readCSVBytes: readCSVBytes, toCSV: toCSV };
});
