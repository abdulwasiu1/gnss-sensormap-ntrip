import {h,clear,toast,CAT_LABEL} from './dom.js';
import {S,actions,visibleStations} from './state.js';
import {workspaceEpoch,writeWorkspace} from './workspace-store.js';
import {importWorker} from './worker-client.js';
import {canvasOverlay} from './map-overlays.js';
const L=window.L,sp=window.__ksa.spatial;
export const GIS={selected:new Map(),origin:null,drawings:null,triangles:null,buffers:null,nearest:null,table:null,map:null,editing:null};
const label=(l,i)=>String(l.rows[i]?.[l.labelField>=0?l.labelField:l.headers.findIndex(k=>/^(id|name|station|code)$/i.test(k))]??`${l.name} ${i+1}`);
export function layerFeature(l,i){return l.features?.[i]||{type:'Feature',geometry:{type:'Point',coordinates:l.pointCoordinates?.[i]||[l.lons[i],l.lats[i]]},properties:Object.fromEntries(l.headers.map((k,c)=>[k,l.rows[i][c]??null]))};}
export function importedPoint(l,i){const f=layerFeature(l,i);return {key:'L:'+l.id+':'+i,name:label(l,i),source:l.name,layerId:l.id,index:i,coordinates:f.geometry.type==='Point'?f.geometry.coordinates:null,feature:f};}
export function stationPoint(st){const source=S.table?.primary?.sourcePage||'CORS',coordinates=st.row.hasCoords?[st.row.lon,st.row.lat]:null;return {key:'C:'+st.key,name:st.name,source,stationKey:st.key,coordinates,cat:st.cat,feature:coordinates?{type:'Feature',geometry:{type:'Point',coordinates},properties:{...st.row.rec,STATION:st.name,HEALTH:CAT_LABEL[st.cat],REASON:st.res.reasons.join('; '),SOURCE:source,CAPTURED:new Date(S.table.capturedAt).toISOString()}}:null};}
let highlights,selectionCanvas,distanceCanvas,toolsRoot,tableState=null,geometryWrite=Promise.resolve(),operation=0,analysisWorker=null,boxMode=false;
const pause=()=>new Promise(r=>setTimeout(r,0));
function selectedPoints(){return Array.from(GIS.selected.values()).flatMap(p=>p.coordinates?[p]:p.feature?.geometry?.type==='MultiPoint'?p.feature.geometry.coordinates.map((coordinates,i)=>({...p,key:p.key+':'+i,name:p.name+' '+(i+1),coordinates})):[]);}
function paintSelection(ctx,map,size){ctx.strokeStyle='#147cff';ctx.lineWidth=3;for(const p of selectedPoints()){const q=map.latLngToContainerPoint([p.coordinates[1],p.coordinates[0]]);if(q.x<0||q.y<0||q.x>size.x||q.y>size.y)continue;ctx.beginPath();ctx.arc(q.x,q.y,11,0,Math.PI*2);ctx.stroke();}}
function paintDistances(ctx,map,size){
  const occupied=new Map();ctx.font='12px "Readex Pro", sans-serif';ctx.textAlign='center';
  GIS.triangles?.eachLayer(l=>{
    const f=l.feature,c=f?.geometry?.coordinates;if(!c)return;
    const a=map.latLngToContainerPoint([c[0][1],c[0][0]]),b=map.latLngToContainerPoint([c[1][1],c[1][0]]),x=(a.x+b.x)/2,y=(a.y+b.y)/2;
    if(x<0||y<0||x>size.x||y>size.y)return;
    const text=f.properties.distance_km.toFixed(3)+' km',w=ctx.measureText(text).width,rect={left:x-w/2-7,right:x+w/2+7,top:y-14,bottom:y+11},cells=[];
    for(let cx=Math.floor(rect.left/100);cx<=Math.floor(rect.right/100);cx++)for(let cy=Math.floor(rect.top/25);cy<=Math.floor(rect.bottom/25);cy++){
      const key=cx+':'+cy;cells.push(key);
      if((occupied.get(key)||[]).some(r=>r.left<rect.right&&r.right>rect.left&&r.top<rect.bottom&&r.bottom>rect.top))return;
    }
    for(const key of cells){if(!occupied.has(key))occupied.set(key,[]);occupied.get(key).push(rect);}
    ctx.fillStyle='rgba(255,255,255,.96)';ctx.fillRect(x-w/2-4,y-11,w+8,19);ctx.fillStyle='#69258b';ctx.fillText(text,x,y+3);
  });
}

