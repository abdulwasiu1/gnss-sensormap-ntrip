import {createVectorBasemap} from './vector-basemap.js';
/* The viewer's map: Leaflet with status-shaped station markers and a canvas layer for user points (CSV / Excel imports). */
import { h, glyphShape, CAT_LABEL, fmtCoord } from './dom.js';

const L = window.L;

export const BASEMAPS = {

  satellite: { label: 'Satellite', url: 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg', attribution: 'Imagery: NASA Blue Marble / GIBS (500 m, overview imagery)', maxZoom: 8 },
  hybrid: { label:'Satellite + labels',url:'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg',attribution:'Imagery: NASA Blue Marble / GIBS (500 m); labels © OpenStreetMap contributors',maxZoom:8},
  vector: {label:'Vector streets · free',vector:true},
  blank: { label: 'Blank', url: null }
};

const Z = { inactive: 300, latency: 200, active: 0, unknown: -100 };

function markerHtml(cat) {
  const shape = glyphShape(cat);
  return '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" focusable="false"><g class="halo">' + shape + '</g><g class="shape">' + shape + '</g></svg>';
}
function stationIcon(cat, selected) {
  return L.divIcon({ className: 'ksa-mk c-' + cat + (selected ? ' sel' : ''), html: markerHtml(cat), iconSize: [26, 26], iconAnchor: [13, 13] });
}

/* ------------------------------------------------------------------ canvas layer for user points */

function worldXY(lon, lat) {
  const s = Math.sin(Math.max(-85.05112878,Math.min(85.05112878,lat)) * Math.PI / 180);
  return [(lon + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
}

const PointsLayer = L.GridLayer.extend({
  initialize(layer, order) {
    L.GridLayer.prototype.initialize.call(this, { tileSize: 256, pane: 'overlayPane', zIndex: 300 + order, updateWhenZooming: false, keepBuffer: 1 });
    this.setData(layer);
  },
  setData(layer) {
    this._l = layer;
    const n = layer.lons.length, xs = new Float64Array(n), ys = new Float64Array(n);
    for (let i = 0; i < n; i++) { const p = worldXY(layer.lons[i], layer.lats[i]); xs[i] = p[0]; ys[i] = p[1]; }
    this._xs = xs; this._ys = ys;
    this._cells=new Map();for(let i=0;i<n;i++){const k=Math.floor(xs[i]*64)+','+Math.floor(ys[i]*64);if(!this._cells.has(k))this._cells.set(k,[]);this._cells.get(k).push(i);}
  },
  candidates(x0,y0,x1,y1){const out=[];for(let x=Math.floor(x0*64);x<=Math.floor(x1*64);x++)for(let y=Math.floor(y0*64);y<=Math.floor(y1*64);y++){const bucket=this._cells.get(x+','+y);if(bucket)for(const i of bucket)out.push(i);}return out;},
  createTile(coords) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2), tile = document.createElement('canvas');
    tile.width = tile.height = 256 * dpr;
    const ctx = tile.getContext('2d');
    ctx.scale(dpr, dpr);
    this._draw(ctx, coords);
    return tile;
  },
  _draw(ctx, c) {
    const l = this._l, xs = this._xs, ys = this._ys, n = xs.length;
    const scale = 256 * Math.pow(2, c.z), ox = c.x * 256, oy = c.y * 256;
    const r = Math.max(2, (l.size || 6) / 2), pad = r + 3, diamond = l.shape === 'diamond';
    const wantLabels = l.labelField >= 0 && l.labels !== false;
    ctx.globalAlpha = l.opacity ?? 0.85;
    const pts = [], lab = [];
    for (const i of this.candidates((ox-150)/scale,(oy-30)/scale,(ox+286)/scale,(oy+286)/scale)) {
      const px = xs[i] * scale - ox, py = ys[i] * scale - oy;
      if (px >= -pad && px <= 256 + pad && py >= -pad && py <= 256 + pad) pts.push(px, py);
      if (wantLabels && px >= -140 && px <= 256 + 4 && py >= -10 && py <= 256 + 16) lab.push(i, px, py);
    }
    const count = pts.length / 2;
    if (!count && !lab.length) return;
    const trace = (rr) => {
      ctx.beginPath();
      for (let k = 0; k < pts.length; k += 2) {
        const px = pts[k], py = pts[k + 1];
        if (diamond) { const d = rr * 1.3; ctx.moveTo(px, py - d); ctx.lineTo(px + d, py); ctx.lineTo(px, py + d); ctx.lineTo(px - d, py); ctx.closePath(); }
        else if(l.shape==='square'){ctx.rect(px-rr,py-rr,rr*2,rr*2);}
        else if(l.shape==='star'){for(let j=0;j<10;j++){const a=-Math.PI/2+j*Math.PI/5,d=j%2?rr*0.5:rr*1.4;const x=px+Math.cos(a)*d,y=py+Math.sin(a)*d;j?ctx.lineTo(x,y):ctx.moveTo(x,y);}ctx.closePath();}
        else { ctx.moveTo(px + rr, py); ctx.arc(px, py, rr, 0, 6.2832); }
      }
    };
    if (count) {
      if (count <= 40000) { ctx.fillStyle = '#ffffff'; trace(r + 1.5); ctx.fill(); }
      ctx.fillStyle = l.color; trace(r); ctx.fill();
    }
    if (lab.length) {
      ctx.font = '600 '+(l.labelFontSize || 12)+'px "Readex Pro", "Segoe UI", sans-serif';
      ctx.textBaseline = 'middle'; ctx.lineJoin = 'round'; ctx.lineWidth = 3.5; ctx.strokeStyle = 'rgba(255,255,255,0.95)'; ctx.fillStyle = '#102A31';
      for (let k = 0; k < lab.length; k += 3) {
        const v = l.rows[lab[k]] ? l.rows[lab[k]][l.labelField] : '';
        if (v === '' || v == null) continue;
        const text = String(v).slice(0, 28);
        ctx.strokeText(text, lab[k + 1] + r + 4, lab[k + 2]);
        ctx.fillText(text, lab[k + 1] + r + 4, lab[k + 2]);
      }
    }
  },
  /** Index of the point nearest to latlng, within maxPx screen pixels at the given zoom; -1 if none. */
  nearest(latlng, zoom, maxPx) {
    const w = worldXY(latlng.lng, latlng.lat), scale = 256 * Math.pow(2, zoom), xs = this._xs, ys = this._ys;
    let best = -1, bd = maxPx * maxPx;
    for (const i of this.candidates(w[0]-maxPx/scale,w[1]-maxPx/scale,w[0]+maxPx/scale,w[1]+maxPx/scale)) {
      const dx = (xs[i] - w[0]) * scale;
      if (dx > maxPx || dx < -maxPx) continue;
      const dy = (ys[i] - w[1]) * scale, d = dx * dx + dy * dy;
      if (d <= bd) { bd = d; best = i; }
    }
    return best;
  }
});

function styledPoint(layer,ll){
  const size=Math.max(3,layer.size||6),color=/^#[0-9a-f]{6}$/i.test(layer.color)?layer.color:'#147cff';
  const paths={circle:'<circle cx="12" cy="12" r="8"/>',square:'<rect x="4" y="4" width="16" height="16"/>',diamond:'<path d="M12 1 23 12 12 23 1 12z"/>',star:'<path d="M12 1 15 8 23 9 17 15 19 23 12 19 5 23 7 15 1 9 9 8z"/>'};
  return L.marker(ll,{opacity:layer.opacity??0.8,icon:L.divIcon({className:'imported-symbol',html:'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="'+color+'" stroke="white" stroke-width="1.5">'+(paths[layer.shape]||paths.circle)+'</svg>',iconSize:[size+5,size+5],iconAnchor:[(size+5)/2,(size+5)/2]})});
}

/* ------------------------------------------------------------------ map */

export function createMap(el, cb) {
  const map = L.map(el, { zoomControl: false, attributionControl: false, zoomSnap: 0.5, minZoom: 2, maxZoom: 19, worldCopyJump: false, preferCanvas: true }).setView([15, 0], 2);
  map.on('contextmenu', (event) => {
    const lat = event.latlng.lat;
    const lon = ((event.latlng.lng + 540) % 360) - 180;
    const button = document.createElement('button');
    button.className = 'btn';
    button.textContent = 'Use as NTRIP test position';
    button.onclick = async () => {
      const key = 'gga-' + crypto.randomUUID();
      await chrome.storage.session.set({[key]: {lat,lon}});
      await chrome.tabs.create({url:chrome.runtime.getURL('ntrip/index.html#'+key)});
      map.closePopup();
    };
    L.popup().setLatLng(event.latlng).setContent(button).openOn(map);
  });
  L.control.scale({position:'bottomleft',imperial:false}).addTo(map);
  L.control.zoom({ position: 'bottomright' }).addTo(map);
  L.control.attribution({ position: 'bottomleft', prefix: false }).addTo(map);

  const readout = h('div', { class: 'map-readout', 'aria-hidden': 'true' }, '');
  el.appendChild(readout);
  map.on('mousemove', (e) => { readout.textContent = fmtCoord(e.latlng.lat, 5) + ', ' + fmtCoord(((e.latlng.lng + 540) % 360) - 180, 5); });
  map.on('mouseout', () => { readout.textContent = ''; });

  const zoomClass = () => el.classList.toggle('zoom-low', map.getZoom() < 8);
  map.on('zoomend', zoomClass); zoomClass();
  new ResizeObserver(() => map.invalidateSize({ animate: false })).observe(el);

  /* basemap */
  let base = null, baseId = null, reference=null,vectorMap=null,baseRequest=0,vectorLoading=false;
  const tileWarning=h('div',{class:'tile-warning',hidden:true,role:'status'});el.append(tileWarning);
  function setBasemap(id, customUrl) {
    const def = id === 'custom' && customUrl ? { url: customUrl, attribution: 'Custom tiles', maxZoom: 19 } : (BASEMAPS[id] || BASEMAPS.blank);
    const request=++baseRequest;vectorMap=null;vectorLoading=false;
    if (base) { map.removeLayer(base); base = null; }
    if(reference){map.removeLayer(reference);reference=null;}
    baseId = BASEMAPS[id] ? id : 'blank';
    tileWarning.hidden=true;
    el.classList.toggle('base-blank', !def.url&&!def.vector);
    el.classList.toggle('base-dark', id === 'satellite');
    if(def.vector){
      vectorLoading=true;let failed=false;
      createVectorBasemap().then(layer=>{
        if(request!==baseRequest)return;
        base=layer;layer.addTo(map);vectorMap=layer.getMaplibreMap();
        vectorMap.on('error',()=>{if(request!==baseRequest)return;failed=true;tileWarning.hidden=false;tileWarning.textContent='Vector background could not load. Choose Satellite or Blank.';});
        vectorMap.on('idle',()=>{if(request!==baseRequest)return;vectorLoading=false;if(!failed)tileWarning.hidden=true;});
      }).catch(e=>{if(request!==baseRequest)return;vectorLoading=false;tileWarning.hidden=false;tileWarning.textContent='Vector background unavailable: '+e.message;});
    }
    if (def.url) {
      base = L.tileLayer(def.url, { attribution: def.attribution, subdomains: def.subdomains || 'abc', maxZoom: 19, maxNativeZoom: def.maxZoom || 19, crossOrigin: 'anonymous', detectRetina: false, updateWhenIdle:true, keepBuffer:1 });
      let failures=0;
      const thisBase=base;
      base.on('tileerror',()=>{if(base!==thisBase)return;failures++;tileWarning.hidden=false;tileWarning.textContent='Background tiles unavailable. Choose another background or Blank before export.';});
      base.on('load',()=>{if(base===thisBase&&!failures&&!reference?._gnssFailed)tileWarning.hidden=true;});
      base.addTo(map); base.bringToBack();
      if(id==='hybrid'){reference=L.tileLayer('https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/Reference_Labels/default/GoogleMapsCompatible_Level9/{z}/{y}/{x}.png',{maxZoom:19,maxNativeZoom:9,crossOrigin:'anonymous',pane:'tilePane',zIndex:2});const thisReference=reference;reference.on('tileerror',()=>{if(reference!==thisReference)return;reference._gnssFailed=true;tileWarning.hidden=false;tileWarning.textContent='Satellite labels failed to load. Switch to Satellite or Blank before export.';});reference.addTo(map);}
    }
  }

  /* stations */
  const group = L.layerGroup().addTo(map);
  const markers = new Map();

  function bindName(rec, name, labels) {
    rec.m.unbindTooltip();
    rec.m.bindTooltip(h('span',{text:name}), { permanent: labels, direction: labels ? 'right' : 'top', offset: labels ? [11, 0] : [0, -11], className: 'ksa-tip' + (labels ? ' ksa-label' : ''), opacity: 1 });
    rec.labels = labels; rec.name = name;
  }

  /** list: stations to show ([{key,name,cat,row}]), opts: {selectedKey, labels} */
  function setStations(list, opts) {
    const selectedKey = opts.selectedKey, labels = !!opts.labels;
    const want = new Map();
    list.forEach((s) => { if (s.row.hasCoords) want.set(s.key, s); });
    markers.forEach((rec, key) => { if (!want.has(key)) { group.removeLayer(rec.m); markers.delete(key); } });
    want.forEach((s, key) => {
      const sel = key === selectedKey;
      let rec = markers.get(key);
      if (!rec) {
        const m = L.marker([s.row.lat, s.row.lon], { icon: stationIcon(s.cat, sel), keyboard: false, zIndexOffset: Z[s.cat] + (sel ? 1000 : 0) });
        m.on('click', () => {if(map._gnssDrawing)return;cb.onSelect(key, { fromMap: true });});
        m.bindPopup(() => cb.popupFor(key), { className: 'ksa-popup', offset: [0, -4], maxWidth: 340, minWidth: 220 });
        m.on('add', () => { const e = m.getElement(); if (e) { e.setAttribute('role', 'img'); e.setAttribute('aria-label', s.name + ', ' + CAT_LABEL[s.cat]); } });
        rec = { m, cat: s.cat, sel, labels: null, name: null };
        markers.set(key, rec); group.addLayer(m);
      } else {
        if (rec.cat !== s.cat || rec.sel !== sel) {
          rec.m.setIcon(stationIcon(s.cat, sel));
          rec.m.setZIndexOffset(Z[s.cat] + (sel ? 1000 : 0));
          const e = rec.m.getElement(); if (e) e.setAttribute('aria-label', s.name + ', ' + CAT_LABEL[s.cat]);
          rec.cat = s.cat; rec.sel = sel;
        }
        const ll = rec.m.getLatLng();
        if (ll.lat !== s.row.lat || ll.lng !== s.row.lon) rec.m.setLatLng([s.row.lat, s.row.lon]);
      }
      if (rec.labels !== labels || rec.name !== s.name) bindName(rec, s.name, labels);
    });
  }

  function focusStation(key, o) {
    const rec = markers.get(key);
    if (!rec) return false;
    o = o || {};
    if (o.pan !== false) map.setView(rec.m.getLatLng(), Math.max(map.getZoom(), 9), { animate: true, duration: 0.5 });
    if (o.popup !== false) rec.m.openPopup();
    return true;
  }

  function fitPoints(points, maxZoom) {
    if (!points.length) return;
    if (points.length === 1) { map.setView(points[0], Math.min(maxZoom || 10, 10)); return; }
    map.fitBounds(L.latLngBounds(points), { padding: [48, 48], maxZoom: maxZoom || 12, animate: false });
  }
  function fitStations(list) { fitPoints(list.filter((s) => s.row.hasCoords).map((s) => [s.row.lat, s.row.lon]), 12); }

  /* user layers */
  const pointLayers = new Map(), vectorLayers = new Map();

  function popupForPoint(layer, i) {
    const row = layer.rows[i] || [];
    const li = layer.labelField >= 0 ? row[layer.labelField] : '';
    const rows = [];
    for (let c = 0; c < layer.headers.length && c < 30; c++) {
      const v = row[c];
      if (v === '' || v == null) continue;
      rows.push(h('tr', null, h('th', { text: String(layer.headers[c]) }), h('td', { text: String(v).length > 160 ? String(v).slice(0, 160) + '…' : String(v) })));
    }
    rows.push(h('tr', { class: 'coords' }, h('th', { text: 'Longitude, latitude' }), h('td', { text: fmtCoord(layer.lons[i], 6) + ', ' + fmtCoord(layer.lats[i], 6) })));
    return h('div', { class: 'pop' },
      h('div', { class: 'pop-title' }, h('span', { class: 'swatch', style: { background: layer.color } }), h('strong', { text: li !== '' && li != null ? String(li) : layer.name })),
      li !== '' && li != null ? h('div', { class: 'pop-sub', text: layer.name }) : null,
      h('table', { class: 'kv' }, h('tbody', null, rows)));
  }

  function setLayers(layers) {
    const ids = new Set(layers.map((l) => l.id));
    vectorLayers.forEach((rec,id)=>{if(!layers.some(l=>l.id===id&&l.visible)){map.removeLayer(rec.group);vectorLayers.delete(id);}});
    pointLayers.forEach((rec, id) => { if (!ids.has(id)) { map.removeLayer(rec.pl); pointLayers.delete(id); } });
    layers.forEach((layer, order) => {
      let rec = pointLayers.get(layer.id);
      const sig = [layer.color, layer.size, layer.shape, layer.labelField, layer.count,layer.opacity,layer.fillOpacity,layer.lineWidth,layer.labels,layer.labelFontSize].join('|');
      if(layer.features){
        if(!layer.visible)return;
        const old=vectorLayers.get(layer.id);if(old?.sig===sig)return;if(old)map.removeLayer(old.group);
        const group=L.geoJSON(null,{style:{color:layer.color,weight:layer.lineWidth||2,opacity:layer.opacity??0.8,fillOpacity:layer.fillOpacity??0.2},pointToLayer:(f,ll)=>styledPoint(layer,ll)}).addTo(map);
        const rec={group,sig};vectorLayers.set(layer.id,rec);let index=0;
        function chunk(){if(vectorLayers.get(layer.id)!==rec)return;const stop=Math.min(index+300,layer.count);for(;index<stop;index++){const i=index;const g=L.geoJSON(layer.features[i],{style:{color:layer.color,weight:layer.lineWidth||2,opacity:layer.opacity??0.8,fillOpacity:layer.fillOpacity??0.2},pointToLayer:(f,ll)=>styledPoint(layer,ll)});g.eachLayer(feature=>{feature.on('click',e=>{if(map._gnssDrawing)return;L.DomEvent.stopPropagation(e);cb.onLayerPoint?.(layer,i);});if(layer.labelField>=0&&layer.labels!==false){const label=h('span',{text:String(layer.rows[i][layer.labelField]??''),style:{fontSize:(layer.labelFontSize||12)+'px'}});feature.bindTooltip(label,{permanent:true,direction:'center',className:'ksa-label'});}group.addLayer(feature);});}if(index<layer.count)setTimeout(chunk,0);}chunk();return;
      }
      if (!layer.visible) { if (rec) { map.removeLayer(rec.pl); pointLayers.delete(layer.id); } return; }
      if (!rec) {
        const pl = new PointsLayer(layer, order);
        pl.addTo(map);
        rec = { pl, sig, layer };
        pointLayers.set(layer.id, rec);
      } else if (rec.sig !== sig || rec.layer !== layer) {
        const dataChanged = rec.layer.lons !== layer.lons || rec.layer.lats !== layer.lats;
        rec.layer = layer;
        if (dataChanged) rec.pl.setData(layer); else rec.pl._l = layer;   // same points: only the style changed
        rec.sig = sig; rec.pl.redraw();
      }
    });
  }

  map.on('click', (e) => {
    if(map._gnssDrawing||map._gnssEditing)return;
    const zoom = map.getZoom();
    const recs = Array.from(pointLayers.values()).reverse();
    for (const rec of recs) {
      const i = rec.pl.nearest(e.latlng, zoom, Math.max(8, (rec.layer.size || 6) / 2 + 4));
      if (i >= 0) {
        L.popup({ className: 'ksa-popup', maxWidth: 340, minWidth: 200, offset: [0, -2] }).setLatLng([rec.layer.lats[i], rec.layer.lons[i]]).setContent(popupForPoint(rec.layer, i)).openOn(map);
        cb.onLayerPoint && cb.onLayerPoint(rec.layer, i);
        return;
      }
    }
  });

  function fitLayer(layer) {
    const b = layer.bounds;
    if (!b) return;
    if (b.minLon === b.maxLon && b.minLat === b.maxLat) map.setView([b.minLat, b.minLon], 13);
    else map.fitBounds([[b.minLat, b.minLon], [b.maxLat, b.maxLon]], { padding: [48, 48], maxZoom: 16, animate: false });
  }

  setBasemap('satellite');
  return { map, get vectorMap(){return vectorMap;},get backgroundLoading(){return vectorLoading||(baseId==='vector'&&(!vectorMap||!vectorMap.loaded()));}, setStationsVisible(visible){visible?group.addTo(map):map.removeLayer(group);}, tileWarning, get tileLayer(){return base;}, setBasemap, setStations, focusStation, fitStations, fitLayer, setLayers, invalidate: () => map.invalidateSize({ animate: false }), closePopups: () => map.closePopup(), get basemap() { return baseId; } };
}
