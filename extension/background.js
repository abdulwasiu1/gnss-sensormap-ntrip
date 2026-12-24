/* GNSS CORS SensorMap Tool Kit - service worker.
 * Receives datasets from the page bridge, keeps the registry of captured data, keeps the toolbar badge current,
 * and relays commands (scan again, show layers on the page) between the viewer/popup and the page.
 * Only this worker writes the registry, so there is never more than one writer.
 */
'use strict';

importScripts('core/site.js', 'core/util.js', 'core/geo.js', 'core/csv.js', 'core/extract.js', 'core/health.js', 'core/store.js');

const { store } = self.__ksa;
const KEY_REG = 'ksa.registry';
const KEY_CFG = 'ksa.config';
const SITE_MATCH = ['http://*/*', 'https://*/*'];
const SITE_RE = { test: self.__ksa.site.isSensorMap };
const VIEWER_URL = chrome.runtime.getURL('viewer/viewer.html');

/* ---------------------------------------------------------------------------------------------- registry */

let regPromise = null;
let persistTimer = 0;

function loadRegistry() {
  if (!regPromise) {
    regPromise = chrome.storage.local.get(KEY_REG).then((got) => {
      const r = got[KEY_REG];
      if(!r || r.v!==1 || !r.datasets)return store.newRegistry();
      let migrated=false;
      for(const ds of Object.values(r.datasets)){
        if(ds.network)continue;
        const source=String(ds.sourcePage||ds.url||'').replace(/(\/map\/sensormap(?:out)?\.aspx).*$/i,'$1');
        if(!self.__ksa.site.isSensorMap(source))continue;
        ds.network=self.__ksa.site.network(source);ds.sourcePage=self.__ksa.site.clean(source);migrated=true;
      }
      if(migrated)chrome.storage.local.set({[KEY_REG]:r}).catch(console.error);
      return r;
    }).catch(() => store.newRegistry());
  }
  return regPromise;
}

function persistSoon() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(async () => {
    try { await chrome.storage.local.set({ [KEY_REG]: await loadRegistry() }); }
    catch (e) { console.warn('GNSS CORS SensorMap Tool Kit: could not save captured data', e); }
  }, 300);
}

async function loadConfig() {
  try { const got = await chrome.storage.local.get(KEY_CFG); return got[KEY_CFG] || {}; } catch (e) { return {}; }
}

/* ---------------------------------------------------------------------------------------------- badge */

const badgeTimers = new Map();

function summaryOf(reg, cfg) {
  const table = store.buildStations(reg, cfg);
  if (!table.primary || !table.rows.length) return null;
  const cls = store.classifyStations(table, cfg);
  return { total: table.rows.length, counts: cls.counts, capturedAt: table.capturedAt, source: table.primary.label };
}

async function updateBadge(tabId) {
  if (tabId == null) return;
  let tab = null;
  try { tab = await chrome.tabs.get(tabId); } catch (e) { return; }
  const set = (text, color, title) => {
    chrome.action.setBadgeText({ tabId, text }).catch(() => {});
    if (color) chrome.action.setBadgeBackgroundColor({ tabId, color }).catch(() => {});
    if (chrome.action.setBadgeTextColor && color) chrome.action.setBadgeTextColor({ tabId, color: '#FFFFFF' }).catch(() => {});
    chrome.action.setTitle({ tabId, title: title || 'GNSS CORS SensorMap Tool Kit' }).catch(() => {});
  };
  if (!tab || !SITE_RE.test(tab.url || '')) { set('', null, 'GNSS CORS SensorMap Tool Kit'); return; }
  const s = summaryOf(await loadRegistry(), Object.assign({}, await loadConfig(), {network:self.__ksa.site.network(tab.url)}));
  if (!s) { set('', null, 'GNSS CORS SensorMap Tool Kit: no station data captured yet'); return; }
  const c = s.counts, rated = c.active + c.latency + c.inactive, problems = c.latency + c.inactive;
  const title = `GNSS CORS SensorMap Tool Kit: ${s.total} stations. Active ${c.active}, warnings ${c.latency}, not active ${c.inactive}` + (c.unknown ? `, unknown ${c.unknown}` : '');
  if (!rated) set(String(s.total > 9999 ? '9999' : s.total), '#5B6573', title);
  else if (problems) set(problems > 999 ? '999+' : String(problems), '#B3261E', title);
  else set('OK', '#1B6E3C', title);
}

