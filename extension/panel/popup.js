/* GNSS CORS SensorMap Tool Kit toolbar popup: the health counts at a glance, and a way into the viewer.
 * It only reads what the service worker saved. It never writes the registry and never contacts the site itself. */
import { h, clear, glyph, CATS, CAT_LABEL, fmtNum, plural, ago, fmtClock } from '../viewer/dom.js';

const { store } = self.__ksa;
const KEY_REG = 'ksa.registry';
const KEY_CFG = 'ksa.config';
const site = self.__ksa.site;
const SITE_MATCH = ['http://*/*','https://*/*'];
const SITE_RE = {test:self.__ksa.site.isSensorMap};
const STALE_MS = 30 * 60e3;

const root = document.getElementById('root');
let message = null;           // what the last button press did, as { text }
let lastState = null;

/* ------------------------------------------------------------------ reading what is known */

async function readState() {
  const [local, active, siteTabs] = await Promise.all([
    chrome.storage.local.get([KEY_REG, KEY_CFG]).catch(() => ({})),
    chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []),
    chrome.tabs.query({ url: SITE_MATCH }).catch(() => [])
  ]);
  const reg = local[KEY_REG] && local[KEY_REG].v === 1 && local[KEY_REG].datasets ? local[KEY_REG] : null;
  const cfg = Object.assign({}, local[KEY_CFG] || {});
  const current = active[0] && SITE_RE.test(active[0].url || '') ? active[0] : null;
  if (current) {cfg.sourcePage = site.clean(current.url); cfg.network = self.__ksa.site.network(current.url); delete cfg.primaryKey;}
  const allowed = current ? await chrome.permissions.contains({origins:[new URL(current.url).origin+'/*']}) : false;
  let summary = null;
  if (reg) {
    try {
      const table = store.buildStations(reg, cfg);
      if (table.primary && table.rows.length) {
        const cls = store.classifyStations(table, cfg);
        summary = { partial:table.partial, total: table.rows.length, counts: cls.counts, capturedAt: table.capturedAt, source: table.primary.sourcePage || table.primary.url };
      }
    } catch (e) { summary = null; }
  }
  const network = cfg.network || (summary && site.network(summary.source));
  const here = current || siteTabs.find(t => SITE_RE.test(t.url) && site.network(t.url) === network);
  let frames = [];
  if (here) {
    try { const key = 'ksa.tab.' + here.id; const got = await chrome.storage.session.get(key); frames = Object.keys(got[key] || {}).map((k) => got[key][k]); } catch (e) { frames = []; }
  }
  return { summary, siteOpen: Boolean(here), sourceTab:here, frames, current, allowed, cfg, pages:site.pagesFor(reg,cfg) };
}

/* ------------------------------------------------------------------ actions */

async function openViewer(hash) {
  if (lastState?.current) await chrome.storage.local.set({[KEY_CFG]:lastState.cfg});
  try { await chrome.runtime.sendMessage({ type: 'ksa:open-viewer', hash: hash || '' }); } catch (e) { /* the worker was asleep: the next try wakes it */ }
  window.close();
}

async function openSite() {
  const url = lastState?.current?.url || lastState?.pages.get(lastState.cfg.network) || lastState?.summary?.source;
  if (!site.isSensorMap(url)) {
    message = {text:'Choose a network below to open its SensorMap.'}; paint(); return;
  }
  await chrome.tabs.create({ url });
  window.close();
}

async function scan() {
  if(lastState?.current && !lastState.allowed) return enableCurrent();
  const previous = lastState?.summary?.capturedAt || 0;
  message = { text: 'Scanning the Sensor Map page.' };
  paint();
  let res = null;
  try { res = await chrome.runtime.sendMessage({ type: 'ksa:rescan', tabId:lastState?.sourceTab?.id, network:lastState?.cfg.network }); } catch (e) { res = null; }
  if (!res || res.error) message = { text: 'The scan could not run. Reload the Sensor Map page and try again.' };
  else if (!res.tabs) message = { text: 'The Sensor Map page is not open.' };
  else if (!res.reached) message = { text: 'The Sensor Map page did not answer. Reload it once, then try again.' };
  else {
    message = { text: 'Scan requested. Checking captured stations…' };
    setTimeout(async () => {
      const state = await readState();
      let text = 'No station records found. Reload the source map and wait for markers.';
      if (state.summary) {
        text = state.summary.capturedAt > previous
          ? 'New capture received. ' + plural(state.summary.total,'station') + ' available.'
          : 'No newer capture received. Reload the source map to refresh the saved records.';
      }
      message = {text};
      await refresh();
    }, 4000);
  }
  refresh();
}

