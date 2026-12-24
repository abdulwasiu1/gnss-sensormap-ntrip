import {RESET_KEY,initWorkspaceStore,workspaceEpoch,writeWorkspace,resetWorkspace} from './workspace-store.js';
/* Viewer entry point: loads the captured data and the user's layers, builds the panels and the map,
 * and carries out what the panels ask for (select, filter, import, export, settings). */
import { S, actions, recompute, visibleStations, selectedStation, reasonLine, store, layersLib } from './state.js';
import { h, $, $$, clear, append, toast, download, safeStorage, fmtClock, fmtCoord, ago, plural, glyph, CAT_LABEL } from './dom.js';
import { createMap, BASEMAPS } from './map.js';
import { renderTape, markSelected } from './tape.js';
import { updateOverview } from './overview.js';
import { initStations, updateStations, revealSelected, resetLimit } from './panel-stations.js';
import { initLayers, updateLayers } from './panel-layers.js';
import { initHealth, updateHealth } from './panel-health.js';
import { GIS, resetNetworkSelection, clearWorkspaceGeometry, initWorkspace, selectItem, importedPoint, stationPoint, removeLayerSelection, synchronizeStations } from './workspace.js';
import { initExport, refreshExport } from './panel-export.js';
import { initData, updateData } from './panel-data.js';
import { openImport, openExport, layerShapefile } from './dialogs.js';

const ksa = window.__ksa;
const layerdb = ksa.layerdb, exporter = ksa.exporter;

const KEY_REG = 'ksa.registry', KEY_CFG = 'ksa.config', PREFS_KEY = 'ksa.viewer.prefs';
const SITE_MATCH = ['http://*/*','https://*/*'];
const TABS = ['overview','stations','health','layers','tools','export'];
const prefs = safeStorage();
document.querySelector('.tabs').after(h('div',{class:'shared-actions'},h('button',{class:'btn danger',text:'Clear added data',onclick:()=>actions.clearWorkspace()}),h('button',{class:'btn',text:'Box select',onclick:()=>actions.boxSelect()})));

let mapApi = null, didFit = false, lastSig = '';

/* ------------------------------------------------------------------ small helpers */

const goodReg = (r) => (r && r.v === 1 && r.datasets ? r : store.newRegistry());

function send(msg) {
  return new Promise((resolve) => {
    try { chrome.runtime.sendMessage(msg, (res) => { void chrome.runtime.lastError; resolve(res || null); }); }
    catch (e) { resolve(null); }
  });
}

function debounced(fn, ms) { let t = 0; return () => { clearTimeout(t); t = setTimeout(fn, ms); }; }

/* ------------------------------------------------------------------ loading */

async function loadStorage() {
  try {
    const got = await chrome.storage.local.get([KEY_REG, KEY_CFG]);
    S.reg = goodReg(got[KEY_REG]);
    S.cfg = got[KEY_CFG] && typeof got[KEY_CFG] === 'object' ? got[KEY_CFG] : {};
  } catch (e) {
    S.reg = store.newRegistry(); S.cfg = {};
    toast('Captured data could not be read: ' + (e && e.message ? e.message : e), 'error');
  }
}

async function loadLayers() {
  try { S.layers = await layerdb.loadAll(); }
  catch (e) { S.layers = []; toast('Your saved layers could not be read: ' + (e && e.message ? e.message : e), 'error'); }
}

async function loadTabStatus() {
  try {
    const all = await chrome.storage.session.get(null), frames = [];
    Object.keys(all).forEach((k) => {
      if (k.indexOf('ksa.tab.') !== 0 || !all[k] || typeof all[k] !== 'object') return;
      Object.keys(all[k]).forEach((f) => { if (all[k][f]) frames.push(all[k][f]); });
    });
    S.tabStatus = frames;
  } catch (e) { S.tabStatus = []; }
}

