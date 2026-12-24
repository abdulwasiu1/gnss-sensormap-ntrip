import {workspaceEpoch} from './workspace-store.js';
import {h,toast} from './dom.js';
import {S,actions,layersLib} from './state.js';
import {importWorker} from './worker-client.js';
export async function importVectors(file){
  const importEpoch=workspaceEpoch();
  const worker=importWorker(), status=h('p',{role:'status',text:'Reading locally…'});
  const crs=h('input',{class:'input',placeholder:'EPSG:4326, EPSG:32638, or a PROJ/WKT definition','aria-label':'Source CRS'});
  const retry=h('button',{class:'btn',text:'Import with this CRS'});
  const close=h('button',{class:'btn',text:'Cancel'});
  const body=h('div',{class:'dlg-body'},h('p',{text:file.name}),status,h('label',{class:'field'},'Source CRS override (leave blank to use file metadata)',crs),h('p',{class:'help',text:'GeoJSON without a CRS and KML use WGS84. Shapefile ZIPs should include .shp, .shx, .dbf and .prj. Invalid geometries are reported without silently dropping records.'}),h('div',{class:'btnrow'},retry,close));
  const dlg=h('dialog',{class:'dlg'},h('h2',{class:'dlg-title',text:'Import GIS layer'}),body);document.body.append(dlg);dlg.showModal();
  close.onclick=()=>dlg.close('stop');
  let busy=false;
  async function run(){
    if(busy)return;busy=true;retry.disabled=true;
    try{
      if(file.size>512*1024*1024)throw new Error('Maximum input size is 512 MB. Split larger files.');
      if(/\.shp$/i.test(file.name))throw new Error('ZIP the shapefile together with its .dbf, .shx and .prj files.');
      status.textContent='Reading file…';const bytes=await file.arrayBuffer();
      const layers=await worker.call('vectors',{name:file.name,bytes,crs:crs.value.trim()||null},t=>status.textContent=t);
      if(S.layers.length+layers.length>10)throw new Error('This import would exceed the limit of 10 layers.');
      if(!dlg.open)return;
      for(const l of layers){Object.assign(l,layersLib.nextStyle(S.layers),{labelField:-1});await actions.addLayer(l,importEpoch);}
      dlg.close('added');
    }catch(e){if(dlg.open){status.textContent=e.message;status.className='error';}}
    finally{busy=false;retry.disabled=false;}
  }
  retry.onclick=run;run();
  return new Promise(resolve=>dlg.addEventListener('close',()=>{worker.close();dlg.remove();resolve(dlg.returnValue||'stop');},{once:true}));
}