/* ------------------------------------------------------------------ drawing */

function header(st) {
  const s = st.summary;
  const sub = (st.current ? new URL(st.current.url).host : s?.source ? new URL(s.source).host : 'Worldwide SensorMap') + ' · ' + (s ? plural(s.total, 'station') + ', captured ' + ago(s.capturedAt) : 'No station data captured yet');
  return h('header', { class: 'pop-head' },
    h('img', { src: '../icons/icon48.png', alt: '' }),
    h('div', null, h('h1', { text: 'SensorMap Toolkit · 0.8.0' }), h('p', { class: 'sub', text: sub, title: s ? 'Captured ' + fmtClock(s.capturedAt) + ' UTC' : '' })));
}

function counts(s) {
  const c = s.counts;
  const bar = h('div', { class: 'share', 'aria-hidden': 'true' },
    CATS.filter((k) => c[k] > 0).map((k) => h('span', { class: 'c-' + k, style: { flexGrow: String(c[k]) } })));
  const plates = h('div', { class: 'plates' },
    CATS.filter((k) => k !== 'unknown' || c.unknown > 0).map((k) => h('button', {
      type: 'button', class: 'pplate c-' + k, disabled: !c[k],
      title: c[k] ? 'Open the viewer showing only ' + CAT_LABEL[k].toLowerCase() + ' stations' : 'No ' + CAT_LABEL[k].toLowerCase() + ' stations',
      onclick: () => openViewer('filter=' + k)
    }, glyph(k, 22), h('span', { class: 'num', text: fmtNum(c[k]) }), h('span', { class: 'lbl', text: CAT_LABEL[k] }))));
  return [bar, plates];
}

function staleNote(s) {
  if (!s) return null;
  if (!s.capturedAt || s.capturedAt > Date.now()) return h('div',{class:'pop-note',text:'Capture time is unverified. Reload the source.'});
  if (Date.now() - s.capturedAt < STALE_MS) return null;
  return h('div', { class: 'pop-note' }, h('p', { text: 'This data was captured ' + ago(s.capturedAt) + '. Health is judged as of that moment. Open the Sensor Map page to refresh it.' }));
}

function binaryNote(st) {
  const n = st.frames.reduce((a, f) => a + ((f && f.binary) ? f.binary.length : 0), 0);
  if (!n) return null;
  return h('div', { class: 'pop-note' }, h('p', { text: 'The page loaded ' + plural(n, 'response') + ' in a binary format (ArcGIS protobuf) that the Toolkit cannot read. If stations are missing, that may be why. The viewer’s Data tab has details.' }));
}

function emptyBlock(st) {
  const wrap = h('section', { class: 'empty-pop' });
  if (st.siteOpen) {
    wrap.append(h('h2', { text: 'Nothing captured yet' }),
      h('p', { text: 'The Sensor Map page is open. Choose Scan page again. If that finds nothing, reload the page once and wait for the map to finish loading.' }));
  } else {
    wrap.append(h('h2', { text: 'Open the Sensor Map page' }),
      h('p', { text: 'The Toolkit reads what that page loads. Open it, wait for the map to finish loading, then come back here for the counts.' }));
  }
  return wrap;
}

function actions(st) {
  const s = st.summary;
  const rows = [];
  if(st.current && !st.allowed) rows.push(h('button',{type:'button',class:'btn primary',onclick:enableCurrent},'Enable capture on '+new URL(st.current.url).host));
  if (s) {
    rows.push(h('button', { type: 'button', class: 'btn primary', onclick: () => openViewer('tab=overview') }, 'Open station overview'));
    rows.push(h('div', { class: 'two' },
      st.siteOpen ? h('button', { type: 'button', class: 'btn', onclick: scan }, 'Scan page again') : h('button', { type: 'button', class: 'btn', onclick: openSite }, 'Open Sensor Map page'),
      h('button', { type: 'button', class: 'btn', onclick: () => openViewer('tab=layers') }, 'Add data')));
  } else {
    rows.push(st.siteOpen
      ? h('button', { type: 'button', class: 'btn primary', onclick: scan }, 'Scan page again')
      : h('button', { type: 'button', class: 'btn primary', onclick: openSite }, 'Open the Sensor Map page'));
    rows.push(h('div', { class: 'two' },
      h('button', { type: 'button', class: 'btn', onclick: () => openViewer('tab=overview') }, 'Open station overview'),
      h('button', { type: 'button', class: 'btn', onclick: () => openViewer('tab=layers') }, 'Add data')));
  }
  return h('div', { class: 'pop-actions' }, rows);
}