export async function selectInBounds(bounds){
  const token=++operation,epoch=workspaceEpoch(),chosen=[];let examined=0;
  const inside=p=>{if(p.coordinates)return bounds.contains([p.coordinates[1],p.coordinates[0]]);if(!p.feature)return false;const b=L.geoJSON(p.feature).getBounds();return b.isValid()&&bounds.intersects(b);};
  if(toolState.selectionScope!=='imported'&&S.stationsVisible)for(const st of visibleStations()){const p=stationPoint(st);if(inside(p))chosen.push(p);}
  if(toolState.selectionScope!=='cors')for(const l of S.layers){if(l.visible===false)continue;for(let i=0;i<l.count;i++){const c=l.pointCoordinates?.[i]||(l.lons?[l.lons[i],l.lats[i]]:null);if(c&&!bounds.contains([c[1],c[0]]))continue;const p=importedPoint(l,i);if(inside(p))chosen.push(p);if(++examined%2000===0){await pause();if(token!==operation||epoch!==workspaceEpoch())return;}}}
  if(token!==operation||epoch!==workspaceEpoch())return;chosen.forEach(p=>GIS.selected.set(p.key,p));GIS.origin=chosen.at(-1)||GIS.origin;redrawSelection();toast(chosen.length+' records selected in this area.');
}
function boxSelect(){if(GIS.editing)throw new Error('Finish editing first.');GIS.map._gnssHandler?.disable();boxMode=true;GIS.map._gnssHandler=new L.Draw.Rectangle(GIS.map,{shapeOptions:{color:'#147cff',fillOpacity:0.08}});GIS.map._gnssHandler.enable();toast('Drag a rectangle around the records to select.');}
function zoomItem(p){if(p.coordinates)GIS.map.setView([p.coordinates[1],p.coordinates[0]],Math.max(GIS.map.getZoom(),13));else if(p.feature){const g=L.geoJSON(p.feature);GIS.map.fitBounds(g.getBounds(),{padding:[40,40],maxZoom:15});}}
function redrawSelection(){
  if(!highlights)return;highlights.clearLayers();
  const summary=document.getElementById('selection-summary');
  if(summary){clear(summary);summary.hidden=!GIS.selected.size;summary.append(h('div',null,h('strong',{text:GIS.selected.size+' selected'}),h('span',{text:'Origin · '+(GIS.origin?.name||'Select a point')})),h('button',{class:'btn primary small',text:'Analyze selection',onclick:()=>actions.setTab('tools')}),h('button',{class:'btn small',text:'Clear',onclick:clearSelection}));}
  GIS.selected.forEach(p=>{
    if(!p.coordinates&&p.feature?.geometry?.type!=='MultiPoint')L.geoJSON(p.feature,{interactive:false,style:{color:'#147cff',weight:5,fillOpacity:0.15}}).addTo(highlights);
  });
  selectionCanvas?.redraw();
  renderTools();if(tableState)renderTable();
}
function clearSelection(){operation++;GIS.selected.clear();GIS.origin=null;redrawSelection();}
export function selectItem(p,{toggle=false,zoom=false,fromMap=false}={}){
  if(toggle&&GIS.selected.has(p.key)){GIS.selected.delete(p.key);if(GIS.origin?.key===p.key)GIS.origin=Array.from(GIS.selected.values()).at(-1)||null;}
  else{GIS.selected.set(p.key,p);GIS.origin=p;}
  if(fromMap&&p.layerId){openTable(p.layerId,{index:p.index});}
  if(zoom)zoomItem(p);redrawSelection();
}
export function removeLayerSelection(id){for(const [k,p] of GIS.selected)if(p.layerId===id)GIS.selected.delete(k);if(GIS.origin?.layerId===id)GIS.origin=null;if(tableState?.layerId===id)closeTable();redrawSelection();}
export function resetNetworkSelection() {
  operation++;
  for (const [key, point] of GIS.selected) {
    if (point.stationKey) GIS.selected.delete(key);
  }
  if (GIS.origin?.stationKey) GIS.origin = null;
  GIS.nearest.clearLayers();
  toolState.results = [];
  closeTable();
  redrawSelection();
  renderTools();
}
export function synchronizeStations(){
  const byKey=new Map(S.stations.map(s=>['C:'+s.key,stationPoint(s)]));
  for(const [key,p] of GIS.selected)if(p.stationKey){if(byKey.has(key))GIS.selected.set(key,byKey.get(key));else GIS.selected.delete(key);}
  if(GIS.origin?.stationKey)GIS.origin=byKey.get(GIS.origin.key)||null;redrawSelection();
}
export async function clearWorkspaceGeometry(){
  operation++;boxMode=false;analysisWorker?.close();analysisWorker=null;
  GIS.map._gnssHandler?.disable();if(GIS.editing){GIS.editing.disable();GIS.editing=null;}GIS.map._gnssEditing=false;GIS.map._gnssDrawing=false;GIS.map.closePopup();
  for(const name of ['drawings','buffers','triangles','nearest'])GIS[name].clearLayers();
  GIS.selected.clear();GIS.origin=null;toolState.results=[];closeTable();redrawSelection();
  distanceCanvas?.redraw();
}
function closeTable(){GIS.table?.remove();GIS.table=null;tableState=null;}
export function openTable(layerId,{index}={}){
  const layer=S.layers.find(l=>l.id===layerId);if(!layer)return;
  if(!tableState||tableState.layerId!==layerId){closeTable();tableState={layerId,page:0,size:10,query:'',indices:null};GIS.table=h('section',{class:'attribute-dock','aria-label':'Attribute table'});document.body.append(GIS.table);}
  if(index!=null){tableState.query='';tableState.indices=null;tableState.page=Math.floor(index/tableState.size);}
  renderTable();
}
function renderTable(){
  const l=S.layers.find(l=>l.id===tableState?.layerId);if(!l)return;
  const t=tableState,root=GIS.table;const focus=document.activeElement?.getAttribute('aria-label'),caret=document.activeElement?.selectionStart;
  clear(root);const search=h('input',{type:'search',class:'input',placeholder:'Search attributes',value:t.query,'aria-label':'Search attributes',oninput:e=>{t.query=e.target.value;t.page=0;t.indices=null;renderTable();}});
  const size=h('select',{class:'input','aria-label':'Records per page',onchange:e=>{t.size=+e.target.value;t.page=0;renderTable();}},[10,20,50,100].map(n=>h('option',{value:n,text:n+' per page'})));size.value=t.size;
  if(!t.indices){const q=t.query.toLowerCase();t.indices=[];for(let i=0;i<l.count;i++)if(!q||l.rows[i].some(v=>String(v??'').toLowerCase().includes(q)))t.indices.push(i);}
  const n=t.indices.length;t.page=Math.max(0,Math.min(t.page,Math.ceil(n/t.size)-1));const start=t.page*t.size;
  root.append(h('div',{class:'attribute-head'},h('h2',{text:l.name+' — Attribute Table'}),search,size,h('button',{class:'btn small',text:'Close table',onclick:closeTable})));
  const body=h('tbody');
  for(const i of t.indices.slice(start,start+t.size)){
    const point=importedPoint(l,i),checked=GIS.selected.has(point.key);
    const box=h('input',{type:'checkbox',checked,'aria-label':'Select record '+(i+1),onchange:()=>selectItem(point,{toggle:true})});
    body.append(h('tr',{class:checked?'selected':'',dataset:{index:i},onclick:e=>{if(e.target.closest('button,input'))return;selectItem(point,{toggle:true});}},h('td',null,box),h('td',null,h('button',{class:'btn small',text:'Zoom',onclick:()=>{selectItem(point);zoomItem(point);}})),l.headers.map((k,c)=>h('td',{text:typeof l.rows[i][c]==='object'?JSON.stringify(l.rows[i][c]):String(l.rows[i][c]??'')}))));
  }
  root.append(h('div',{class:'attribute-scroll'},h('table',null,h('thead',null,h('tr',null,h('th',{text:'Select'}),h('th',{text:'Map'}),l.headers.map(k=>h('th',{text:k})))),body)));
  const selectRows=indices=>{for(const i of indices){const p=importedPoint(l,i);GIS.selected.set(p.key,p);GIS.origin=p;}redrawSelection();};
  root.append(h('div',{class:'attribute-foot'},h('span',{text:`${n?start+1:0}–${Math.min(n,start+t.size)} of ${n} matching / ${l.count} total records`}),h('button',{class:'btn small',text:'Select page',onclick:()=>selectRows(t.indices.slice(start,start+t.size))}),h('button',{class:'btn small',text:'Select all matching',onclick:()=>selectRows(t.indices)}),h('button',{class:'btn small',text:'Clear selection',onclick:clearSelection}),h('button',{class:'btn small',text:'Previous',disabled:t.page===0,onclick:()=>{t.page--;renderTable();}}),h('button',{class:'btn small',text:'Next',disabled:start+t.size>=n,onclick:()=>{t.page++;renderTable();}})));
  if(focus==='Search attributes'){search.focus();if(caret!=null)search.setSelectionRange(caret,caret);}
}
function saveGeometry(){distanceCanvas?.redraw();const epoch=workspaceEpoch(),geometry={drawings:GIS.drawings.toGeoJSON(12),buffers:GIS.buffers.toGeoJSON(12),triangles:GIS.triangles.toGeoJSON(12)};geometryWrite=geometryWrite.catch(()=>{}).then(()=>writeWorkspace(()=>chrome.storage.local.set({'gnss.geometry':geometry}),epoch));geometryWrite.catch(e=>{if(epoch===workspaceEpoch())toast('Could not save geometry: '+e.message,'error');});}
function describe(layer){
  const f=layer.toGeoJSON(12),g=f.geometry;const meta=f.properties||{};
  if(g.type==='LineString')meta.length_km=sp.length(g.coordinates)/1000;
  if(g.type==='Polygon')meta.area_km2=sp.area(g.coordinates)/1e6;
  if(!meta.id)meta.id=crypto.randomUUID();layer.feature={...f,properties:meta};
  const text=g.type+(meta.length_km!=null?' · '+meta.length_km.toFixed(3)+' km':'')+(meta.area_km2!=null?' · '+meta.area_km2.toFixed(4)+' km²':'');
  layer.bindPopup(()=>h('div',{class:'pop'},h('strong',{text}),h('p',{class:'help',text:'Spherical measurements; not survey-grade observations.'}),h('button',{class:'btn small',text:'Select',onclick:()=>{selectItem({key:'D:'+meta.id,name:'Drawing '+meta.id.slice(0,6),source:'Drawings',coordinates:g.type==='Point'?g.coordinates:null,feature:layer.toGeoJSON(12),drawingId:meta.id});}}),h('button',{class:'btn small danger',text:'Delete',onclick:()=>{GIS.drawings.removeLayer(layer);GIS.selected.delete('D:'+meta.id);if(GIS.origin?.key==='D:'+meta.id)GIS.origin=null;redrawSelection();saveGeometry();}})));
  layer.on('click',()=>{if(g.type==='Point')selectItem({key:'D:'+meta.id,name:'Drawn point',source:'Drawings',coordinates:g.coordinates,feature:layer.toGeoJSON(12),drawingId:meta.id});});
}
function addTriangleFeature(f){const g=L.geoJSON(f,{style:{color:'#8a37b6',weight:3}});g.eachLayer(l=>{l.bindTooltip(f.properties.distance_km.toFixed(3)+' km',{direction:'center',className:'distance-label'});GIS.triangles.addLayer(l);});}
export async function initWorkspace(map,root){
  GIS.map=map;toolsRoot=root;highlights=L.layerGroup().addTo(map);
  GIS.drawings=L.featureGroup().addTo(map);GIS.buffers=L.featureGroup().addTo(map);GIS.triangles=L.featureGroup().addTo(map);GIS.nearest=L.featureGroup().addTo(map);
  selectionCanvas=canvasOverlay(paintSelection).addTo(map);distanceCanvas=canvasOverlay(paintDistances).addTo(map);
  map.on(L.Draw.Event.CREATED,e=>{if(boxMode){boxMode=false;selectInBounds(e.layer.getBounds());return;}GIS.drawings.addLayer(e.layer);describe(e.layer);saveGeometry();});
  map.on(L.Draw.Event.EDITED,()=>{GIS.drawings.eachLayer(l=>{l.off('click');describe(l);const f=l.toGeoJSON(12),key='D:'+f.properties.id,old=GIS.selected.get(key);if(old){const p={...old,feature:f,coordinates:f.geometry.type==='Point'?f.geometry.coordinates:null};GIS.selected.set(key,p);if(GIS.origin?.key===key)GIS.origin=p;}});redrawSelection();saveGeometry();});
  map.on('draw:drawstart',()=>{map._gnssDrawing=true;});map.on('draw:drawstop',()=>{boxMode=false;setTimeout(()=>map._gnssDrawing=false,0);});
  const saved=(await chrome.storage.local.get('gnss.geometry'))['gnss.geometry'];
  if(saved){for(const f of saved.drawings?.features||[])L.geoJSON(f,{style:{color:'#006f75'}}).eachLayer(l=>{GIS.drawings.addLayer(l);describe(l);});for(const f of saved.buffers?.features||[])L.geoJSON(f,{style:{color:f.properties.color||'#147cff',fillOpacity:f.properties.fillOpacity??0.15}}).eachLayer(l=>GIS.buffers.addLayer(l));for(const f of saved.triangles?.features||[])addTriangleFeature(f);}
  distanceCanvas.redraw();actions.openTable=openTable;actions.workspaceRefresh=redrawSelection;actions.boxSelect=boxSelect;document.fonts.ready.then(()=>{selectionCanvas.redraw();distanceCanvas.redraw();});renderTools();
}
function guarded(fn){return async()=>{try{await fn();}catch(e){toast(e.message,'error');}};}
const toolState={distance:1000,unit:'m',color:'#147cff',opacity:0.15,scope:'both',selectionScope:'both',active:false,results:[]};
function points(){const out=[];if(toolState.scope!=='imported')for(const s of S.stations)if(s.row.hasCoords&&(!toolState.active||s.cat==='active'))out.push(stationPoint(s));if(toolState.scope!=='cors')for(const l of S.layers)for(let i=0;i<l.count;i++){const p=importedPoint(l,i);if(p.coordinates)out.push(p);else if(p.feature.geometry.type==='MultiPoint')p.feature.geometry.coordinates.forEach((c,j)=>out.push({...p,key:p.key+':'+j,name:p.name+' '+(j+1),coordinates:c}));}return out;}
function renderTools(){
  if(!toolsRoot)return;clear(toolsRoot);toolsRoot.append(h('button',{class:'btn danger clear-workspace',text:'Clear added data',onclick:()=>actions.clearWorkspace()}));const btn=(text,fn)=>h('button',{class:'btn small',text,onclick:guarded(fn)});
  const selected=Array.from(GIS.selected.values());const draw=kind=>{document.getElementById('empty').hidden=true;if(GIS.editing)throw new Error('Finish editing before drawing.');if(GIS.map._gnssHandler)GIS.map._gnssHandler.disable();boxMode=false;const Handler={Point:L.Draw.Marker,Line:L.Draw.Polyline,Polygon:L.Draw.Polygon}[kind];GIS.map._gnssHandler=new Handler(GIS.map,{showArea:true,metric:true,shapeOptions:{color:'#006f75'}});GIS.map._gnssHandler.enable();};
  const sources=h('select',{class:'input','aria-label':'Bulk selection sources',onchange:e=>toolState.selectionScope=e.target.value},[['both','CORS and added data'],['cors','CORS only'],['imported','Added data only']].map(([value,text])=>h('option',{value,text})));sources.value=toolState.selectionScope;
  toolsRoot.append(h('h2',{text:'GIS tools'}),h('p',{class:'help',text:'Drag a box or select everything in the current map view. Table selection also supports all matching records. The last selected point is the origin.'}),sources,h('div',{class:'btnrow'},btn('Box select',boxSelect),btn('Select visible',()=>selectInBounds(GIS.map.getBounds())),btn('Clear selection',clearSelection)),h('p',{text:`${selected.length} selected · Origin: ${GIS.origin?.name||'none'}`}),h('div',{class:'tool-selection'},selected.slice(0,50).map(p=>btn('× '+p.name,()=>selectItem(p,{toggle:true})))),selected.length>50?h('p',{class:'help',text:`Plus ${selected.length-50} other selected records.`}):null);
  toolsRoot.append(h('h3',{text:'Draw and measure'}),h('div',{class:'btnrow'},btn('Point',()=>draw('Point')),btn('Line',()=>draw('Line')),btn('Polygon',()=>draw('Polygon')),btn('Cancel drawing',()=>GIS.map._gnssHandler?.disable()),btn(GIS.editing?'Save edits':'Edit vertices',()=>{if(GIS.map._gnssDrawing)throw new Error('Finish or cancel drawing first.');if(GIS.editing){GIS.editing.save();GIS.editing.disable();GIS.editing=null;GIS.map._gnssEditing=false;saveGeometry();}else{GIS.editing=new L.EditToolbar.Edit(GIS.map,{featureGroup:GIS.drawings,selectedPathOptions:{}});GIS.editing.enable();GIS.map._gnssEditing=true;}renderTools();}),btn('Clear drawings',()=>{if(GIS.editing){GIS.editing.disable();GIS.editing=null;}GIS.map._gnssEditing=false;GIS.drawings.clearLayers();for(const[k,p]of GIS.selected)if(p.drawingId)GIS.selected.delete(k);if(GIS.origin?.drawingId)GIS.origin=null;redrawSelection();saveGeometry();})));
  const input=h('input',{type:'number',class:'input',min:toolState.unit==='km'?'0.05':'50',max:toolState.unit==='km'?'100':'100000',step:'any',value:toolState.distance,'aria-label':'Buffer distance',oninput:e=>toolState.distance=+e.target.value});
  const unit=h('select',{class:'input','aria-label':'Buffer units',onchange:e=>{toolState.distance*=e.target.value==='km'?0.001:1000;toolState.unit=e.target.value;renderTools();}},h('option',{value:'m',text:'Metres'}),h('option',{value:'km',text:'Kilometres'}));unit.value=toolState.unit;
  const color=h('input',{type:'color',value:toolState.color,'aria-label':'Buffer outline colour',oninput:e=>toolState.color=e.target.value});
  const opacity=h('input',{type:'range',min:0,max:1,step:0.05,value:toolState.opacity,'aria-label':'Buffer fill opacity',oninput:e=>toolState.opacity=+e.target.value});
  toolsRoot.append(h('h3',{text:'Buffer · 50 m to 100 km'}),h('div',{class:'btnrow'},input,unit,color),h('div',{class:'btnrow'},[1,10,50,100].map(km=>btn(km+' km',()=>{toolState.unit='km';toolState.distance=km;renderTools();}))),h('label',{class:'field'},'Fill opacity',opacity),btn('Buffer selected points',()=>{
    const pp=selectedPoints();if(!pp.length)throw new Error('Select a CORS, imported or drawn point first.');const metres=toolState.distance*(toolState.unit==='km'?1000:1);
    const ff=pp.map(p=>sp.buffer(p.coordinates,metres));ff.forEach((f,i)=>{Object.assign(f.properties,{name:pp[i].name,color:toolState.color,fillOpacity:toolState.opacity});L.geoJSON(f,{style:{color:toolState.color,weight:2,fillOpacity:toolState.opacity}}).eachLayer(l=>{l.bindPopup(h('div',null,h('p',{text:pp[i].name+' · '+metres+' m'}),btn('Remove buffer',()=>{GIS.buffers.removeLayer(l);saveGeometry();})));GIS.buffers.addLayer(l);});});GIS.map.fitBounds(GIS.buffers.getBounds(),{padding:[30,30]});saveGeometry();
  }),btn('Clear buffers',()=>{GIS.buffers.clearLayers();saveGeometry();}));
  toolsRoot.append(h('h3',{text:'Triangulation distances'}),h('p',{class:'help',text:'Connect three or more distinct selected points with Delaunay triangles. Edge distances are in kilometres. Zoom in or hover an edge to read overlapping labels.'}),btn('Triangulate selected points',async()=>{
    const token=++operation,epoch=workspaceEpoch(),pp=selectedPoints().map(({key,name,coordinates})=>({key,name,coordinates}));
    analysisWorker?.close();const worker=analysisWorker=importWorker();toast('Calculating triangulation…');
    try{const result=await worker.call('triangulate',{points:pp});if(token!==operation||epoch!==workspaceEpoch())return;GIS.triangles.clearLayers();
      for(let i=0;i<result.features.length;i++){addTriangleFeature(result.features[i]);if(i%1000===999){await pause();if(token!==operation||epoch!==workspaceEpoch())return;}}
      saveGeometry();toast(`${result.points} points · ${result.triangles} triangles · ${result.features.length} measured edges`);
    }finally{worker.close();if(analysisWorker===worker)analysisWorker=null;}
  }),btn('Clear triangle',()=>{operation++;analysisWorker?.close();GIS.triangles.clearLayers();saveGeometry();}));
  const scope=h('select',{class:'input','aria-label':'Nearest point sources',onchange:e=>toolState.scope=e.target.value},[['both','CORS and imported points'],['cors','CORS only'],['imported','Imported points only']].map(([value,text])=>h('option',{value,text})));scope.value=toolState.scope;
  const active=h('input',{type:'checkbox',checked:toolState.active,onchange:e=>toolState.active=e.target.checked});
  toolsRoot.append(h('h3',{text:'Find five nearest'}),scope,h('label',null,active,' Active CORS stations only'),btn('Find Nearest',()=>{if(!GIS.origin?.coordinates)throw new Error('Select an origin point first.');toolState.results=sp.nearest(GIS.origin,points());GIS.nearest.clearLayers();toolState.results.forEach(p=>L.circleMarker([p.coordinates[1],p.coordinates[0]],{radius:13,color:'#a638a0',weight:3,fillOpacity:0.1}).addTo(GIS.nearest));renderTools();}),btn('Clear nearest results',()=>{toolState.results=[];GIS.nearest.clearLayers();renderTools();}),h('div',{class:'nearest-results'},toolState.results.map(p=>btn(`${p.name} · ${p.source} · ${(p.distance/1000).toFixed(3)} km`,()=>zoomItem(p)))),h('p',{class:'help',text:'Distances and areas use geographic coordinates on the IUGG mean-radius sphere. These are planning measurements, not GNSS position solutions or survey-grade observations.'}));
  let card=null;Array.from(toolsRoot.children).forEach(el=>{if(el.tagName==='H3'){card=h('section',{class:'tool-card'});toolsRoot.insertBefore(card,el);}if(card)card.append(el);});
  toolsRoot.querySelectorAll('button').forEach(b=>{if(['Buffer selected points','Triangulate selected points','Find Nearest'].includes(b.textContent))b.classList.add('primary');if(/^Clear|^Cancel/.test(b.textContent))b.classList.add('quiet');});
}
