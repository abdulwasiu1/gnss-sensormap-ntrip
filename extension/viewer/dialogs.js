import {workspaceEpoch} from './workspace-store.js';
import { importWorker } from './worker-client.js';
import { importVectors } from './vector-import.js';
/* Dialogs: adding a CSV / Excel file as a layer, and exporting stations (shapefile, health report, GeoJSON).
 * File and page text only ever goes into the page with textContent. */
import { h, append, clear, fmtNum, fmtCoord, plural, toast, download, CAT_LABEL, glyph } from './dom.js';
import { S, actions, layersLib } from './state.js';

const ksa = window.__ksa;
const geo = ksa.geo, exporter = ksa.exporter, shapefile = ksa.shapefile, util = ksa.util, store = ksa.store;

const MAX_FILE_BYTES = 512 * 1024 * 1024;
const pause = () => new Promise((r) => setTimeout(r, 30));       // lets a status message paint before heavy work (rAF would stall in a background tab)

/* ------------------------------------------------------------------ dialog shell */

function shell(titleText, className) {
  const id = 'dlg' + Math.random().toString(36).slice(2, 8);
  const body = h('div', { class: 'dlg-body' });
  const dlg = h('dialog', { class: 'dlg ' + (className || ''), 'aria-labelledby': id }, h('h2', { class: 'dlg-title', id, text: titleText }), body);
  // Close on a click on the backdrop, but not when a text selection started inside and ended outside.
  let downOnBackdrop = false;
  dlg.addEventListener('mousedown', (e) => { downOnBackdrop = e.target === dlg; });
  dlg.addEventListener('click', (e) => { if (e.target === dlg && downOnBackdrop) dlg.close('dismiss'); });
  document.body.appendChild(dlg);
  const done = new Promise((resolve) => dlg.addEventListener('close', () => { const v = dlg.returnValue; dlg.remove(); resolve(v || 'dismiss'); }, { once: true }));
  dlg.showModal();
  return { dlg, body, done, setTitle: (t) => { dlg.querySelector('.dlg-title').textContent = t; } };
}

function sizeText(n) {
  if (n >= 1048576) return (Math.round(n / 104857.6) / 10) + ' MB';
  return Math.max(1, Math.round(n / 1024)) + ' KB';
}

/* ------------------------------------------------------------------ import */

const LEGACY_CRS_OPTIONS = [['wgs84', 'Degrees (X is longitude, Y is latitude)'], ['merc', 'Web Mercator (EPSG:3857)'], ['utm36n', 'UTM zone 36N'], ['utm37n', 'UTM zone 37N'], ['utm38n', 'UTM zone 38N'], ['utm39n', 'UTM zone 39N'], ['utm40n', 'UTM zone 40N']];

const CRS_OPTIONS = [['unknown','Choose the source CRS'],['wgs84','WGS84 longitude / latitude'],['merc','Web Mercator EPSG:3857'],...Array.from({length:60},(_,i)=>i+1).flatMap(z=>[['utm'+z+'n','WGS84 / UTM '+z+'N'],['utm'+z+'s','WGS84 / UTM '+z+'S']])];

/** Take files chosen with the picker or dropped on the page, one dialog per file (or per sheet choice). */
export async function openImport(fileList) {
  actions.defaultBackground?.();
  const files = Array.from(fileList || []).filter(Boolean);
  for (let i = 0; i < files.length; i++) {
    if(S.layers.length>=10){toast('The limit is 10 imported layers. Remove a layer before adding another.','error');break;}
    const vector = /\.(?:geojson|json|kml|kmz|zip|shp|dwg|dxf)$/i.test(files[i].name);
    const r = vector ? await importVectors(files[i]) : await importOne(files[i], i, files.length);
    if (r === 'stop') break;
  }
}

function sampleCount(table, spec) {
  const total = table.totalRows||table.rows.length, step = Math.max(1, Math.ceil(table.rows.length / 4000));
  let checked = 0, ok = 0, inside = 0, first = null;
  for (let i = 0; i < table.rows.length; i += step) {
    checked++;
    const ll = geo.rowToLonLat(table.rows[i], spec);
    if (ll) { ok++; if (geo.nearKSA(ll.lon, ll.lat)) inside++; if (!first) first = ll; }
  }
  return { total, checked, ok, inside, first, exact: step === 1 && total === table.rows.length };
}

