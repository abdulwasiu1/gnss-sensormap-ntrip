/* GNSS CORS SensorMap Tool Kit - XLSX reader and writer (no dependencies; uses regex scanning, so it also runs in Node).
 *   openXlsx(bytes)      -> { sheets:[{name, hidden, index}], readSheet(index) -> Promise<rows[][]> }
 *   writeXlsx(workbook)  -> Promise<Uint8Array>
 * Legacy binary .xls is detected and reported (it is a different format).
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module.exports;
  var zip = isNode ? require('./zip.js') : root.__ksa.zip;
  var util = isNode ? require('./util.js') : root.__ksa.util;
  var api = factory(zip, util);
  if (isNode) module.exports = api;
  (root.__ksa = root.__ksa || {}).xlsx = api;
})(typeof self !== 'undefined' ? self : this, function (zip, util) {
  'use strict';

  var MAX_ROWS = 1048576;
  var dec = new TextDecoder('utf-8');

  /* ------------------------------------------------------------ reading helpers */

  function attrs(tag) {
    var out = {}, re = /([\w:.\-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g, m;
    while ((m = re.exec(tag))) out[m[1]] = util.decodeEntities(m[2] !== undefined ? m[2] : m[3]);
    return out;
  }
  function unescapeXlsx(s) {
    // Excel stores control characters as _xHHHH_
    return s.replace(/_x([0-9A-Fa-f]{4})_/g, function (m, h) { return String.fromCharCode(parseInt(h, 16)); });
  }
  function textRuns(xml) {
    xml = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').replace(/<phoneticPr\b[^>]*\/>/g, '');
    var out = '', re = /<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g, m;
    while ((m = re.exec(xml))) out += m[1] === undefined ? '' : m[1];
    return unescapeXlsx(util.decodeEntities(out));
  }
  function colToIndex(letters) {
    var n = 0;
    for (var i = 0; i < letters.length; i++) n = n * 26 + (letters.charCodeAt(i) - 64);
    return n - 1;
  }
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }

  var BUILTIN_DATE_FMT = {};
  [14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58].forEach(function (i) { BUILTIN_DATE_FMT[i] = true; });
  function isDateFormatCode(code) {
    if (!code) return false;
    var c = String(code).replace(/"[^"]*"/g, '').replace(/\\./g, '').replace(/\[(?!\s*(?:h+|m+|s+)\s*\])[^\]]*\]/gi, '');
    return /[dmyhs]/i.test(c) && !/^(general|@)$/i.test(c.trim());
  }
  function serialToText(serial, date1904) {
    if (!isFinite(serial)) return null;
    var base = date1904 ? Date.UTC(1904, 0, 1) : (serial < 61 ? Date.UTC(1899, 11, 31) : Date.UTC(1899, 11, 30));
    var ms = base + Math.round(serial * 86400000);
    var d = new Date(ms);
    var ymd = d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
    var hasTime = Math.abs(serial - Math.floor(serial)) > 1e-9;
    return hasTime ? ymd + ' ' + pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes()) + ':' + pad2(d.getUTCSeconds()) : ymd;
  }

  /* ------------------------------------------------------------ reading */

  async function openXlsx(input) {
    var bytes = zip.toBytes(input);
    if (bytes.length >= 8 && bytes[0] === 0xD0 && bytes[1] === 0xCF && bytes[2] === 0x11 && bytes[3] === 0xE0) {
      throw new Error('This is an old Excel (.xls) file. In Excel choose File, then Save As, and pick "Excel Workbook (.xlsx)" or "CSV UTF-8". Then add the file again.');
    }
    if (!(bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4B)) throw new Error('This file is not an Excel .xlsx workbook.');
    var z = zip.readZip(bytes), byName = {};
    z.entries.forEach(function (e) { byName[e.name.replace(/^\//, '').toLowerCase()] = e; });
    async function text(name) {
      var e = byName[String(name).replace(/^\//, '').toLowerCase()];
      return e ? dec.decode(await zip.extract(z, e)) : null;
    }
    var wb = await text('xl/workbook.xml');
    if (!wb) throw new Error('This file is not a valid .xlsx workbook (xl/workbook.xml is missing).');
    var rels = (await text('xl/_rels/workbook.xml.rels')) || '';
    var relMap = {}, m, re = /<Relationship\b[^>]*>/g;
    while ((m = re.exec(rels))) { var a = attrs(m[0]); if (a.Id) relMap[a.Id] = a.Target; }
    var date1904 = /<workbookPr\b[^>]*date1904\s*=\s*["'](?:1|true)["']/i.test(wb);
    var sheets = [];
    re = /<sheet\b[^>]*>/g;
    while ((m = re.exec(wb))) {
      var sa = attrs(m[0]);
      var rid = sa['r:id'] || sa['R:id'] || sa.id;
      var target = relMap[rid];
      if (!target) continue;
      var path = /^\//.test(target) ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '');
      sheets.push({ name: sa.name || 'Sheet' + (sheets.length + 1), hidden: /hidden/i.test(sa.state || ''), index: sheets.length, path: path });
    }
    if (!sheets.length) throw new Error('This workbook has no readable sheets.');

    var shared = null, dateStyles = null;
    async function loadShared() {
      if (shared) return shared;
      shared = [];
      var xml = await text('xl/sharedStrings.xml');
      if (xml) {
        var r2 = /<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g, mm;
        while ((mm = r2.exec(xml))) shared.push(mm[1] === undefined ? '' : textRuns(mm[1]));
      }
      return shared;
    }
    async function loadStyles() {
      if (dateStyles) return dateStyles;
      dateStyles = [];
      var xml = await text('xl/styles.xml');
      if (!xml) return dateStyles;
      var custom = {}, nm, r3 = /<numFmt\b[^>]*>/g;
      while ((nm = r3.exec(xml))) { var na = attrs(nm[0]); if (na.numFmtId) custom[na.numFmtId] = na.formatCode; }
      var blk = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml);
      if (blk) {
        var r4 = /<xf\b[^>]*>/g, xm;
        while ((xm = r4.exec(blk[1]))) {
          var xa = attrs(xm[0]), id = +xa.numFmtId || 0;
          dateStyles.push(!!(BUILTIN_DATE_FMT[id] || (custom[id] && isDateFormatCode(custom[id]))));
        }
      }
      return dateStyles;
    }

    async function readSheet(index, opts) {
      opts = opts || {};
      var maxRows = opts.maxRows || MAX_ROWS;
      var sh = sheets[index];
      if (!sh) throw new Error('Sheet not found.');
      var xml = await text(sh.path);
      if (xml == null) throw new Error('Sheet "' + sh.name + '" is missing from the file.');
      var sst = await loadShared(), dst = await loadStyles();
      var rows = [], rowRe = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g, rm, seq = 0, truncated = false;
      while ((rm = rowRe.exec(xml))) {
        var ra = attrs(rm[1]);
        var rIdx = ra.r ? (+ra.r - 1) : seq;
        seq = rIdx + 1;
        if (rIdx >= maxRows) { truncated = true; break; }
        if (rm[2] === undefined) continue;
        var cells = [], cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g, cm, cSeq = 0;
        while ((cm = cellRe.exec(rm[2]))) {
          var ca = attrs(cm[1]), cIdx = cSeq;
          if (ca.r) { var lm = /^([A-Za-z]+)/.exec(ca.r); if (lm) cIdx = colToIndex(lm[1].toUpperCase()); }
          cSeq = cIdx + 1;
          var inner = cm[2] === undefined ? '' : cm[2], val = null, t = ca.t || 'n';
          var vm = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner);
          if (t === 's') { if (vm) val = sst[+vm[1]]; if (val === undefined) val = null; }
          else if (t === 'inlineStr') { var im = /<is\b[^>]*>([\s\S]*?)<\/is>/.exec(inner); val = im ? textRuns(im[1]) : null; }
          else if (t === 'str') val = vm ? unescapeXlsx(util.decodeEntities(vm[1])) : null;
          else if (t === 'b') val = vm ? vm[1] === '1' : null;
          else if (t === 'e') val = null;
          else if (t === 'd') val = vm ? vm[1] : null;
          else if (vm && vm[1] !== '') {
            var num = parseFloat(vm[1]);
            if (isFinite(num)) val = (ca.s != null && dst[+ca.s]) ? serialToText(num, date1904) : num;
          }
          if (val === '' || val === undefined) val = null;
          if (val !== null) { while (cells.length < cIdx) cells.push(null); cells[cIdx] = val; }
        }
        if (cells.length) { while (rows.length < rIdx) rows.push([]); rows[rIdx] = cells; }
      }
      Object.defineProperty(rows, 'truncated', { value: truncated, enumerable: false });
      return rows;
    }
    return { sheets: sheets.map(function (s) { return { name: s.name, hidden: s.hidden, index: s.index }; }), readSheet: readSheet };
  }

  /* ------------------------------------------------------------ writing */

  var STYLE_IDS = { header: 1, active: 2, latency: 3, inactive: 4, unknown: 5, num2: 6, wrap: 7 };

  function colLetter(i) {
    var s = '';
    i++;
    while (i > 0) { var r = (i - 1) % 26; s = String.fromCharCode(65 + r) + s; i = Math.floor((i - 1) / 26); }
    return s;
  }
  function safeSheetName(name, used) {
    var s = String(name || 'Sheet').replace(/[\\\/?*\[\]:]/g, '_').replace(/^'+|'+$/g, '').slice(0, 31) || 'Sheet';
    var base = s, n = 2;
    while (used[s.toLowerCase()]) { var suf = ' (' + (n++) + ')'; s = base.slice(0, 31 - suf.length) + suf; }
    used[s.toLowerCase()] = true;
    return s;
  }

  function stylesXml() {
    function fill(rgb) { return '<fill><patternFill patternType="solid"><fgColor rgb="FF' + rgb + '"/><bgColor indexed="64"/></patternFill></fill>'; }
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<numFmts count="1"><numFmt numFmtId="164" formatCode="0.00"/></numFmts>' +
      '<fonts count="3"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font>' +
      '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font>' +
      '<font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>' +
      '<fills count="8"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
      fill('1F3A47') + fill('D3EBDD') + fill('FBE7BF') + fill('F6D1CC') + fill('E4E8EA') + '</fills>' +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="8">' +
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
      '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"><alignment vertical="center"/></xf>' +
      '<xf numFmtId="0" fontId="2" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1"/>' +
      '<xf numFmtId="0" fontId="2" fillId="4" borderId="0" xfId="0" applyFont="1" applyFill="1"/>' +
      '<xf numFmtId="0" fontId="2" fillId="5" borderId="0" xfId="0" applyFont="1" applyFill="1"/>' +
      '<xf numFmtId="0" fontId="2" fillId="6" borderId="0" xfId="0" applyFont="1" applyFill="1"/>' +
      '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>' +
      '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
  }

  function cellXml(ref, value, style) {
    var s = style ? ' s="' + STYLE_IDS[style] + '"' : '';
    if (value == null || value === '') return s ? '<c r="' + ref + '"' + s + '/>' : '';
    if (typeof value === 'number') return isFinite(value) ? '<c r="' + ref + '"' + s + '><v>' + value + '</v></c>' : '';
    if (typeof value === 'boolean') return '<c r="' + ref + '"' + s + ' t="b"><v>' + (value ? 1 : 0) + '</v></c>';
    var str = typeof value === 'string' ? value : (value instanceof Date ? value.toISOString() : String(value));
    return '<c r="' + ref + '"' + s + ' t="inlineStr"><is><t xml:space="preserve">' + util.escapeXml(str) + '</t></is></c>';
  }

  function sheetXml(sh) {
    var cols = sh.columns || [], rows = sh.rows || [];
    var nCols = Math.max(cols.length, rows.reduce(function (m, r) { return Math.max(m, r.length); }, 0));
    var out = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'];
    var lastRow = rows.length + (cols.length ? 1 : 0);
    out.push('<dimension ref="A1:' + colLetter(Math.max(nCols - 1, 0)) + Math.max(lastRow, 1) + '"/>');
    out.push('<sheetViews><sheetView workbookViewId="0"' + (sh.rtl ? ' rightToLeft="1"' : '') + '>' + (cols.length && sh.freezeHeader !== false ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft"/>' : '') + '</sheetView></sheetViews>');
    out.push('<sheetFormatPr defaultRowHeight="15"/>');
    if (nCols) {
      out.push('<cols>');
      for (var c = 0; c < nCols; c++) {
        var w = cols[c] && cols[c].width ? cols[c].width : estimateWidth(cols[c] && cols[c].header, rows, c);
        out.push('<col min="' + (c + 1) + '" max="' + (c + 1) + '" width="' + w + '" customWidth="1"/>');
      }
      out.push('</cols>');
    }
    out.push('<sheetData>');
    var rn = 1;
    if (cols.length) {
      out.push('<row r="1" ht="22" customHeight="1">');
      cols.forEach(function (col, i) { out.push(cellXml(colLetter(i) + '1', col.header, 'header')); });
      out.push('</row>');
      rn = 2;
    }
    for (var r = 0; r < rows.length; r++, rn++) {
      var row = rows[r], cells = [];
      for (var k = 0; k < row.length; k++) {
        var v = row[k], st = null;
        if (v && typeof v === 'object' && !(v instanceof Date) && 'v' in v) { st = v.s || null; v = v.v; }
        cells.push(cellXml(colLetter(k) + rn, v, st));
      }
      out.push('<row r="' + rn + '">' + cells.join('') + '</row>');
    }
    out.push('</sheetData>');
    if (cols.length && sh.autofilter !== false && rows.length) out.push('<autoFilter ref="A1:' + colLetter(nCols - 1) + (rows.length + 1) + '"/>');
    out.push('</worksheet>');
    return out.join('');
  }
  function estimateWidth(header, rows, c) {
    var max = header ? String(header).length + 2 : 8;
    for (var i = 0; i < rows.length && i < 200; i++) {
      var v = rows[i][c];
      if (v && typeof v === 'object' && !(v instanceof Date) && 'v' in v) v = v.v;
      if (v != null) { var l = String(v).length; if (l > max) max = l; }
    }
    return Math.max(8, Math.min(60, max + 2));
  }

  /** workbook: { sheets: [{ name, columns:[{header,width?}], rows:[[value | {v, s}]], rtl?, freezeHeader?, autofilter? }], creator? } */
  async function writeXlsx(workbook) {
    var sheets = workbook.sheets || [], used = {}, names = sheets.map(function (s) { return safeSheetName(s.name, used); });
    var ct = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
      sheets.map(function (s, i) { return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'; }).join('') + '</Types>';
    var rootRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>';
    var wbXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>' +
      names.map(function (n, i) { return '<sheet name="' + util.escapeXml(n) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>'; }).join('') + '</sheets></workbook>';
    var wbRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheets.map(function (s, i) { return '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>'; }).join('') +
      '<Relationship Id="rId' + (sheets.length + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>';
    var now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    var core = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
      '<dc:creator>' + util.escapeXml(workbook.creator || 'KSA CORS Toolkit') + '</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">' + now + '</dcterms:created></cp:coreProperties>';
    var entries = [
      { name: '[Content_Types].xml', data: ct }, { name: '_rels/.rels', data: rootRels },
      { name: 'docProps/core.xml', data: core },
      { name: 'xl/workbook.xml', data: wbXml }, { name: 'xl/_rels/workbook.xml.rels', data: wbRels },
      { name: 'xl/styles.xml', data: stylesXml() }
    ];
    sheets.forEach(function (s, i) { entries.push({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', data: sheetXml(s) }); });
    return zip.makeZip(entries, { compress: true });
  }

  return { openXlsx: openXlsx, writeXlsx: writeXlsx, colLetter: colLetter, serialToText: serialToText, isDateFormatCode: isDateFormatCode };
});