function loadPrefs() {
  const p = prefs.get(PREFS_KEY, {}) || {};
  S.basemap = 'satellite';
  S.labels = !!p.labels;
  S.sort = ['health', 'name', 'latency', 'age'].indexOf(p.sort) >= 0 ? p.sort : 'health';
  S.tab = TABS.indexOf(p.tab) >= 0 ? p.tab : 'overview';
}
actions.savePrefs = () => prefs.set(PREFS_KEY, { basemap: S.basemap, labels: S.labels, sort: S.sort, tab: S.tab });

/* ------------------------------------------------------------------ header and empty state */

function renderHeader() {
  const el = $('#hdr-meta'), t = S.table;
  const selector = $('#network');
  const pages = ksa.site.pagesFor(S.reg, S.cfg);
  const selected = S.cfg.network || t?.primary?.network || '';
  clear(selector);
  if (!selected) selector.append(h('option',{value:'',text:'Choose a network'}));
  for (const [network,url] of pages) selector.append(h('option',{value:network,text:new URL(url).host+new URL(network).pathname.replace(/\/$/,'')}));
  selector.value = selected;
  selector.hidden = false;
  if (!t || !t.primary || !S.stations.length) {
    el.textContent = 'No station data captured yet';
    el.classList.remove('stale');
    el.title = selected;
    const coverage = document.querySelector('.coverage-link');
    if (coverage) coverage.href = 'https://www.nperf.com/en/map/';
    document.title = 'GNSS CORS SensorMap Tool Kit';
    return;
  }
  const stale=t.partial || !t.capturedAt || t.capturedAt>Date.now() || Date.now()-t.capturedAt>30*60e3;
  const time = !t.capturedAt || t.capturedAt > Date.now() ? 'Unverified time' : 'Captured ' + ago(t.capturedAt);
  const quality = t.partial ? 'Partial capture' : stale ? 'Refresh source' : fmtClock(t.capturedAt) + ' UTC';
  el.textContent = [plural(S.stations.length, 'station'), time, quality].join(' · ');
  el.classList.toggle('stale',stale);el.title=t.primary.sourcePage||t.primary.label;
  const coverage=document.querySelector('.coverage-link');if(coverage){const sa=/^https?:\/\/[^/]+\.sa(?::\d+)?(?:\/|$)/i.test(t.primary.sourcePage||t.primary.url||'');coverage.href=sa?'https://www.nperf.com/en/map/SA/-/2107416.stc-Mobile/signal?ll=24.1705103659315&lg=45.084999999999994&zoom=5':'https://www.nperf.com/en/map/';}
  const c = S.cls ? S.cls.counts : null, problems = c ? c.latency + c.inactive : 0;
  document.title = problems ? 'GNSS CORS SensorMap Tool Kit (' + problems + ' need attention)' : 'GNSS CORS SensorMap Tool Kit';
}

// The welcome card is only for a completely empty viewer. Once there is a layer the map belongs to the user's points;
// the header and the health row still say that no station data has been captured.
function updateEmpty() { $('#empty').hidden = S.stations.length > 0 || S.layers.length > 0 || (GIS.drawings?.getLayers().length||0)>0; }

/* ------------------------------------------------------------------ map */

function popupFor(key) {
  const st = S.stations.find((s) => s.key === key);
  if (!st) return h('div', { class: 'pop' }, 'This station is no longer in the data.');
  const rows = [];
  Object.keys(st.row.rec).forEach((k) => {
    if (k.indexOf('__') === 0 || rows.length >= 10) return;
    const v = st.row.rec[k];
    if (v === null || v === undefined || v === '' || typeof v === 'object') return;
    const text = String(v);
    rows.push(h('tr', null, h('th', { text: k }), h('td', { text: text.length > 120 ? text.slice(0, 120) + '…' : text })));
  });
  const why = reasonLine(st);
  return h('div', { class: 'pop' },
    h('div', { class: 'pop-title' }, glyph(st.cat, 16), h('strong', { text: st.name })),
    h('div', { class: 'pop-sub c-' + st.cat, text: CAT_LABEL[st.cat] }),
    why ? h('p', { class: 'pop-why', text: why }) : null,
    rows.length ? h('table', { class: 'kv' }, h('tbody', null, rows)) : null,
    st.row.hasCoords ? h('div', { class: 'coords', text: 'Latitude ' + fmtCoord(st.row.lat, 6) + ', longitude ' + fmtCoord(st.row.lon, 6) }) : null);
}