function importOne(file, index, total) {
  const importEpoch=workspaceEpoch();
  const worker=importWorker();
  const multi = total > 1;
  const sh = shell(multi ? 'Add to the map (' + (index + 1) + ' of ' + total + ')' : 'Add to the map', 'dlg-import');
  const { dlg, body } = sh;
  const st = { parsed: null, sheet: 0, table: null, spec: null, warnings: [], busy: false, nameTouched: false, name: '' };
  let result = 'skip';

  const head = h('p', { class: 'dlg-file' }, h('strong', { text: file.name }), h('span', { class: 'muted', text: ' ' + sizeText(file.size) }));
  const content = h('div', { class: 'dlg-content' });
  const foot = h('div', { class: 'dlg-foot' });
  body.append(head, content, foot);

  const cancelAll = () => h('button', { type: 'button', class: 'btn', onclick: () => dlg.close('stop') }, multi ? 'Cancel all' : 'Cancel');
  const skip = () => (multi ? h('button', { type: 'button', class: 'btn', onclick: () => dlg.close('skip') }, 'Skip this file') : null);

  function setStatus(text) {
    clear(content).append(h('p', { class: 'status', role: 'status', text }));
    clear(foot).append(cancelAll());
  }

  function showError(e) {
    const msg = e && e.message ? e.message : String(e);
    clear(content).append(h('p', { class: 'error', role: 'alert', text: msg }));
    append(clear(foot), multi
      ? [cancelAll(), h('button', { type: 'button', class: 'btn primary', onclick: () => dlg.close('skip') }, 'Next file')]
      : [h('button', { type: 'button', class: 'btn primary', onclick: () => dlg.close('stop') }, 'Close')]);
  }

  /* ---- the form for one sheet / table */
  function renderForm() {
    const table = st.table, sheets = st.parsed.sheets;
    const baseName = file.name.replace(/\.[^.]+$/, '');
    const sheetName = sheets[st.sheet].name;
    const autoName = sheets.length > 1 ? baseName + ' (' + sheetName + ')' : baseName;
    if (!st.nameTouched) st.name = autoName;

    const nameInput = h('input', { type: 'text', class: 'input', value: st.name, 'aria-label': 'Layer name', maxlength: '80', oninput: () => { st.nameTouched = true; st.name = nameInput.value; } });
    const rows = [h('label', { class: 'field' }, h('span', { text: 'Layer name' }), nameInput)];

    if (sheets.length > 1) {
      const sel = h('select', { class: 'input', 'aria-label': 'Sheet', onchange: () => { selectSheet(+sel.value); } },
        sheets.map((s, i) => h('option', { value: String(i), text: s.name + (s.hidden ? ' (hidden)' : '') })));
      sel.value = String(st.sheet);
      rows.push(h('label', { class: 'field' }, h('span', { text: 'Sheet' }), sel));
    }

    const form = h('form', { class: 'dlg-form', novalidate: true, onsubmit: (e) => { e.preventDefault(); add(); } }, rows);

    if (!table) {
      form.append(h('p', { class: 'note', text: sheets.length > 1 ? 'This sheet has no data rows. Choose another sheet.' : 'No rows were found in this file.' }));
      clear(content).append(form);
      append(clear(foot), [cancelAll(), skip(), h('button', { type: 'button', class: 'btn primary', disabled: true }, 'Add to the map')]);
      return;
    }

    /* coordinate controls: all are created once so values survive a change of mode */
    const spec = st.spec;
    const colSel = (label, key, none) => {
      const sel = h('select', { class: 'input', 'aria-label': label, onchange: refresh },
        h('option', { value: '-1', text: none || 'Choose a column' }), table.headers.map((hd, i) => h('option', { value: String(i), text: hd })));
      sel.value = String(spec[key]);
      return sel;
    };
    const crsVal = geo.crsToValue(spec.crs);
    const crsOpts = CRS_OPTIONS.some((o) => o[0] === crsVal) ? CRS_OPTIONS : CRS_OPTIONS.concat([[crsVal, geo.crsLabel(spec.crs)]]);
    const ctl = {
      mode: h('select', { class: 'input', 'aria-label': 'How the coordinates are stored', onchange: () => { drawCoordFields(); refresh(); } },
        h('option', { value: 'deg', text: 'Latitude and longitude columns' }), h('option', { value: 'xy', text: 'X and Y columns (UTM or Web Mercator)' }), h('option', { value: 'single', text: 'One column with both' })),
      lat: colSel('Latitude column', 'lat'), lon: colSel('Longitude column', 'lon'),
      x: colSel('X (easting) column', 'x'), y: colSel('Y (northing) column', 'y'),
      crs: h('select', { class: 'input', 'aria-label': 'Coordinate system', onchange: refresh }, crsOpts.map((o) => h('option', { value: o[0], text: o[1] }))),
      single: colSel('Column with both', 'single'),
      order: h('select', { class: 'input', 'aria-label': 'Order in that column', onchange: refresh }, h('option', { value: 'latlon', text: 'Latitude first' }), h('option', { value: 'lonlat', text: 'Longitude first' })),
      label: colSel('Label points with', 'label', 'No labels')
    };
    ctl.mode.value = spec.mode; ctl.crs.value = crsVal; ctl.order.value = spec.order || 'latlon';

    const fieldBox = h('div', { class: 'coord-form' });
    const wrap = (text, el, wide) => h('label', { class: 'field' + (wide ? ' wide' : '') }, h('span', { text }), el);
    function drawCoordFields() {
      clear(fieldBox);
      const m = ctl.mode.value;
      if (m === 'deg') fieldBox.append(wrap('Latitude column', ctl.lat), wrap('Longitude column', ctl.lon));
      if (m === 'xy') fieldBox.append(wrap('X (easting) column', ctl.x), wrap('Y (northing) column', ctl.y), wrap('Coordinate system', ctl.crs, true));
      if (m === 'single') fieldBox.append(wrap('Column with both', ctl.single), wrap('Order', ctl.order));
    }
    drawCoordFields();

    form.append(h('fieldset', { class: 'dlg-set' }, h('legend', { text: 'Where are the coordinates?' }), wrap('Coordinates are stored as', ctl.mode), fieldBox), wrap('Label points with (optional)', ctl.label));

    const result_ = h('div', { class: 'import-result', 'aria-live': 'polite' });
    form.append(result_);

    /* preview of the first rows, with the columns in use marked */
    const shownCols = Math.min(table.headers.length, 40);
    const cell = (tag, v, i) => h(tag, { dataset: { col: i }, text: (() => { const t = v == null ? '' : String(v); return t.length > 32 ? t.slice(0, 32) + '…' : t; })() });
    const preview = h('div', { class: 'preview', tabindex: '0', role: 'region', 'aria-label': 'First rows of the file' },
      h('table', null,
        h('thead', null, h('tr', null, table.headers.slice(0, shownCols).map((hd, i) => cell('th', hd, i)))),
        h('tbody', null, table.rows.slice(0, 5).map((r) => h('tr', null, r.slice(0, shownCols).map((v, i) => cell('td', v, i)))))));
    form.append(h('div', { class: 'preview-wrap' }, h('p', { class: 'help', text: 'First ' + Math.min(5, table.rows.length) + ' of ' + fmtNum(table.totalRows||table.rows.length) + ' rows. Columns used for coordinates are shaded.' }), preview));

    const addBtn = h('button', { type: 'button', class: 'btn primary', onclick: () => add() }, 'Add to the map');
    const errorLine = h('p', { class: 'error', role: 'alert', hidden: true });
    form.append(errorLine, h('button', { type: 'submit', hidden: true, tabindex: '-1', 'aria-hidden': 'true' }));   // lets Enter submit from the name field
    const sig = (sp) => [sp.mode, sp.lat, sp.lon, sp.x, sp.y, sp.single, geo.crsToValue(sp.crs), sp.order, sp.label].join('|');
    const detectedSig = sig(Object.assign({}, st.spec, { order: 'latlon' }));

    function readSpec() {
      const g = (sel) => +sel.value;
      const m = ctl.mode.value;
      return { mode: m, lat: g(ctl.lat), lon: g(ctl.lon), x: g(ctl.x), y: g(ctl.y), single: g(ctl.single), crs: geo.crsFromValue(ctl.crs.value), order: ctl.order.value, label: g(ctl.label) };
    }
    function needed(spec) {
      if (spec.mode === 'deg') return spec.lat >= 0 && spec.lon >= 0 && spec.lat !== spec.lon;
      if (spec.mode === 'xy') return spec.x >= 0 && spec.y >= 0 && spec.x !== spec.y;
      return spec.single >= 0;
    }

    function refresh() {
      const sp = readSpec();
      st.spec = sp;
      errorLine.hidden = true;
      const used = new Set(sp.mode === 'deg' ? [sp.lat, sp.lon] : sp.mode === 'xy' ? [sp.x, sp.y] : [sp.single]);
      preview.querySelectorAll('[data-col]').forEach((c) => {
        const i = +c.dataset.col;
        c.classList.toggle('coord', used.has(i));
        c.classList.toggle('label', i === sp.label && !used.has(i));
      });
      clear(result_);
      let ok = false;
      if (!needed(sp)) {
        result_.append(h('p', { class: 'note', text: sp.mode === 'deg' && sp.lat >= 0 && sp.lat === sp.lon ? 'Latitude and longitude need two different columns.' : 'Choose the columns that hold the coordinates.' }));
      } else {
        const c = sampleCount(table, sp);
        ok = c.ok > 0;
        if (!c.ok) {
          result_.append(h('p', { class: 'note', text: 'No rows have usable coordinates with these columns. Check the columns' + (sp.mode === 'xy' ? ' and the coordinate system.' : '.') }));
        } else {
          const line = c.exact
            ? fmtNum(c.ok) + ' of ' + plural(c.total, 'row') + (c.total === 1 ? ' has' : ' have') + ' usable coordinates.' + (c.ok < c.total ? ' ' + fmtNum(c.total - c.ok) + ' will be left out.' : '')
            : 'About ' + Math.round(c.ok / c.checked * 100) + '% of the ' + fmtNum(c.total) + ' rows have usable coordinates (checked ' + fmtNum(c.checked) + ').';
          result_.append(h('p', { class: 'ok-line', text: line }));
          if (c.first) result_.append(h('p', { class: 'help', text: 'First point: latitude ' + fmtCoord(c.first.lat, 6) + ', longitude ' + fmtCoord(c.first.lon, 6) + '.' }));
          if (false) result_.append(h('p', { class: 'note', text: 'Most points are outside Saudi Arabia. If that is not expected, check that latitude and longitude are not swapped, or that the coordinate system is right.' }));
        }
        if (table.truncated || table.rows.length > layersLib.MAX_POINTS) result_.append(h('p', { class: 'note', text: 'Only the first ' + fmtNum(layersLib.MAX_POINTS) + ' rows are used.' }));
      }
      if (st.warnings.length && sig(sp) === detectedSig) result_.append(h('ul', { class: 'warnlist' }, st.warnings.map((w) => h('li', { text: w }))));
      addBtn.disabled = !ok || st.busy;
    }

    async function add() {
      if (st.busy || addBtn.disabled) return;
      st.busy = true; addBtn.disabled = true; addBtn.textContent = 'Adding…';
      errorLine.hidden = true;
      await pause();
      try {
        const spec2 = readSpec(), style = layersLib.nextStyle(S.layers);
        const layer = await worker.call('build', {table,spec:spec2,meta: { name: (st.name || '').trim() || autoName, fileName: file.name, sheet: sheetName, color: style.color, shape: style.shape }});
        if (!layer.count) throw new Error('No rows have usable coordinates with these columns.');
        if(!dlg.open)return;
        await actions.addLayer(layer,importEpoch);
        result = 'added';
        dlg.close('added');
      } catch (e) {
        st.busy = false; addBtn.textContent = 'Add to the map';
        errorLine.textContent = e && e.message ? e.message : String(e); errorLine.hidden = false;
        refresh();
      }
    }

    clear(content).append(form);
    append(clear(foot), [cancelAll(), skip(), addBtn]);
    refresh();
    nameInput.focus(); nameInput.select();
  }

  async function selectSheet(i) {
    st.sheet = i;
    const sheet = st.parsed.sheets[i];
    setStatus(st.parsed.sheets.length > 1 ? 'Reading the sheet “' + sheet.name + '”…' : 'Reading the file…');
    await pause();
    try {
      const table = await sheet.load();
      if (!table || !table.headers.length || !table.rows.length) { st.table = null; renderForm(); return; }
      const d = layersLib.detect(table);
      st.table = table;
      st.spec = { mode: d.mode || 'deg', lat: d.lat, lon: d.lon, x: d.x, y: d.y, single: d.single, crs: d.crs || { type: 'wgs84' }, order: 'latlon', label: -1 };
      st.warnings = d.warnings || [];
      renderForm();
    } catch (e) { showError(e); }
  }

  (async () => {
    setStatus('Reading the file…');
    try {
      if (file.size > MAX_FILE_BYTES) throw new Error('This file is larger than 512 MB. Split it or remove columns you do not need, then add it again.');
      const bytes = new Uint8Array(await file.arrayBuffer());
      await pause();
      const data = await worker.call('parse',{name:file.name,bytes:bytes.buffer},setStatus);
      st.parsed={...data,sheets:data.sheets.map((s,index)=>({...s,load:()=>worker.call('sheet',{index},setStatus)}))};
      const firstVisible = Math.max(0, st.parsed.sheets.findIndex((s) => !s.hidden));
      await selectSheet(firstVisible);
    } catch (e) { showError(e); }
  })();

  return sh.done.then((v) => {worker.close();return v === 'added' ? 'added' : v === 'skip' ? 'skip' : 'stop';});
}

