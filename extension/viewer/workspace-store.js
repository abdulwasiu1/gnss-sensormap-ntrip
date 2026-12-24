// One writer across all viewer tabs; reset epochs invalidate work started before Clear.
export const RESET_KEY='gnss.workspace.reset';
let epoch=0;
export const workspaceEpoch=()=>epoch;
export async function initWorkspaceStore(){
  epoch=(await chrome.storage.local.get(RESET_KEY))[RESET_KEY]||0;
  chrome.storage.onChanged.addListener((changes,area)=>{
    if(area==='local'&&changes[RESET_KEY])epoch=changes[RESET_KEY].newValue||0;
  });
}
export async function writeWorkspace(fn,expected=epoch){
  return navigator.locks.request('gnss-workspace-write',async()=>{
    const current=(await chrome.storage.local.get(RESET_KEY))[RESET_KEY]||0;
    if(current!==expected)throw new Error('Added data was cleared in another operation. Start this operation again.');
    return fn();
  });
}
export async function resetWorkspace(){
  return navigator.locks.request('gnss-workspace-write',async()=>{
    await window.__ksa.layerdb.clear();
    await chrome.storage.local.remove('gnss.geometry');
    epoch=crypto.randomUUID();
    await chrome.storage.local.set({[RESET_KEY]:epoch});
  });
}