function mapStations() {
  const list = visibleStations(), sel = selectedStation();
  if (sel && list.indexOf(sel) < 0) list.push(sel);        // the selected station stays on the map even when the filter would hide it
  return list;
}

function fitView() {
  const list = visibleStations().filter((s) => s.row.hasCoords);
  if (list.length) { mapApi.fitStations(list); didFit = true; return; }
  const ls = S.layers.filter((l) => l.visible && l.bounds);
  if (ls.length) {
    const b = ls.reduce((a, l) => ({ minLon: Math.min(a.minLon, l.bounds.minLon), minLat: Math.min(a.minLat, l.bounds.minLat), maxLon: Math.max(a.maxLon, l.bounds.maxLon), maxLat: Math.max(a.maxLat, l.bounds.maxLat) }), { minLon: 180, minLat: 90, maxLon: -180, maxLat: -90 });
    mapApi.fitLayer({ bounds: b }); didFit = true;
  }
}

function syncMap(o) {
  o = o || {};
  mapApi.setStations(mapStations(), { selectedKey: S.selectedKey, labels: S.labels });
  mapApi.setLayers(S.layers);
  if (o.fit || (!didFit && S.stations.some((s) => s.row.hasCoords))) fitView();
  if (!S.stations.length) didFit = false;
}

/* ------------------------------------------------------------------ refresh */

function stationSig() {
  const c = S.cls ? S.cls.counts : null;
  let sig = S.stations.length + '|' + (c ? [c.active, c.latency, c.inactive, c.unknown].join(',') : '');
  for (const st of S.stations) sig += '|' + st.key + st.cat + (st.row.hasCoords ? st.row.lat + ',' + st.row.lon : '') + (st.res.reasons ? st.res.reasons.join(';') : '');
  return sig;
}

let displayedNetwork = '';
function refreshAll(o) {
  o = o || {};
  recompute();
  const network = S.cfg.network || S.table?.primary?.network || '';
  if (displayedNetwork && network !== displayedNetwork) {
    S.query = '';
    S.filterCat = null;
    S.selectedKey = null;
    didFit = false;
    resetNetworkSelection();
    mapApi.closePopups();
    resetLimit();
    o.fit = true;
    o.onlyIfChanged = false;
  }
  displayedNetwork = network;
  const sig = stationSig();
  const changed = sig !== lastSig;
  lastSig = sig;
  renderHeader();
  updateEmpty();
  updateOverview();
  if (o.onlyIfChanged && !changed) { updateHealth(); updateData(); return; }       // a repeat capture with the same results: nothing on screen changes
  renderTape($('#tape'));
  updateStations(); updateHealth(); updateData(); refreshExport(); synchronizeStations();
  syncMap(o);
}

const refreshSoon = debounced(() => refreshAll({ onlyIfChanged: true }), 600);

/* ------------------------------------------------------------------ tabs */

function setTab(id, o) {
  o = o || {};
  if (TABS.indexOf(id) < 0) return;
  S.tab = id;
  if (id === 'overview') updateOverview();
  TABS.forEach((t) => {
    const btn = $('#tab-' + t), panel = $('#panel-' + t), on = t === id;
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
    btn.tabIndex = on ? 0 : -1;
    panel.hidden = !on;
  });
  actions.savePrefs();
  if (o.focus) $('#tab-' + id).focus();
}

function initTabs() {
  const list = $('.tabs');
  list.addEventListener('click', (e) => { const b = e.target.closest('[role="tab"]'); if (b) setTab(b.id.replace('tab-', '')); });
  list.addEventListener('keydown', (e) => {
    const i = TABS.indexOf(S.tab);
    let next = -1;
    if (e.key === 'ArrowRight') next = (i + 1) % TABS.length;
    else if (e.key === 'ArrowLeft') next = (i + TABS.length - 1) % TABS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = TABS.length - 1;
    if (next >= 0) { e.preventDefault(); setTab(TABS[next], { focus: true }); }
  });
}

