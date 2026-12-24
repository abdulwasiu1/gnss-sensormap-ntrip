let library;
export async function createVectorBasemap(){
  library??=import('../lib/maplibre/maplibre-gl.mjs').then(async api=>{
    api.setWorkerUrl(chrome.runtime.getURL('lib/maplibre/maplibre-gl-worker.mjs'));
    window.maplibregl=api;
    await import('../lib/maplibre/leaflet-maplibre-gl.js');
    return window.MaplibreGLLeaflet;
  });
  const api=await library;
  return api.maplibreGL({style:'https://tiles.openfreemap.org/styles/liberty',interactive:false,
    canvasContextAttributes:{preserveDrawingBuffer:true},
    attribution:'<a href="https://openfreemap.org/" target="_blank" rel="noopener">OpenFreeMap</a> © OpenMapTiles · © OpenStreetMap contributors'});
}