/* ------------------------------------------------------------------ export */

/** A shapefile ZIP of user layers only (no station data needed). */
export async function layerShapefile(layers) {
  const parts = layers.map((l) => ({ name: 'Layer_' + l.name, features: layersLib.layerFeatures(l), opts: { addXY: true } })).filter((p) => p.features.length);
  if (!parts.length) throw new Error('There are no points to export.');
  const readme = [
    'KSA CORS Toolkit export',
    'Created: ' + store.fmtLocal(Date.now()) + ' (UTC)',
    'Layers: ' + layers.map((l) => l.name + ' (' + l.count + ' points)').join('; '),
    '',
    'Coordinates: WGS84 geographic, degrees (EPSG:4326). Points that came from UTM or Web Mercator columns were converted to WGS84.',
    'Attribute text is UTF-8 (see the .cpg files). Field names are limited to 10 characters by the DBF format;',
    'field_names.csv lists the original name for each shortened one.'
  ].join('\r\n') + '\r\n';
  const res = await shapefile.buildShapefileZip(parts, { readme });
  const base = layers.length === 1 ? util.sanitizeFileName(layers[0].name, 'layer') : 'KSA-CORS_layers';
  return { bytes: res.bytes, filename: base + '_shapefile.zip', mime: 'application/zip', summary: res.layers };
}