function updateBadgeSoon(tabId) {
  if (tabId == null || badgeTimers.has(tabId)) return;
  badgeTimers.set(tabId, setTimeout(() => { badgeTimers.delete(tabId); updateBadge(tabId); }, 700));
}

async function siteTabs() {
  try { return (await chrome.tabs.query({ url: SITE_MATCH })).filter(t => SITE_RE.test(t.url || '')); } catch (e) { return []; }
}

async function updateAllBadges() {
  for (const t of await siteTabs()) updateBadgeSoon(t.id);
}

/* ---------------------------------------------------------------------------------------------- tabs: injection, rescan, layers */

async function inject(tabId) {
  // Used for tabs that were already open when the extension was installed. Re-running is harmless: each script guards against doubles.
  await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, world: 'MAIN', files: ['content/hook.bundle.js'] });
  await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, world: 'ISOLATED', files: ['content/bridge.bundle.js'] });
}

function sendToTab(tabId, msg) {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, msg, (res) => { void chrome.runtime.lastError; resolve(res || null); });
  });
}

async function rescan(tabId, network) {
  const tabs = tabId != null ? [await chrome.tabs.get(tabId)].filter(t => SITE_RE.test(t.url || '')) : (await siteTabs()).filter(t => !network || self.__ksa.site.network(t.url) === network);
  let reached = 0, injected = 0;
  for (const t of tabs) {
    let res = await sendToTab(t.id, { type: 'ksa:rescan' });
    if (!res) {
      try { await inject(t.id); injected++; await new Promise((r) => setTimeout(r, 400)); res = await sendToTab(t.id, { type: 'ksa:rescan' }); } catch (e) { /* tab not reachable */ }
    }
    if (res) reached++;
  }
  return { tabs: tabs.length, reached, injected };
}

/* ---------------------------------------------------------------------------------------------- per-tab status (for the popup) */

async function saveStatus(tabId, frameId, status) {
  if (tabId == null) return;
  const key = 'ksa.tab.' + tabId;
  try {
    const got = await chrome.storage.session.get(key);
    const cur = got[key] || {};
    cur[frameId || 0] = status;
    await chrome.storage.session.set({ [key]: cur });
  } catch (e) { /* session storage may be unavailable */ }
}

/* ---------------------------------------------------------------------------------------------- messages */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string' || msg.type.indexOf('ksa:') !== 0) return false;
  const tabId = sender.tab ? sender.tab.id : null;
  const extensionPage=!!sender.url && sender.url.startsWith(chrome.runtime.getURL('')) && !sender.url.startsWith(chrome.runtime.getURL('content/'));
  if(!['ksa:datasets','ksa:hello','ksa:status'].includes(msg.type)&&!extensionPage){sendResponse({error:'Extension page required.'});return false;}
  if(['ksa:datasets','ksa:hello','ksa:status'].includes(msg.type)&&(!sender.tab||!SITE_RE.test(sender.url||''))){sendResponse({ok:false});return false;}

  switch (msg.type) {
    case 'ksa:datasets': {
      if (!sender.tab || !SITE_RE.test(sender.url || sender.tab.url || '')) { sendResponse({ ok: false }); return false; }
      loadRegistry().then((reg) => {
        const page = self.__ksa.site.clean(sender.url || sender.tab.url);
        const network = self.__ksa.site.network(page);
        const datasets = (Array.isArray(msg.datasets) ? msg.datasets : []).filter(ds => ds && ds.network === network).map(ds => Object.assign({}, ds, {sourcePage:page,network}));
        store.mergeIncoming(reg, datasets, Date.now());
        persistSoon();
        updateBadgeSoon(tabId);
        sendResponse({ ok: true });
      });
      return true;
    }
    case 'ksa:hello': {
      sendResponse({ok:true});
      updateBadgeSoon(tabId);
      return true;
    }
    case 'ksa:status': {
      saveStatus(tabId, sender.frameId, msg.status).then(() => sendResponse({ ok: true }));
      return true;
    }
    case 'ksa:enable-site': {
      enableSite(msg.url, msg.tabId).then(sendResponse, e => sendResponse({error:e.message}));
      return true;
    }
    case 'ksa:rescan': {
      rescan(msg.tabId != null ? msg.tabId : null, msg.network).then(sendResponse, (e) => sendResponse({ error: String(e && e.message || e) }));
      return true;
    }
    case 'ksa:clear-data': {
      loadRegistry().then(async (reg) => {
        if (msg.key) delete reg.datasets[msg.key]; else reg.datasets = {};
        reg.skipped = []; reg.updatedAt = Date.now();
        clearTimeout(persistTimer);
        await chrome.storage.local.set({ [KEY_REG]: reg });
        updateAllBadges();
        sendResponse({ ok: true });
      });
      return true;
    }
    case 'ksa:open-viewer': {
      openViewer(msg.hash || '').then(() => sendResponse({ ok: true }));
      return true;
    }
    default:
      return false;
  }
});

