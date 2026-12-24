export function importWorker(){
  const worker=new Worker(new URL('../lib/gis-worker.js',import.meta.url));let next=0;const pending=new Map();
  worker.onmessage=({data:m})=>{const p=pending.get(m.id);if(!p)return;if(m.progress){p.progress?.(m.progress);return;}pending.delete(m.id);m.error?p.reject(new Error(m.error)):p.resolve(m.result);};
  worker.onerror=e=>{pending.forEach(p=>p.reject(new Error(e.message||'Import worker failed.')));pending.clear();};
  return {call(op,args={},progress){return new Promise((resolve,reject)=>{const id=++next;pending.set(id,{resolve,reject,progress});worker.postMessage({id,op,...args},args.bytes instanceof ArrayBuffer?[args.bytes]:[]);});},close(){worker.terminate();pending.forEach(p=>p.reject(new Error('Import cancelled.')));pending.clear();}};
}
