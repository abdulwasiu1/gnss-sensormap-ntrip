import {h,clear,CAT_LABEL,glyph} from './dom.js';
import {S,actions,visibleStations,reasonLine} from './state.js';
let root;
export function initHealth(el){root=el;updateHealth();}
export function updateHealth(){
  if(!root)return;
  const active=document.activeElement?.getAttribute('aria-label');const caret=document.activeElement?.selectionStart;
  clear(root);const p=S.table?.primary;
  const search=h('input',{type:'search',class:'input',value:S.query,placeholder:'Search station ID','aria-label':'Health station search',oninput:e=>{S.query=e.target.value;actions.refreshView();updateHealth();}});
  const filter=h('select',{class:'input','aria-label':'Health category',onchange:e=>{actions.setFilter(e.target.value);updateHealth();}},h('option',{value:'',text:'All health categories'}),Object.entries(CAT_LABEL).map(([value,text])=>h('option',{value,text})));filter.value=S.filterCat||'';
  const sort=h('select',{class:'input','aria-label':'Health sort',onchange:e=>{S.sort=e.target.value;actions.refreshView();updateHealth();}},h('option',{value:'health',text:'Sort by health'}),h('option',{value:'name',text:'Sort by station ID'}));sort.value=S.sort;
  root.append(h('h2',{text:'Network health'}),h('p',{class:'help',text:p?.sourcePage||'No source network captured'}),h('p',{text:`Total stations: ${S.stations.length}`}),h('p',{class:'help',text:S.table?.capturedAt?'Last successful capture: '+new Date(S.table.capturedAt).toISOString():'No successful capture'}),h('p',{class:'note',text:'Yellow includes source health warnings. A Pivot warning does not specify a communication fault. No latency or connection measurements are inferred.'}),search,filter,sort);
  if(S.table?.capturedAt&&Date.now()-S.table.capturedAt>30*60e3)root.append(h('p',{class:'error',text:'Capture is over 30 minutes old. Reload the source SensorMap to refresh. This is a snapshot, not continuous live monitoring.'}));
  if(S.table?.partial)root.append(h('p',{class:'error',text:'Partial capture. Some records may be missing or carried forward from an earlier response.'}));
  const failed=(S.tabStatus||[]).filter(s=>s.capture?.error&&s.capture.at >= (S.table?.capturedAt||0)&&(!S.cfg.network||window.__ksa.site.network(s.href)===S.cfg.network)).sort((a,b)=>b.capture.at-a.capture.at)[0];
  if(failed)root.prepend(h('p',{class:'error',id:'capture-failure',text:failed.capture.error+' Last saved stations are retained. Reload the source page to retry; station health cannot be refreshed until the source responds.'}));
  const list=h('div',{class:'health-list'});visibleStations().forEach(st=>list.append(h('button',{class:'health-row c-'+st.cat+(S.selectedKey===st.key?' selected':''),title:reasonLine(st),onclick:()=>actions.selectStation(st.key,{pan:true,keepTab:true})},h('span',{class:'health-bar'}),glyph(st.cat,16),h('strong',{text:st.name}),h('span',{text:CAT_LABEL[st.cat]}))));root.append(list);
  const selected=S.stations.find(s=>s.key===S.selectedKey);if(selected)root.prepend(h('div',{class:'note'},h('strong',{text:selected.name+' — '+CAT_LABEL[selected.cat]}),h('p',{text:reasonLine(selected)})));
  if(active==='Health station search'){search.focus();if(caret!=null)search.setSelectionRange(caret,caret);}
}
