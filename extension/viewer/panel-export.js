import {renderMapSnapshot} from './map-snapshot.js';
import {mapPdf} from './map-pdf.js';
import {h,clear,download,toast,CAT_LABEL} from './dom.js';
import {S,actions,visibleStations} from './state.js';
import {GIS} from './workspace.js';
import {exportFeatures,encodeData} from './data-export.js';
let scopeSelect,root;
const COLORS={active:'#00A086',inactive:'#D03B3B',latency:'#EDA100',unknown:'#8A9697'};
export function refreshExport(){if(!scopeSelect)return;const value=scopeSelect.value;clear(scopeSelect);[['cors-all','All CORS stations'],['cors-filtered','Filtered CORS stations'],['cors-selected','Selected CORS stations'],['selected','All selected features'],...S.layers.map(l=>[l.id,l.name]),['drawings','Drawings'],['buffers','Buffers'],['triangles','Triangulation']].forEach(([value,text])=>scopeSelect.append(h('option',{value,text})));if(Array.from(scopeSelect.options).some(o=>o.value===value))scopeSelect.value=value;}
const guard=fn=>async()=>{try{await fn();}catch(e){toast(e.message||String(e),'error');}};
export function initExport(el){
  root=el;scopeSelect=h('select',{class:'input','aria-label':'Export dataset'});refreshExport();
  const format=h('select',{class:'input','aria-label':'GIS export format'},['geojson','csv','xlsx','shp','kml','kmz'].map(value=>h('option',{value,text:value==='shp'?'Shapefile ZIP':value.toUpperCase()})));
  actions.setExportPreset=value=>{if(Array.from(format.options).some(o=>o.value===value))format.value=value;};
  const title=h('input',{class:'input',value:'GNSS CORS Network','aria-label':'Map title',maxlength:120});
  const page=h('select',{class:'input','aria-label':'Page size'},['A4','A3'].map(value=>h('option',{value,text:value})));
  const orientation=h('select',{class:'input','aria-label':'Orientation'},['landscape','portrait'].map(value=>h('option',{value,text:value})));
  const date=h('input',{type:'checkbox',checked:true,'aria-label':'Include date'});
  const dpi=h('select',{class:'input','aria-label':'Output resolution'},[150,300].map(value=>h('option',{value,text:value+' dpi'})));
  const btn=(text,fn)=>h('button',{class:'btn',text,onclick:guard(fn)});
  root.append(h('button',{class:'btn danger clear-workspace',text:'Clear added data',onclick:()=>actions.clearWorkspace()}));
  root.append(h('h2',{text:'GIS data export'}),scopeSelect,format,btn('Save dataset',async()=>{const fc=exportFeatures(scopeSelect.value);const bytes=await encodeData(fc,format.value);const ext=format.value==='shp'?'zip':format.value;download(bytes,'GNSS-CORS_'+scopeSelect.selectedOptions[0].textContent.replace(/[^a-zA-Z0-9_-]+/g,'_')+'.'+ext,'application/octet-stream');}),h('p',{class:'help',text:'All exports use WGS84. CSV/Excel include point longitude/latitude and complete geometry as GeoJSON text. Shapefile ZIPs include .prj, UTF-8 .cpg, field mapping and a lossless GeoJSON companion; DBF names/text and 2D geometry have format limits.'}),btn('Station health workbook',async()=>{if(!S.cls)throw new Error('No captured stations.');const r=await window.__ksa.exporter.healthXlsx(S.table,S.cls);download(r.bytes,r.filename,r.mime);}),btn('Station shapefiles by health',async()=>{if(!S.cls)throw new Error('No captured stations.');const r=await window.__ksa.exporter.shapefileZip(S.table,S.cls,{all:true,byCategory:true});download(r.bytes,r.filename,r.mime);}),h('h2',{text:'Map export'}),h('label',{class:'field'},'Title',title),h('div',{class:'btnrow'},page,orientation,dpi),h('label',null,date,' Include date'),h('p',{class:'help',text:'Uses Natural Earth country boundaries with the current extent, visible layers, labels, buffers and drawings. Coordinates appear along the map edges.'}),h('div',{class:'btnrow'},btn('Preview layout',()=>makeMap({title:title.value,page:page.value,orientation:orientation.value,date:date.checked,dpi:+dpi.value,format:'preview'})),btn('Save PNG',()=>makeMap({title:title.value,page:page.value,orientation:orientation.value,date:date.checked,dpi:+dpi.value,format:'png'})),btn('Save PDF',()=>makeMap({title:title.value,page:page.value,orientation:orientation.value,date:date.checked,dpi:+dpi.value,format:'pdf'}))));
}
function wrap(ctx,text,max){const words=String(text).split(/\s+/),lines=[];let line='';for(const word of words){const test=line?line+' '+word:word;if(ctx.measureText(test).width>max&&line){lines.push(line);line=word;}else line=test;}if(line)lines.push(line);return lines;}
export async function makeMap(o){
  const map = window.__ksaViewer.map.map;
  if(map._gnssDrawing||GIS.editing)throw new Error('Finish drawing or editing before exporting.');
  toast('Preparing map layout…');
  await document.fonts.ready;map.closePopup();
  const countries=await fetch('../lib/natural-earth-countries.geojson').then(r=>{if(!r.ok)throw new Error('Natural Earth background unavailable');return r.json();});
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const snapshot = renderMapSnapshot(map, countries, o.dpi);
  const legend=[];if(S.stationsVisible!==false){const cats=new Set(visibleStations().map(s=>s.cat));for(const cat of cats)legend.push({name:CAT_LABEL[cat],color:COLORS[cat],shape:cat==='inactive'?'square':cat==='latency'?'triangle':'circle'});}
  S.layers.filter(l=>l.visible).forEach(l=>{const types=new Set(l.features?.map(f=>f.geometry.type.includes('Point')?'point':f.geometry.type.includes('Polygon')?'polygon':'line')||['point']);for(const type of types)legend.push({name:l.name+(types.size>1?' · '+type:''),color:l.color,shape:type==='point'?l.shape:type==='polygon'?'square':'line'});});const bufferColors=new Set(GIS.buffers.getLayers().map(l=>l.options.color||'#147cff'));for(const color of bufferColors)legend.push({name:'Buffer',color,shape:'circle'});if(GIS.drawings.getLayers().some(l=>l.toGeoJSON().geometry.type!=='Point'))legend.push({name:'Drawings / measurements',color:'#006f75',shape:'line'});if(GIS.drawings.getLayers().some(l=>l.toGeoJSON().geometry.type==='Point'))legend.push({name:'Drawn points',color:'#3388ff',shape:'circle'});if(GIS.triangles.getLayers().length)legend.push({name:'Triangulation distances (km)',color:'#8a37b6',shape:'line'});
  if(GIS.selected.size)legend.push({name:'Selected features',color:'#147cff',shape:'circle'});if(GIS.nearest.getLayers().length)legend.push({name:'Nearest points',color:'#a638a0',shape:'circle'});
  let mm=o.page==='A3'?[297,420]:[210,297];if(o.orientation==='landscape')mm.reverse();const W=Math.round(mm[0]/25.4*o.dpi),H=Math.round(mm[1]/25.4*o.dpi),canvas=document.createElement('canvas');canvas.width=W;canvas.height=H;
  const c=canvas.getContext('2d',{willReadFrequently:o.format==='pdf'}),unit=o.dpi/150,m=70*unit;c.fillStyle='#fff';c.fillRect(0,0,W,H);c.fillStyle='#0f3a3f';c.font=`600 ${34*unit}px "Readex Pro"`;const titleLines=wrap(c,o.title||'GNSS CORS Network',W-2*m);titleLines.forEach((line,i)=>c.fillText(line,m,m+i*40*unit));
  const y=m+titleLines.length*40*unit+15*unit,footer=(150+Math.ceil(legend.length/4)*34)*unit,availW=W-2*m,availH=H-y-footer;
  if (availH < 160 * unit) throw new Error('Less space is available than the legend needs. Hide some layers or choose a larger page.');
  const scale=Math.min(availW/snapshot.width,availH/snapshot.height),mw=snapshot.width*scale,mh=snapshot.height*scale,mx=(W-mw)/2;
  c.fillStyle='#edf2f0';c.fillRect(m,y,availW,availH);c.drawImage(snapshot,mx,y+(availH-mh)/2,mw,mh);c.strokeStyle='#b6c6c4';c.lineWidth=unit;c.strokeRect(m,y,availW,availH);
  const bounds = map.getBounds();
  const top = y + (availH - mh) / 2;
  const span = Math.min(bounds.getEast() - bounds.getWest(), bounds.getNorth() - bounds.getSouth());
  const decimals = Math.max(1,Math.min(7,Math.ceil(-Math.log10(span/4)) + 1));
  c.font=`${12*unit}px "Readex Pro"`;c.fillStyle='#44575a';c.strokeStyle='#788d91';
  for(let i=0;i<=4;i++){
    const x=mx+mw*i/4,latlng=map.containerPointToLatLng([map.getSize().x*i/4,0]);
    c.textAlign='center';c.fillText(latlng.lng.toFixed(decimals)+'°',x,top-8*unit);
    c.beginPath();c.moveTo(x,top);c.lineTo(x,top+5*unit);c.stroke();
    const yy=top+mh*i/4,ll=map.containerPointToLatLng([0,map.getSize().y*i/4]);
    c.textAlign='right';c.fillText(ll.lat.toFixed(decimals)+'°',mx-7*unit,yy+4*unit);
  }c.textAlign='left';
  // North-up Leaflet map. Keep the north arrow inside the layout, independent of map labels.
  const nx=W-m-32*unit,ny=y+35*unit;c.fillStyle='#fff';c.fillRect(nx-22*unit,ny-25*unit,44*unit,82*unit);c.fillStyle='#0f3a3f';c.font=`600 ${20*unit}px "Readex Pro"`;c.textAlign='center';c.fillText('N',nx,ny);c.beginPath();c.moveTo(nx,ny+8*unit);c.lineTo(nx-12*unit,ny+42*unit);c.lineTo(nx,ny+33*unit);c.lineTo(nx+12*unit,ny+42*unit);c.closePath();c.fill();c.textAlign='left';
  let ly=y+availH+30*unit;c.font=`${19*unit}px "Readex Pro"`;const cols=4,cw=availW/cols;legend.forEach((l,i)=>{const x=m+(i%cols)*cw,yy=ly+Math.floor(i/cols)*34*unit;c.fillStyle=l.color;c.strokeStyle=l.color;c.lineWidth=3*unit;if(l.shape==='line'){c.beginPath();c.moveTo(x,yy-5*unit);c.lineTo(x+18*unit,yy-5*unit);c.stroke();}else if(l.shape==='square')c.fillRect(x,yy-13*unit,14*unit,14*unit);else{c.beginPath();if(l.shape==='triangle'){c.moveTo(x+8*unit,yy-16*unit);c.lineTo(x+17*unit,yy);c.lineTo(x-unit,yy);}else if(l.shape==='diamond'){c.moveTo(x+8*unit,yy-17*unit);c.lineTo(x+16*unit,yy-7*unit);c.lineTo(x+8*unit,yy+3*unit);c.lineTo(x,yy-7*unit);}else if(l.shape==='star'){for(let j=0;j<10;j++){const a=j*Math.PI/5-Math.PI/2,r=(j%2?4:9)*unit;const xx=x+8*unit+Math.cos(a)*r,yyy=yy-7*unit+Math.sin(a)*r;j?c.lineTo(xx,yyy):c.moveTo(xx,yyy);}}else c.arc(x+8*unit,yy-6*unit,7*unit,0,Math.PI*2);c.closePath();c.fill();}c.fillStyle='#243d40';let text=l.name;while(text.length>1&&c.measureText(text).width>cw-32*unit)text=text.slice(0,-2)+'…';c.fillText(text,x+25*unit,yy);});
  ly+=Math.ceil(legend.length/cols)*34*unit+20*unit;c.font=`${18*unit}px "Readex Pro"`;c.fillStyle='#44575a';const source=(S.table?.partial?'Partial capture · Source: ':'Source: ')+(S.table?.primary?.sourcePage||'Local user layers')+(o.date?' · '+new Date().toISOString().slice(0,10):'');wrap(c,source,availW).forEach(line=>{c.fillText(line,m,ly);ly+=25*unit;});c.fillText('Background: Natural Earth · Public domain',m,ly);ly+=25*unit;c.fillText('GNSS CORS SensorMap Tool Kit',m,ly);
  if(o.format==='preview'){const preview=h('dialog',{class:'dlg map-preview'},h('h2',{class:'dlg-title',text:'Map layout preview'}),h('img',{src:canvas.toDataURL('image/png'),alt:'Export layout preview'}));const close=h('button',{class:'btn',text:'Close preview',onclick:()=>preview.close()});preview.append(close);preview.addEventListener('close',()=>preview.remove());document.body.append(preview);preview.showModal();return canvas;}
  if (o.format === 'pdf') {
    const pdf = await mapPdf(canvas, mm);
    download(pdf, 'GNSS-CORS_map.pdf', 'application/pdf');
  }
  else{const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));if(!blob)throw new Error('PNG encoding failed.');download(new Uint8Array(await blob.arrayBuffer()),'GNSS-CORS_map.png','image/png');}toast('Map exported.');return canvas;
}