/* ------------------------------------------------------------------ actions: stations */

actions.refreshView = () => { updateStations(); updateHealth(); syncMap(); };

actions.setFilter = (cat) => {
  S.filterCat = cat || null;
  resetLimit();
  updateHealth();
  renderTape($('#tape'));
  updateStations();
  syncMap({ fit: true });
};

actions.selectStation = (key, o) => {
  o = o || {};
  S.selectedKey = o.toggle && S.selectedKey === key ? null : key;
  if (S.selectedKey && !o.keepTab && !['tools','health'].includes(S.tab) && S.tab !== 'stations') setTab('stations');
  markSelected($('#tape'));
  updateStations();
  mapApi.setStations(mapStations(), { selectedKey: S.selectedKey, labels: S.labels });
  if (S.selectedKey) {
    if (!o.fromMap) {
      const shown = mapApi.focusStation(S.selectedKey, { pan: o.pan !== false });
      if (!shown && o.pan) toast('This station has no coordinates, so it is not on the map.');
    }
    revealSelected();
  } else mapApi.closePopups();
  const st=selectedStation();if(st)selectItem(stationPoint(st));updateHealth();
};

/* ------------------------------------------------------------------ actions: settings (saved in chrome.storage.local, read by the service worker for the badge) */

function configChanged(o) {
  chrome.storage.local.set({ [KEY_CFG]: S.cfg }).catch((e) => toast('Settings could not be saved: ' + (e && e.message ? e.message : e), 'error'));
  refreshAll(o);
}

actions.setHealth = (patch) => {
  S.cfg.health = patch === null ? {} : Object.assign({}, S.cfg.health || {}, patch);
  configChanged();
};
actions.setPrimary = (key) => {
  if (key) S.cfg.primaryKey = key; else delete S.cfg.primaryKey;
  configChanged({ fit: true });
};
actions.setGeoOverride = (primaryKey, spec) => {
  S.cfg.geoOverride = Object.assign({}, S.cfg.geoOverride || {});
  if (spec) S.cfg.geoOverride[primaryKey] = spec; else delete S.cfg.geoOverride[primaryKey];
  configChanged({ fit: true });
};
actions.setJoin = (datasetKey, patch) => {
  S.cfg.joins = Object.assign({}, S.cfg.joins || {});
  S.cfg.joins[datasetKey] = Object.assign({}, S.cfg.joins[datasetKey] || {}, patch);
  configChanged();
};

async function reloadRegistry() {
  try { const got = await chrome.storage.local.get(KEY_REG); S.reg = goodReg(got[KEY_REG]); } catch (e) { /* keep what we have */ }
}

actions.forgetDataset = async (key) => {
  if (S.cfg.primaryKey === key) { delete S.cfg.primaryKey; chrome.storage.local.set({ [KEY_CFG]: S.cfg }).catch(() => {}); }
  await send({ type: 'ksa:clear-data', key });
  await reloadRegistry();
  refreshAll();
  toast('Removed that response from the captured data.');
};

actions.clearData = async () => {
  const cleared = await send({ type: 'ksa:clear-data' });
  if (!cleared?.ok) return toast('Captured data could not be cleared.', 'error');
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith('overview-v1:')) localStorage.removeItem(key);
  }
  await reloadRegistry();
  S.selectedKey = null;
  refreshAll({ fit: true });
  toast('Cleared the captured station data. Your layers were kept.');
};

actions.rescan = async () => {
  const network = S.cfg.network || S.table?.primary?.network;
  if (!network) { toast('Choose a network first.'); return; }
  const res = await send({ type: 'ksa:rescan', network });
  if (!res || res.error) { toast('Could not reach the page scanner. Reload the Sensor Map page and try again.', 'error'); return; }
  if (!res.tabs) { await actions.reloadSite(); return; }
  if (!res.reached) { toast('The page did not answer. Reload the Sensor Map page once, then scan again.', 'error'); return; }
  toast('Scan requested. Use Reload source map in Overview to request a fresh response.');
};

