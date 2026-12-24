/* Geographic calculations on the IUGG mean-radius sphere, metres. Not a survey adjustment. */
(function(root,factory){const api=factory();(root.__ksa=root.__ksa||{}).spatial=api;if(typeof module==='object'&&module.exports)module.exports=api;})(typeof self!=='undefined'?self:this,function(){
  'use strict';
  const R=6371008.8, rad=Math.PI/180;
  function distance(a,b){const p=a[1]*rad,q=b[1]*rad,dp=q-p,dl=(b[0]-a[0])*rad;const h=Math.sin(dp/2)**2+Math.cos(p)*Math.cos(q)*Math.sin(dl/2)**2;return 2*R*Math.atan2(Math.sqrt(Math.min(1,h)),Math.sqrt(Math.max(0,1-h)));}
  function destination(p,metres,bearing){const d=metres/R,b=bearing*rad,lat=p[1]*rad,lon=p[0]*rad;const y=Math.asin(Math.sin(lat)*Math.cos(d)+Math.cos(lat)*Math.sin(d)*Math.cos(b));const x=lon+Math.atan2(Math.sin(b)*Math.sin(d)*Math.cos(lat),Math.cos(d)-Math.sin(lat)*Math.sin(y));return [((x/rad+540)%360)-180,y/rad];}
  function unwrap(points){let prev=points[0]?.[0];return points.map(p=>{let x=p[0];while(x-prev>180)x-=360;while(x-prev< -180)x+=360;prev=x;return [x,...p.slice(1)];});}
  function buffer(p,m){if(!Number.isFinite(m)||m<50||m>100000)throw new Error('Buffer distance must be 50–100,000 metres.');const ring=unwrap(Array.from({length:180},(_,i)=>destination(p,m,i*2)));ring.push(ring[0].slice());return {type:'Feature',properties:{kind:'Buffer',radius_m:m,model:'IUGG mean-radius sphere'},geometry:{type:'Polygon',coordinates:[ring]}};}
  function length(coords){let n=0;for(let i=1;i<coords.length;i++)n+=distance(coords[i-1],coords[i]);return n;}
  function ringArea(ring){let a=0;for(let i=0;i<ring.length-1;i++){const p=ring[i],q=ring[i+1];let d=(q[0]-p[0])*rad;d=(d+3*Math.PI)%(2*Math.PI)-Math.PI;a+=d*(2+Math.sin(p[1]*rad)+Math.sin(q[1]*rad));}return Math.abs(a*R*R/2);}
  function area(rings){return Math.max(0,ringArea(rings[0]||[])-rings.slice(1).reduce((s,r)=>s+ringArea(r),0));}
  function nearest(origin,points,n=5){return points.filter(p=>p.key!==origin.key).map(p=>({...p,distance:distance(origin.coordinates,p.coordinates)})).sort((a,b)=>a.distance-b.distance||String(a.key).localeCompare(String(b.key))).slice(0,n);}
  function triangle(points){if(points.length!==3)throw new Error('Select exactly three distinct points.');if(new Set(points.map(p=>p.coordinates.join(','))).size!==3)throw new Error('The selected points include duplicate coordinates.');return points.map((p,i)=>{const q=points[(i+1)%3];return {type:'Feature',properties:{kind:'Triangle',from:p.name,to:q.name,distance_km:distance(p.coordinates,q.coordinates)/1000},geometry:{type:'LineString',coordinates:unwrap([p.coordinates,q.coordinates])}};});}
  function coordinates(g){if(!g)return [];if(g.type==='GeometryCollection')return g.geometries.flatMap(coordinates);const out=[];(function walk(a){if(!Array.isArray(a))return;if(typeof a[0]==='number')out.push(a);else a.forEach(walk);})(g.coordinates);return out;}
  function validate(g){
    if(!g||!['Point','MultiPoint','LineString','MultiLineString','Polygon','MultiPolygon','GeometryCollection'].includes(g.type))throw new Error('Missing or unsupported geometry.');
    const pts=coordinates(g);if(!pts.length||pts.some(p=>p.length<2||!Number.isFinite(p[0])||!Number.isFinite(p[1])||Math.abs(p[0])>180||Math.abs(p[1])>90))throw new Error('Invalid or non-WGS84 coordinates. Select the correct source CRS.');
    const line=a=>{if(a.length<2)throw new Error('A line needs at least two vertices.');};
    const ring=a=>{if(a.length<4||a[0][0]!==a.at(-1)[0]||a[0][1]!==a.at(-1)[1])throw new Error('Polygon rings must be closed with at least four coordinates.');};
    if(g.type==='LineString')line(g.coordinates);if(g.type==='MultiLineString')g.coordinates.forEach(line);
    if(g.type==='Polygon')g.coordinates.forEach(ring);if(g.type==='MultiPolygon')g.coordinates.forEach(p=>p.forEach(ring));if(g.type==='GeometryCollection')g.geometries.forEach(validate);return true;
  }
  return {R,distance,destination,buffer,length,area,nearest,triangle,coordinates,validate,unwrap};
});