function exports(s) {
  if (!s) return null;
  const b = (label, preset, title) => h('button', { type: 'button', class: 'btn small', title, onclick: () => openViewer('export=' + preset) }, label);
  return h('section', { class: 'pop-export' }, h('h2', { text: 'Export all stations' }),
    h('div', { class: 'row' },
      b('Shapefile', 'shp', 'Open the export options for a shapefile ZIP'),
      b('Excel', 'xlsx', 'Open the export options for a health report workbook'),
      b('CSV', 'csv', 'Open the export options for a CSV file'),
      b('GeoJSON', 'geojson', 'Open the export options for a GeoJSON file')));
}

function paint() {
  const st = lastState;
  if (!st) return;
  const s = st.summary;
  clear(root);
  root.append(header(st));
  const failure=st.frames.find(f=>f.capture?.error && f.capture.at >= (s?.capturedAt || 0));if(failure)root.append(h('div',{class:'pop-note',role:'status'},h('p',{text:failure.capture.error+' Health could not be refreshed. Reload the source to retry.'}))); 
  if (s?.partial) root.append(h('div',{class:'pop-note',text:'Partial capture. Counts may include older records.'}));
  if (s) root.append(...counts(s));
  else root.append(emptyBlock(st));
  const sn = s ? staleNote(s) : null; if (sn) root.append(sn);
  const bn = !s ? binaryNote(st) : null; if (bn) root.append(bn);
  if (message) root.append(h('div', { class: 'pop-note info', role: 'status' }, h('p', { text: message.text })));
  root.append(actions(st));
  root.append(h('section',{class:'pop-actions'},h('button',{class:'btn',onclick:async()=>{
    await chrome.tabs.create({url:chrome.runtime.getURL('ntrip/index.html')});
    window.close();
  }},'NTRIP correction quality')));
  const picker = h('section',{class:'pop-actions'},h('h2',{text:'Open a network'}));
  for (const [network,url] of st.pages) {
    const label = site.pages.find(p => site.network(p.url) === network)?.name || network;
    picker.append(h('button',{class:'btn',onclick:async()=>{
      await chrome.tabs.create({url});
      window.close();
    }},label));
  }
  root.append(picker);
  const ex = exports(s); if (ex) root.append(ex);
  root.append(h('footer',{class:'pop-foot'},h('p',{text:'Map captures are local. NTRIP can connect to the optional Windows companion.'}),h('a',{href:'https://github.com/abdulwasiu1/gnss-sensormap-ntrip/issues',target:'_blank',rel:'noopener',text:'Report a problem'}),h('p',{text:'Independent tool. Not affiliated with, endorsed by, or supported by Trimble Inc.'}))); 
}

async function refresh() {
  lastState = await readState();
  paint();
}

/* ------------------------------------------------------------------ keep it current while it is open */

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' || area === 'local' && (changes[KEY_REG] || changes[KEY_CFG])) refresh();
});
setInterval(() => { if (lastState) paint(); }, 30000);       // "captured 5 min ago" moves on

refresh();

async function enableCurrent() {
  const current=lastState?.current; if(!current) return;
  try {
    const granted=await chrome.permissions.request({origins:[new URL(current.url).origin+'/*']});
    if (!granted) {message={text:'Access was not granted. Station capture is disabled on this site.'}; paint();return;}
    const result=await chrome.runtime.sendMessage({type:'ksa:enable-site',url:current.url,tabId:current.id});
    if (!result) throw new Error('The capture service did not respond. Reopen the toolkit.');
    if (!result.error) await chrome.tabs.reload(current.id);
    message={text: result?.error || 'Capture enabled. Reloading '+new URL(current.url).host+' to capture station data.'};
    await refresh();
  } catch(e) {message={text:e.message};paint();}
}