actions.reloadSite = async () => {
  try {
    const network = S.cfg.network || S.table?.primary?.network;
    if (!network) return toast('Choose a network first.');
    const tabs = await chrome.tabs.query({url: SITE_MATCH});
    const source = tabs.find(tab => ksa.site.isSensorMap(tab.url) && ksa.site.network(tab.url) === network);
    if (source) {
      await chrome.tabs.reload(source.id);
      toast('Reloading ' + new URL(source.url).host);
    } else {
      const url = ksa.site.pagesFor(S.reg,S.cfg).get(network);
      if (!url) { toast('Choose a network first.'); return; }
      await chrome.tabs.create({url});
      toast('Open the toolkit on '+new URL(url).host+' and enable capture.');
    }
  } catch (e) { toast('Could not open the page: ' + (e && e.message ? e.message : e), 'error'); }
};

actions.debugReport = () => {
  const frames = (S.tabStatus || []).map((f) => ({
    page: String(f.href || '').split(/[?#]/)[0], top: f.top, texts: f.texts, parsed: f.parsed, sent: f.sent, errors: f.errors,
    binary: f.binary, skipped: f.skipped, adapter: f.adapter, hook: f.hook
  }));
  const text = exporter.debugReport(S.reg, S.cfg, {
    version: chrome.runtime.getManifest().version, stations: S.stations.length, counts: S.cls ? S.cls.counts : null, layers: S.layers.length, frames
  });
  download(new TextEncoder().encode(text), 'KSA-CORS_debug_report_' + exporter.stamp(Date.now()) + '.json', 'application/json');
  toast('Saved the debug report. It has field names, a few sample values, and page addresses with query values hidden.');
};

/* ------------------------------------------------------------------ actions: layers */

// Imported layers never leave the extension viewer.

function layersChanged(o) {
  o = o || {};
  mapApi.setLayers(S.layers);
  updateLayers();
  refreshExport();
  updateEmpty();
  if (o.fit) { const l = S.layers.find((x) => x.id === o.fit); if (l) mapApi.fitLayer(l); }
  if (o.tab) setTab('layers');
}

actions.clearWorkspace=async()=>{
  if(!confirm('Clear all added data? This removes imported layers, drawn points/lines/areas, buffers, triangles, nearest results and selections from this browser. Captured CORS stations are kept. This cannot be undone.'))return;
  try{await resetWorkspace();S.layers=[];await clearWorkspaceGeometry();S.selectedKey=null;layersChanged();toast('Added data cleared. CORS stations are kept.');}
  catch(e){await loadLayers();layersChanged();toast('Could not finish clearing: '+e.message,'error');}
};

actions.addLayer = async (layer,expectedEpoch=workspaceEpoch()) => {
  if(S.layers.length>=10)throw new Error('Maximum 10 imported layers.');
  await writeWorkspace(()=>layerdb.save(layer),expectedEpoch);
  if(expectedEpoch!==workspaceEpoch())return;
  S.layers.push(layer);
  layersChanged({ fit: layer.id, tab: true });
  toast('Added ' + layer.name + ' with ' + plural(layer.count, 'point') + (layer.skipped ? '. ' + plural(layer.skipped, 'row') + ' had no usable coordinates.' : '.'));
};

actions.updateLayer = async (id, patch, o) => {
  o = o || {};
  const l = S.layers.find((x) => x.id === id);
  if (!l) return;
  Object.assign(l, patch);
  mapApi.setLayers(S.layers);
  if (o.persist === false) return;
  try { await writeWorkspace(()=>layerdb.updateMeta(id, patch)); }
  catch (e) { toast('The change could not be saved: ' + (e && e.message ? e.message : e), 'error'); }
  updateLayers();
};

actions.setStationVisibility=(visible)=>{S.stationsVisible=visible;mapApi.setStationsVisible(visible);};
actions.setTab=setTab;
actions.fitLayer = (id) => { const l = S.layers.find((x) => x.id === id); if (l) mapApi.fitLayer(l); };

actions.exportLayer = async (id, kind) => {
  const l = S.layers.find((x) => x.id === id);
  if (!l) return;
  try {
    const {encodeData,exportFeatures}=await import('./data-export.js');
    const bytes=await encodeData(exportFeatures(l.id),kind);
    const filename=l.name.replace(/[^a-zA-Z0-9_-]+/g,'_')+'.'+(kind==='shp'?'zip':kind);
    download(bytes,filename,'application/octet-stream');
    toast('Saved ' + filename);
  } catch (e) { toast(e && e.message ? e.message : String(e), 'error'); }
};

actions.removeLayer = async (id) => {
  const l = S.layers.find((x) => x.id === id);
  if (!l) return;
  try { await writeWorkspace(()=>layerdb.remove(id)); }
  catch (e) { toast('The layer could not be removed: ' + (e && e.message ? e.message : e), 'error'); return; }
  S.layers = S.layers.filter((x) => x.id !== id);
  removeLayerSelection(id);
  layersChanged();
  toast('Removed ' + l.name + '.');
};

const fileInput = () => $('#file');
actions.defaultBackground=()=>{S.basemap='satellite';mapApi.setBasemap('satellite');$$('#basemap button').forEach(b=>b.setAttribute('aria-checked',b.dataset.id==='satellite'?'true':'false'));};
actions.pickFiles = () => {actions.defaultBackground();fileInput().click();};

/* ------------------------------------------------------------------ files: picker and drag and drop */

function initFiles() {
  const input = fileInput();
  input.addEventListener('change', () => {
    const files = Array.from(input.files || []);
    input.value = '';
    if (files.length) openImport(files);
  });

  let depth = 0;
  const hasFiles = (e) => !!(e.dataTransfer && Array.from(e.dataTransfer.types || []).indexOf('Files') >= 0);
  window.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth++; $('#drop').hidden = false; });
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) $('#drop').hidden = true; });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); depth = 0; $('#drop').hidden = true;
    const files = Array.from(e.dataTransfer.files || []);
    if (files.length) openImport(files);
  });
}