// tabs.query cannot match the extension's own pages without the broad "tabs" permission (which would show a
// "read your browsing history" warning at install), so the open viewer is found through runtime.getContexts instead.
async function findViewerTab() {
  try {
    const contexts = await chrome.runtime.getContexts({ contextTypes: ['TAB'] });
    const hit = contexts.find((c) => c.tabId >= 0 && (c.documentUrl || '').indexOf(VIEWER_URL) === 0);
    return hit ? { id: hit.tabId, windowId: hit.windowId } : null;
  } catch (e) { return null; }
}

async function openViewer(hash) {
  const url = VIEWER_URL + '#'+(hash?hash+'&':'')+'open='+Date.now();
  const existing = await findViewerTab();
  if (existing) {
    try {
      await chrome.tabs.update(existing.id, { active: true, url });
      if (existing.windowId >= 0) await chrome.windows.update(existing.windowId, { focused: true }).catch(() => {});
      return;
    } catch (e) { /* the tab was closed a moment ago: open a new one below */ }
  }
  await chrome.tabs.create({ url });
}

/* ---------------------------------------------------------------------------------------------- lifecycle */

chrome.runtime.onInstalled.addListener(async () => {
  await syncPermissions();
  for (const t of await siteTabs()) {
    try { await inject(t.id); } catch (e) { /* the tab may be discarded or still loading; it will get the scripts on its next load */ }
    updateBadgeSoon(t.id);
  }
});

chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'complete' || info.url) updateBadgeSoon(tabId);
});
chrome.tabs.onActivated.addListener((info) => updateBadgeSoon(info.tabId));
chrome.tabs.onRemoved.addListener((tabId) => { chrome.storage.session.remove('ksa.tab.' + tabId).catch(() => {}); });

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[KEY_CFG]) updateAllBadges();
});

// Only origins explicitly granted by the user get persistent content scripts.
let permissionSync=Promise.resolve();
function syncPermissions(){permissionSync=permissionSync.catch(()=>{}).then(syncPermissionsNow);return permissionSync;}
async function syncPermissionsNow() {
  const granted = await chrome.permissions.getAll();
  const current = await chrome.scripting.getRegisteredContentScripts();
  const origins = (granted.origins || []).filter(o=>/^https?:/.test(o));
  if (!origins.length) { if (current.length) await chrome.scripting.unregisterContentScripts({ids:current.map(s=>s.id)}); return; }
  const desired = [
    {id:'sensor-main', matches:origins, js:['content/hook.bundle.js'], runAt:'document_start', world:'MAIN'},
    {id:'sensor-bridge', matches:origins, js:['content/bridge.bundle.js'], runAt:'document_start', world:'ISOLATED'}
  ];
  const existing = new Set(current.map(s=>s.id));
  const updates=desired.filter(s=>existing.has(s.id)), additions=desired.filter(s=>!existing.has(s.id));
  if(updates.length)await chrome.scripting.updateContentScripts(updates);
  if(additions.length)await chrome.scripting.registerContentScripts(additions);
}
async function enableSite(url, tabId) {
  if (!SITE_RE.test(url)) throw new Error('Open a compatible /Map/SensorMap.aspx or SensorMapOut.aspx page.');
  const origin = new URL(url).origin + '/*';
  if (!await chrome.permissions.contains({origins:[origin]})) throw new Error('Site permission was not granted.');
  await syncPermissions();
  const cfg = await loadConfig(); cfg.sourcePage = self.__ksa.site.clean(url); cfg.network = self.__ksa.site.network(url); delete cfg.primaryKey;
  await chrome.storage.local.set({[KEY_CFG]: cfg});
  await inject(tabId);
  return rescan(tabId);
}
chrome.permissions.onAdded.addListener(()=>syncPermissions().catch(console.error));
chrome.permissions.onRemoved.addListener(()=>syncPermissions().catch(console.error));
chrome.runtime.onStartup.addListener(()=>syncPermissions().catch(console.error));
syncPermissions().catch(console.error);