const FORMATS = [
  { id: 'shp', title: 'Shapefile', text: 'Stations as points in WGS84 with health columns, in one ZIP for QGIS, ArcGIS and other GIS software.' },
  { id: 'xlsx', title: 'Health report (Excel)', text: 'A summary and one sheet for each health category, with the reason for every rating.' },
  { id: 'csv', title: 'Health report (CSV)', text: 'One table of all stations or of one health category. Opens in Excel with Arabic text intact.' },
  { id: 'geojson', title: 'GeoJSON', text: 'Station points with all fields, for QGIS, Google Earth Pro, geojson.io and web maps.' }
];
const PRESETS = { shp: 'shp', shapefile: 'shp', xlsx: 'xlsx', health: 'xlsx', excel: 'xlsx', csv: 'csv', geojson: 'geojson' };
const SAVE_LABEL = { shp: 'Save shapefile', xlsx: 'Save Excel report', csv: 'Save CSV', geojson: 'Save GeoJSON' };

export function openExport(preset) {
  const sh = shell('Export', 'dlg-export');
  const { dlg, body } = sh;

  const stations = S.stations, withCoords = stations.filter((s) => s.row.hasCoords);
  const hasStations = !!(S.table && S.table.primary && S.cls && stations.length), hasPoints = withCoords.length > 0;
  const layers = S.layers.filter((l) => l.count > 0);
  const byCat = { active: 0, latency: 0, inactive: 0, unknown: 0 }, allCat = { active: 0, latency: 0, inactive: 0, unknown: 0 };
  withCoords.forEach((s) => { byCat[s.cat]++; });
  stations.forEach((s) => { allCat[s.cat]++; });

  const avail = {
    shp: hasPoints || layers.length > 0,
    xlsx: hasStations, csv: hasStations, geojson: hasPoints
  };
  const why = { shp: 'No stations with coordinates and no layers yet.', xlsx: 'Needs station data.', csv: 'Needs station data.', geojson: 'No stations with coordinates yet.' };
  let fmt = PRESETS[String(preset || '').toLowerCase()] || 'shp';
  if (!avail[fmt]) fmt = FORMATS.find((f) => avail[f.id]) ? FORMATS.find((f) => avail[f.id]).id : 'shp';

  /* what is there to export */
  const sum = h('div', { class: 'ex-sum' });
  if (hasStations) {
    sum.append(h('p', { text: plural(stations.length, 'station') + ' captured' + (withCoords.length !== stations.length ? ', ' + fmtNum(withCoords.length) + ' with coordinates.' : '.') }),
      h('ul', { class: 'chips' }, ['active', 'latency', 'inactive', 'unknown'].filter((c) => c !== 'unknown' || allCat.unknown).map((c) => h('li', { class: 'chip c-' + c }, glyph(c, 14), h('span', { text: CAT_LABEL[c] + ' ' + fmtNum(allCat[c]) })))));
    if (withCoords.length !== stations.length) sum.append(h('p', { class: 'help', text: fmtNum(stations.length - withCoords.length) + ' without coordinates are in the health reports but not in shapefiles or GeoJSON.' }));
  } else {
    sum.append(h('p', { class: 'note', text: 'No station data has been captured yet. Open the Sensor Map page and let it load, then choose Scan page again. You can still save your layers as a shapefile.' }));
  }

  /* format cards */
  const optsBox = h('div', { class: 'ex-opts' });
  const foot = h('div', { class: 'dlg-foot' });
  const errorLine = h('p', { class: 'error', role: 'alert', hidden: true });
  const saveBtn = h('button', { type: 'button', class: 'btn primary', onclick: () => save() }, SAVE_LABEL[fmt]);
  const radios = h('div', { class: 'fmts', role: 'radiogroup', 'aria-label': 'What to save' });
  FORMATS.forEach((f) => {
    const input = h('input', { type: 'radio', name: 'fmt', value: f.id, checked: f.id === fmt, disabled: !avail[f.id], onchange: () => { fmt = f.id; drawOptions(); } });
    radios.append(h('label', { class: 'fmt' + (avail[f.id] ? '' : ' off') }, input, h('span', { class: 'fmt-text' }, h('strong', { text: f.title }), h('span', { class: 'muted', text: avail[f.id] ? f.text : why[f.id] }))));
  });

  /* options */
  let allBox, catBox, catSel, layerBoxes = new Map(), contents;
  function drawOptions() {
    clear(optsBox); errorLine.hidden = true;
    saveBtn.textContent = SAVE_LABEL[fmt];
    layerBoxes = new Map();
    if (fmt === 'shp') {
      allBox = h('input', { type: 'checkbox', checked: hasPoints, disabled: !hasPoints, onchange: refreshContents });
      catBox = h('input', { type: 'checkbox', disabled: !hasPoints, onchange: refreshContents });
      optsBox.append(h('label', { class: 'check' }, allBox, h('span', { text: 'All stations in one shapefile' })),
        h('label', { class: 'check' }, catBox, h('span', { text: 'A separate shapefile for each health category' })));
      if (layers.length) {
        optsBox.append(h('fieldset', { class: 'dlg-set' }, h('legend', { text: 'Include your layers' }),
          layers.map((l) => {
            const cb = h('input', { type: 'checkbox', checked: !hasPoints, onchange: refreshContents });
            layerBoxes.set(l.id, cb);
            return h('label', { class: 'check' }, cb, h('span', { text: l.name + ' (' + plural(l.count, 'point') + ')' }));
          })));
      }
      contents = h('div', { class: 'ex-contents', 'aria-live': 'polite' });
      optsBox.append(contents);
      refreshContents();
    } else if (fmt === 'csv') {
      catSel = h('select', { class: 'input', 'aria-label': 'Which stations' },
        h('option', { value: '', text: 'All stations (' + fmtNum(stations.length) + ')' }),
        ['active', 'latency', 'inactive', 'unknown'].filter((c) => allCat[c]).map((c) => h('option', { value: c, text: CAT_LABEL[c] + ' (' + fmtNum(allCat[c]) + ')' })));
      optsBox.append(h('label', { class: 'field' }, h('span', { text: 'Which stations' }), catSel));
    } else if (fmt === 'xlsx') {
      optsBox.append(h('p', { class: 'help', text: 'The workbook has a Summary sheet with the rules used, an All stations sheet, and a sheet for each health category.' }));
    } else {
      optsBox.append(h('p', { class: 'help', text: fmtNum(withCoords.length) + ' ' + (withCoords.length === 1 ? 'point' : 'points') + ' with health columns and every captured field.' }));
    }
    saveBtn.disabled = fmt === 'shp' ? !hasAnyPart() : !avail[fmt];
  }

  function chosenLayers() { return layers.filter((l) => layerBoxes.has(l.id) && layerBoxes.get(l.id).checked); }
  function hasAnyPart() { return (allBox && allBox.checked) || (catBox && catBox.checked) || chosenLayers().length > 0; }

  function refreshContents() {
    if (!contents) return;
    clear(contents);
    const items = [];
    if (allBox.checked) items.push('All stations (' + plural(withCoords.length, 'point') + ')');
    if (catBox.checked) ['active', 'latency', 'inactive', 'unknown'].forEach((c) => { if (byCat[c]) items.push(CAT_LABEL[c] + ' (' + plural(byCat[c], 'point') + ')'); });
    chosenLayers().forEach((l) => items.push('Layer: ' + l.name + ' (' + plural(l.count, 'point') + ')'));
    if (!items.length) { contents.append(h('p', { class: 'note', text: 'Choose at least one thing to save.' })); }
    else contents.append(h('p', { class: 'help', text: 'The ZIP will hold ' + (items.length === 1 ? 'one shapefile' : items.length + ' shapefiles') + ':' }), h('ul', { class: 'plain' }, items.map((t) => h('li', { text: t }))));
    saveBtn.disabled = !hasAnyPart();
  }

  async function save() {
    if (saveBtn.disabled) return;
    saveBtn.disabled = true; saveBtn.textContent = 'Preparing…'; errorLine.hidden = true;
    await pause();
    try {
      let res;
      if (fmt === 'shp') {
        const chosen = chosenLayers();
        res = hasStations
          ? await exporter.shapefileZip(S.table, S.cls, { all: allBox.checked, byCategory: catBox.checked, layers: chosen })
          : await layerShapefile(chosen);
      } else if (fmt === 'xlsx') res = await exporter.healthXlsx(S.table, S.cls);
      else if (fmt === 'csv') res = exporter.healthCsv(S.table, S.cls, catSel.value || null);
      else res = exporter.stationsGeoJson(S.table, S.cls);
      download(res.bytes, res.filename, res.mime);
      toast('Saved ' + res.filename);
      dlg.close('saved');
    } catch (e) {
      errorLine.textContent = e && e.message ? e.message : String(e); errorLine.hidden = false;
      saveBtn.textContent = SAVE_LABEL[fmt]; saveBtn.disabled = false;
    }
  }

  body.append(sum, radios, optsBox, errorLine, foot);
  foot.append(h('button', { type: 'button', class: 'btn', onclick: () => dlg.close('dismiss') }, 'Cancel'), saveBtn);
  drawOptions();
  return sh.done;
}