/* ------------------------------------------------------------------ page controls */

function initControls() {
  $('#btn-add').addEventListener('click', () => actions.pickFiles());
  $('#btn-export').addEventListener('click', () => setTab('export'));
  $('#network').addEventListener('change',e=>{S.cfg.sourcePage=ksa.site.pagesFor(S.reg,S.cfg).get(e.target.value);S.cfg.network=e.target.value;delete S.cfg.primaryKey;S.selectedKey=null;S.query='';S.filterCat=null;configChanged({fit:true});});
  $('#btn-scan').addEventListener('click', () => actions.rescan());
  $('#empty-open').addEventListener('click', () => actions.reloadSite());
  $('#empty-add').addEventListener('click', () => actions.pickFiles());
  $('#empty-scan').addEventListener('click', () => actions.rescan());

  const seg = $('#basemap');
  Object.keys(BASEMAPS).forEach((id) => {
    seg.appendChild(h('button', {
      type: 'button', role: 'radio', 'aria-checked': id === S.basemap ? 'true' : 'false', dataset: { id }, text: BASEMAPS[id].label,
      onclick: () => {
        S.basemap = id; mapApi.setBasemap(id); actions.savePrefs();
        $$('#basemap button').forEach((b) => b.setAttribute('aria-checked', b.dataset.id === id ? 'true' : 'false'));
      }
    }));
  });
  seg.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const ids = Object.keys(BASEMAPS), cur = ids.indexOf(S.basemap), next = ids[(cur + (e.key === 'ArrowRight' ? 1 : ids.length - 1)) % ids.length];
    e.preventDefault();
    const btn = seg.querySelector('[data-id="' + next + '"]'); btn.click(); btn.focus();
  });

  const labels = $('#btn-labels');
  labels.setAttribute('aria-pressed', S.labels ? 'true' : 'false');
  labels.addEventListener('click', () => {
    S.labels = !S.labels;
    labels.setAttribute('aria-pressed', S.labels ? 'true' : 'false');
    actions.savePrefs();
    syncMap();
  });
  const coverage=h('a',{class:'coverage-link',text:'Mobile Network Coverage',href:'https://www.nperf.com/en/map/',target:'_blank',rel:'noopener',title:'External coverage reference; not proof of a station connection'});$('.map-bar').append(coverage);
  $('#btn-fit').addEventListener('click', () => { fitView(); });

  document.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target, tag = t && t.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (t && t.isContentEditable) || document.querySelector('dialog[open]')) return;
    const search = $('#panel-stations input[type="search"]');
    if (search) { e.preventDefault(); setTab('stations'); search.focus(); }
  });
}

