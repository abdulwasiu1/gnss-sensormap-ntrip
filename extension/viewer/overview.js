import { h, clear, CAT_LABEL, copyText, toast } from './dom.js';
import { S, actions } from './state.js';
import { changes, indexStations } from './capture-comparison.js';

const utc = value => new Date(value).toISOString().slice(0,19).replace('T',' ')+' UTC';
const line = text => h('p', {text});
let searchTerm = '', previousNetwork = '';

export function updateOverview() {
  const root = document.getElementById('panel-overview');
  if (!root) return;
  const focus = root.contains(document.activeElement) ? document.activeElement.id : '';
  const caret = focus === 'overview-search' ? document.activeElement.selectionStart : null;
  clear(root);
  const primary = S.table?.primary;
  const network = primary?.network || primary?.sourcePage || '';
  if (network !== previousNetwork) searchTerm = '';
  previousNetwork = network;
  root.append(h('h2', {text:'Station overview'}));
  if (!primary || !S.stations.length) {
    root.append(line('No station records captured. Open a SensorMap, allow access and scan it from the extension popup.'));
    return;
  }
  const at = Number(S.table.capturedAt);
  const status = (S.tabStatus || []).filter(frame =>
    window.__ksa.site.network(frame.href) === network && frame.capture?.at >= at
  ).sort((a,b) => b.capture.at - a.capture.at)[0];
  const failure = status?.capture?.error;
  const validTime = Number.isFinite(at) && at > 0 && at <= Date.now();
  const late = validTime && Date.now() - at > 1800000;
  root.append(h('p',{class:'capture-time', text:validTime ? 'Captured · '+utc(at) : 'Capture time unverified'}));
  if (failure || late || !validTime || S.table.partial) {
    const warnings = [];
    if (failure) warnings.push(failure + ' Showing the last saved capture.');
    if (late) warnings.push('Capture is over 30 minutes old.');
    if (!validTime) warnings.push('Check the capture time and local clock.');
    if (S.table.partial) warnings.push('Partial capture. Some records may be missing or carried forward.');
    root.append(h('p',{class:'capture-alert',text:warnings.join(' ')}));
  }
  const grid = h('div',{class:'overview-counts'});
  for (const cat of ['active','latency','inactive','unknown']) {
    grid.append(h('div',{class:'c-'+cat}, h('strong',{text:S.cls.counts[cat]}), CAT_LABEL[cat]));
  }
  root.append(grid);
  const key = 'overview-v1:'+network;
  let saved;
  try { saved = JSON.parse(localStorage.getItem(key) || '{}'); } catch { saved = {}; }
  const persist = () => {
    try { localStorage.setItem(key,JSON.stringify(saved)); updateOverview(); }
    catch { root.append(line('Browser storage is full or unavailable. Changes could not be saved.')); }
  };
  root.append(h('h3',{text:'Ask about this capture'}));
  const result = h('div',{'aria-live':'polite'});
  function lookup() {
    clear(result);
    const term = searchTerm.trim().toLowerCase();
    if (!term) return;
    if (/^(hello|hi|help|مرحبا|مساعدة)[!?. ]*$/.test(term)) {
      result.append(line('Enter a station ID, ask “How many stations are active?”, or type “show warnings”.'));
      return;
    }
    if (/tomorrow|predict|will fail|future/.test(term)) {
      result.append(line('A captured map cannot predict future station failures.'));
      return;
    }
    const words = new Set(term.split(/[^\p{L}\p{N}_-]+/u));
    const exact = S.stations.filter(st => words.has(st.name.toLowerCase()));
    const group = Object.entries({inactive:['inactive','offline','down'],latency:['warnings','warning','delayed'],active:['active','online'],unknown:['unknown']}).find(([,keys])=>keys.some(k=>words.has(k)))?.[0];
    if (!exact.length && (group || /count|summary|how many|total/.test(term))) {
      if (!group) result.append(line(S.stations.length+' captured records. '+Object.entries(S.cls.counts).map(([k,n])=>CAT_LABEL[k]+' '+n).join(' · ')));
      else {
        const list=S.stations.filter(st=>st.cat===group);
        result.append(line(CAT_LABEL[group]+' · '+list.length+' captured stations.'));
        if (list.length) result.append(line(list.slice(0,20).map(st=>st.name).join(', ')+(list.length>20?' … See Stations for the full list.':'')));
      }
      return;
    }
    const matches = exact.length ? exact : S.stations.filter(st => st.name.toLowerCase().includes(term));
    if (!matches.length) result.append(line('No matching station in this capture.'));
    for (const st of matches.slice(0,10)) {
      result.append(h('strong',{text:st.name+' · '+CAT_LABEL[st.cat]}),line(st.res.reasons.join(' · ')),
        line(st.res.timestamp ? 'Source timestamp · '+utc(st.res.timestamp) : 'Source observation time unavailable.'));
    }
    if (matches.length>10) result.append(line('First 10 of '+matches.length+' matches. Enter a longer station ID.'));
  }
  const search = h('input',{id:'overview-search',type:'search',class:'input',placeholder:'Station ID, summary, or show warnings','aria-label':'Ask about this capture',value:searchTerm,oninput:e=>{ searchTerm=e.target.value; lookup(); }});
  root.append(search,result); lookup();
  root.append(h('h3',{text:'Compare shifts'}));
  root.append(h('button',{class:'btn',text:'Reload source map',onclick:actions.reloadSite}));
  const field = S.cls.used.idField || S.cls.used.nameField;
  const rows = indexStations(S.stations,field);
  const eligible = validTime && !failure && !S.table.partial && rows && network;
  const baseline = saved.baseline;
  if (!eligible) root.append(line('Comparison needs a dated capture, unique station IDs and a complete response.'));
  if (!baseline) {
    root.append(line('Save a baseline now. After the next capture, compare station changes here.'));
  } else {
    root.append(line('Baseline · '+utc(baseline.at)+' · '+baseline.rows.length+' stations'));
    if (eligible && field === baseline.field && at > baseline.at) {
      const groups = new Map();
      const summary = [network, 'Baseline '+utc(baseline.at), 'Current capture '+utc(at)];
      if (late) summary.push('Current capture is over 30 minutes old.');
      for (const [id,from,to] of changes(baseline.rows,rows)) {
        let group = 'Other status changes';
        if (to === 'Missing from capture') group = 'Missing from capture';
        else if (from === 'First seen') group = 'First seen';
        else if (to === 'inactive' && ['active','latency'].includes(from)) group = 'Newly inactive';
        else if (to === 'active' && ['inactive','latency'].includes(from)) group = 'Recovered';
        else if (to === 'latency') group = 'New warnings';
        if (!groups.has(group)) groups.set(group,[]);
        groups.get(group).push(id+' · '+(CAT_LABEL[from]||from)+' → '+(CAT_LABEL[to]||to));
      }
      if (!groups.size) {
        root.append(line('No station changes since baseline.'));
        summary.push('No station changes since baseline.');
      }
      for (const [name,items] of groups) {
        const title = name+' ('+items.length+')';
        summary.push(title,...items);
        root.append(h('details',{class:'shift-group',open:items.length<=8},
          h('summary',{text:title}),items.map(line)));
      }
      root.append(h('button',{class:'btn',text:'Copy shift summary',onclick:async()=>{
        toast(await copyText(summary.join('\n')) ? 'Shift summary copied.' : 'Clipboard unavailable.');
      }}));
    } else if (eligible) {
      root.append(line(field !== baseline.field ? 'Station identifier field changed. Save a new baseline.' : 'Waiting for a newer capture.'));
    }
    root.append(h('button',{class:'btn',text:'Forget baseline',onclick:()=>{
      if (confirm('Forget the saved baseline for this network?')) {delete saved.baseline;persist();}
    }}));
  }
  root.append(h('button',{class:'btn primary',disabled:!eligible,text:baseline?'Replace baseline':'Save baseline',onclick:()=>{
    if (baseline && !confirm('Replace this network’s previous baseline with the current capture?')) return;
    saved.baseline={at,field,rows};
    persist();
  }}));
  root.append(h('h3',{text:'Delay warnings'}));
  const delay = h('input',{type:'number',min:'0.001',step:'any',class:'input',value:saved.limit ?? '',placeholder:'Seconds','aria-label':'Delay warning threshold in seconds'});
  root.append(h('label',{},'Warning threshold (seconds)', delay),
    h('button',{class:'btn',text:'Save threshold',onclick:()=>{
      if (!delay.reportValidity()) return;
      saved.limit=delay.value ? delay.valueAsNumber : null; persist();
    }}));
  if (saved.limit>0) {
    const measured = S.stations.filter(st => Number.isFinite(st.res.latencySec));
    const exceed = measured.filter(st=>st.res.latencySec>=saved.limit);
    root.append(line(measured.length+' stations report delay. '+exceed.length+' at or above '+saved.limit+' s.'));
    for (const st of exceed) root.append(line(st.name+' · '+st.res.latencySec+' s · '+CAT_LABEL[st.cat]));
  }
  if (focus==='overview-search') {search.focus();search.setSelectionRange(caret,caret);}
}
