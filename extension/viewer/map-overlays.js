const L=window.L;
// Single canvas per overlay keeps bulk selections and distance labels out of the DOM.
export function canvasOverlay(paint){
  const Overlay=L.Layer.extend({
    onAdd(map){this._map=map;this.canvas=L.DomUtil.create('canvas','gnss-canvas-overlay');this.canvas.style.cssText='position:absolute;pointer-events:none;';map.getPane('overlayPane').append(this.canvas);map.on('moveend zoomend resize',this.redraw,this);this.redraw();},
    onRemove(map){map.off('moveend zoomend resize',this.redraw,this);this.canvas.remove();},
    redraw(){if(!this._map)return;const map=this._map,size=map.getSize(),dpr=devicePixelRatio||1;this.canvas.width=size.x*dpr;this.canvas.height=size.y*dpr;this.canvas.style.width=size.x+'px';this.canvas.style.height=size.y+'px';L.DomUtil.setPosition(this.canvas,map.containerPointToLayerPoint([0,0]));const ctx=this.canvas.getContext('2d');ctx.scale(dpr,dpr);paint(ctx,map,size);}
  });return new Overlay();
}