/* ------------------------------------------------------------------ links from the toolbar popup: #export=shp, #tab=layers */

function handleHash() {
  const raw = location.hash.replace(/^#/, '');
  if (!raw) return;
  const params = new URLSearchParams(raw);
  actions.defaultBackground();
  const tab = params.get('tab');
  if (tab && TABS.indexOf(tab) >= 0) setTab(tab);
  const filter = params.get('filter');                       // from the toolbar popup: show one health category
  if (filter && ['active', 'latency', 'inactive', 'unknown'].indexOf(filter) >= 0) { setTab('stations'); actions.setFilter(filter); }
  if (params.has('export')) {setTab('export');actions.setExportPreset?.(params.get('export'));}
  history.replaceState(null, '', location.pathname + location.search);
}

/* ------------------------------------------------------------------ changes made elsewhere (service worker, another viewer tab) */

function watchStorage() {
  const tabStatusSoon = debounced(async () => { await loadTabStatus(); updateHealth(); updateData();
    if (S.tab === 'overview' && !$('#panel-overview').contains(document.activeElement)) updateOverview(); }, 500);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local') {
      if(changes[RESET_KEY]){S.layers=[];S.selectedKey=null;clearWorkspaceGeometry().then(()=>{layersChanged();syncMap();});document.querySelectorAll('dialog[open]').forEach(d=>d.close('stop'));}
      if (changes[KEY_REG]) { S.reg = goodReg(changes[KEY_REG].newValue); refreshSoon(); }
      if (changes[KEY_CFG]) {
        const next = changes[KEY_CFG].newValue && typeof changes[KEY_CFG].newValue === 'object' ? changes[KEY_CFG].newValue : {};
        if (JSON.stringify(next) !== JSON.stringify(S.cfg)) { S.cfg = next; refreshAll(); }
      }
    } else if (area === 'session') {
      tabStatusSoon();
    }
  });
}

/* ------------------------------------------------------------------ start */

async function start() {
  await initWorkspaceStore();
  loadPrefs();
  await Promise.all([loadStorage(), loadLayers(), loadTabStatus()]);

  initTabs();
  initFiles();
  initStations($('#panel-stations'));
  initLayers($('#panel-layers'));
  initHealth($('#panel-health'));
  initExport($('#panel-export'));
  const details=h('details',null,h('summary',{text:'Capture diagnostics'}),h('div',{id:'panel-data'}));$('#panel-export').append(details);initData($('#panel-data'));

  mapApi = createMap($('#map'), {
    onSelect: (key, o) => actions.selectStation(key, o),
    popupFor,
    onLayerPoint:(layer,i)=>selectItem(importedPoint(layer,i),{toggle:true,fromMap:true})
  });
  mapApi.setBasemap(S.basemap);
  await initWorkspace(mapApi.map,$('#panel-tools'));
  initControls();
  setTab(S.tab);

  refreshAll({ fit: true });
  mapApi.setLayers(S.layers);
  if (!S.stations.length && S.layers.length) fitView();
  updateLayers();

  watchStorage();
  setInterval(() => {
    renderHeader();
    if (S.tab === 'health') updateHealth();
    if (S.tab === 'overview' && !$('#panel-overview').contains(document.activeElement)) updateOverview();
  }, 30000);
  window.addEventListener('hashchange', handleHash);
  handleHash();

  document.documentElement.classList.add('ready');
}

start().catch((e) => {
  console.error('GNSS CORS SensorMap Tool Kit viewer failed to start', e);
  toast('The viewer could not start: ' + (e && e.message ? e.message : e), 'error');
});

/* Handy for testing and for support: window.__ksaViewer in the page console. */
window.__ksaViewer = { S, actions, get map() { return mapApi; } };
