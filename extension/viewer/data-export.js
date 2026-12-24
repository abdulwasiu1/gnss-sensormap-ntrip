import {GIS,layerFeature} from './workspace.js';
import {S,visibleStations} from './state.js';
const K=window.__ksa,xml=K.util.escapeXml;
export function exportFeatures(scope){
  let features=[];
  if(scope.startsWith('cors')){
    const selected=new Set(Array.from(GIS.selected.values()).filter(p=>p.stationKey).map(p=>p.stationKey));
    const stations=scope==='cors-filtered'?visibleStations():S.stations.filter(s=>scope!=='cors-selected'||selected.has(s.key));
    features=stations.filter(s=>s.row.hasCoords).map(s=>({type:'Feature',geometry:{type:'Point',coordinates:[s.row.lon,s.row.lat]},properties:{...s.row.rec,STATION:s.name,HEALTH:K.health.LABEL[s.cat],REASON:s.res.reasons.join('; '),SOURCE:S.table.primary.sourcePage||S.table.primary.url,CAPTURED:new Date(S.table.capturedAt).toISOString()}}));
  }else if(scope==='drawings'||scope==='buffers'||scope==='triangles')features=GIS[scope]?.toGeoJSON(12).features||[];
  else if(scope==='selected')features=Array.from(GIS.selected.values()).map(p=>p.feature||{type:'Feature',geometry:{type:'Point',coordinates:p.coordinates},properties:{name:p.name,source:p.source}}).filter(f=>f.geometry);
  else{const l=S.layers.find(l=>l.id===scope);if(l)features=Array.from({length:l.count},(_,i)=>layerFeature(l,i));}
  return {type:'FeatureCollection',features};
}
function geomKml(g){
  const coords=a=>a.map(p=>p.join(',')).join(' ');
  if(g.type==='Point')return '<Point><coordinates>'+coords([g.coordinates])+'</coordinates></Point>';
  if(g.type==='LineString')return '<LineString><tessellate>1</tessellate><coordinates>'+coords(g.coordinates)+'</coordinates></LineString>';
  if(g.type==='Polygon')return '<Polygon>'+g.coordinates.map((r,i)=>`<${i?'inner':'outer'}BoundaryIs><LinearRing><coordinates>${coords(r)}</coordinates></LinearRing></${i?'inner':'outer'}BoundaryIs>`).join('')+'</Polygon>';
  const children=g.type==='GeometryCollection'?g.geometries:g.coordinates.map(c=>({type:g.type.replace('Multi',''),coordinates:c}));return '<MultiGeometry>'+children.map(geomKml).join('')+'</MultiGeometry>';
}
export function kmlText(fc){return '<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>'+fc.features.map((f,i)=>'<Placemark><name>'+xml(String(f.properties?.STATION??f.properties?.name??f.id??i+1))+'</name><ExtendedData>'+Object.entries(f.properties||{}).map(([k,v])=>'<Data name="'+xml(k)+'"><value>'+xml(typeof v==='object'?JSON.stringify(v):String(v??''))+'</value></Data>').join('')+'</ExtendedData>'+geomKml(f.geometry)+'</Placemark>').join('')+'</Document></kml>';}
function partsFor(g,type){if(type===1)return [g.coordinates];if(type===3)return g.type==='LineString'?[g.coordinates]:g.coordinates;
  const polys=g.type==='Polygon'?[g.coordinates]:g.coordinates;
  return polys.flatMap(poly=>poly.map((r,i)=>{let area=0;for(let j=0;j<r.length-1;j++)area+=r[j][0]*r[j+1][1]-r[j+1][0]*r[j][1];return (i===0?area>0:area<0)?r.slice().reverse():r;}));
}
function geometryFiles(features,type){
  const parts=features.map(f=>partsFor(f.geometry,type));const coords=parts.flat(2); // Points are handled by the original writer.
  const lengths=parts.map(p=>44+p.length*4+p.reduce((n,r)=>n+r.length,0)*16);
  const total=100+lengths.reduce((n,l)=>n+l+8,0),shp=new Uint8Array(total),shx=new Uint8Array(100+features.length*8),a=new DataView(shp.buffer),b=new DataView(shx.buffer);
  const bounds=pp=>{let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;for(const [x,y]of pp){x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y);}return[x0,y0,x1,y1];};
  const all=parts.flatMap(p=>p.flat()),bb=bounds(all);
  for(const [v,len]of [[a,shp.length],[b,shx.length]]){v.setInt32(0,9994);v.setInt32(24,len/2);v.setInt32(28,1000,true);v.setInt32(32,type,true);bb.forEach((n,i)=>v.setFloat64(36+i*8,n,true));}
  let off=100;
  parts.forEach((rings,i)=>{const points=rings.flat(),len=lengths[i];a.setInt32(off,i+1);a.setInt32(off+4,len/2);b.setInt32(100+i*8,off/2);b.setInt32(104+i*8,len/2);let p=off+8;a.setInt32(p,type,true);bounds(points).forEach((n,j)=>a.setFloat64(p+4+j*8,n,true));a.setInt32(p+36,rings.length,true);a.setInt32(p+40,points.length,true);let offset=0;rings.forEach((r,j)=>{a.setInt32(p+44+j*4,offset,true);offset+=r.length;});p+=44+rings.length*4;points.forEach(c=>{a.setFloat64(p,c[0],true);a.setFloat64(p+8,c[1],true);p+=16;});off+=len+8;});return {shp,shx};
}
export async function shapeZip(fc){
  const groups={Point:[],Line:[],Polygon:[]},entries=[],mapping=[];
  const add=(g,props)=>{if(g.type==='GeometryCollection'){g.geometries.forEach((x,i)=>add(x,{...props,PART:i+1}));return;}if(g.type==='MultiPoint'){g.coordinates.forEach((c,i)=>add({type:'Point',coordinates:c},{...props,PART:i+1}));return;}const key=g.type.includes('Polygon')?'Polygon':g.type.includes('Line')?'Line':g.type==='Point'?'Point':null;if(!key)throw new Error('Unsupported shapefile geometry: '+g.type);groups[key].push({geometry:g,properties:props});};
  fc.features.forEach((f,i)=>add(f.geometry,{...f.properties,SOURCE_ROW:i+1}));
  for(const [name,features]of Object.entries(groups)){
    if(!features.length)continue;
    // Reuse the original UTF-8 DBF encoder and its unique field-name mapping.
    const original=K.shapefile.buildShapefile(features.map(f=>{const p=K.spatial.coordinates(f.geometry)[0];return {lon:((p[0]+540)%360)-180,lat:p[1],props:f.properties};}),{name});
    const geometry=name==='Point'?null:geometryFiles(features,name==='Line'?3:5);
    original.files.forEach(f=>entries.push({name:f.name,data:geometry&&f.name.endsWith('.shp')?geometry.shp:geometry&&f.name.endsWith('.shx')?geometry.shx:f.data}));mapping.push(...original.fields.map(f=>[name,f.dbf,f.source,f.width]));
  }
  entries.push({name:'field_names.csv',data:K.csv.toCSV(['file','dbf_field','original_field','width'],mapping)});
  entries.push({name:'README.txt',data:'WGS84 EPSG:4326; UTF-8 DBF. Geometry types are separate files. MultiPoints / GeometryCollections are split with SOURCE_ROW and PART. DBF names are limited to 10 characters, text to 254 UTF-8 bytes and fields to 255. Z/M ordinates are not in this 2D shapefile. The accompanying original.geojson preserves the complete geometry and attributes, including nested values.'});
  entries.push({name:'original.geojson',data:JSON.stringify(fc)});
  return K.zip.makeZip(entries,{compress:true});
}
export async function encodeData(fc,format){
  if(!fc.features.length)throw new Error('There are no features in this export selection.');
  if(format==='geojson')return new TextEncoder().encode(JSON.stringify(fc,null,2));
  if(format==='kml')return new TextEncoder().encode(kmlText(fc));
  if(format==='kmz')return K.zip.makeZip([{name:'doc.kml',data:kmlText(fc)}],{compress:true});
  if(format==='shp')return shapeZip(fc);
  const fields=Array.from(new Set(fc.features.flatMap(f=>Object.keys(f.properties||{}))));
  const extra=['LONGITUDE','LATITUDE','GEOMETRY_GEOJSON'].map(k=>{while(fields.includes(k))k+='_' ;return k;});
  const headers=[...fields,...extra];const rows=fc.features.map(f=>[...fields.map(k=>{const v=f.properties?.[k];return typeof v==='object'?JSON.stringify(v):v??'';}),f.geometry.type==='Point'?f.geometry.coordinates[0]:'',f.geometry.type==='Point'?f.geometry.coordinates[1]:'',JSON.stringify(f.geometry)]);
  if(format==='csv')return new TextEncoder().encode(K.csv.toCSV(headers,rows));
  if(format==='xlsx')return K.xlsx.writeXlsx({creator:'Abdulwasiu Salawu',sheets:[{name:'Features',columns:headers.map(header=>({header})),rows}]});
  throw new Error('Unsupported output format.');
}
