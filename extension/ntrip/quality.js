'use strict';
const $=id=>document.getElementById(id);
function node(tag,text,cls='') {
  const n=document.createElement(tag);
  n.textContent=text;
  n.className=cls;
  return n;
}
function metric(title,value,caption) {
  const n=node('div','');
  n.append(node('small',title),node('strong',value,'value'),node('small',caption));
  return n;
}
const stamp=t=>t?new Date(t*1000).toISOString().slice(0,19).replace('T',' '):'—';
const time=t=>t?stamp(t).slice(11):'—';
const size=b=>b>=1e6?(b/1e6).toFixed(2)+' MB':b>=1000?(b/1000).toFixed(1)+' kB':b+' B';
const pct=(n,d)=>d?(100*n/d).toFixed(2)+'%':'—';
const duration=n=>[Math.floor(n/3600),Math.floor(n%3600/60),n%60].map(x=>String(x).padStart(2,'0')).join(':');
const historyRows=new Map();
let info,view,span=300,zoom=null,freezeAt=null,simulation=false,port,position;
let current=0,fetching=false,queue=[],refreshAt=0,firstLoad=true;
function status(text,kind='') {
  $('status').dataset.kind=kind;
  $('status').textContent=text;
}
function setup(message) {
  $('welcome').hidden=false;
  $('dashboard').hidden=true;
  $('settings').hidden=$('toggle').hidden=true;
  $('connect').hidden=false;
  $('source').textContent='NTRIP 2 · Plain TCP · First GGA after acceptance';
  status(message,'error');
}
function disconnect() {
  current++;
  if(port)port.disconnect();
  port=null;
  for(const q of queue)q.reject(new Error('Connection closed'));
  queue=[];
  fetching=false;
}
function send(action,params={}) {
  return new Promise((resolve,reject)=>{
    if(!port)return reject(new Error('Connect the companion first.'));
    const pending={resolve,reject};
    queue.push(pending);
    port.postMessage({action,...params});
    setTimeout(()=>{
      if(queue.includes(pending)){
        disconnect();
        setup('No response. Check whether GNSS NTRIP Companion is running.');
      }
    },15000);
  });
}
function reset() {
  historyRows.clear();info=null;
  freezeAt=zoom=null;
  firstLoad=true; refreshAt=0;view=null;
}
async function connect() {
  const permissions=window.chrome?.permissions;
  if(!permissions) return setup('Open this page from your installed Chrome extension.');
  try {
    if(!await permissions.request({permissions:['nativeMessaging']}))return setup('Permission declined. The station map remains available.');
    disconnect(); reset();simulation=false;
    const link=chrome.runtime.connectNative('com.gnss.sensormap.ntrip');
    port=link;
    link.onMessage.addListener(reply=>{
      if(port!==link)return;
      const next=queue.shift();
      if(!next)return;
      if(reply.error||reply.offline)next.reject(new Error(reply.error||'Installed. Open GNSS NTRIP Companion from the Windows Start menu, then reconnect.'));
      else next.resolve(reply);
    });
    link.onDisconnect.addListener(()=>{
      const cause=chrome.runtime.lastError?.message;
      if(port!==link)return;
      disconnect();
      setup('Could not reach the registered Windows companion. '+(cause||'Run the installer and reconnect.'));
    });
    status('Reading monitoring history…');
    await poll();
  } catch(e) {setup(e.message);}
}
async function poll() {
  if(fetching||!port||simulation)return;
  const ticket=current;
  fetching=true;
  try {
    let latest=await send('read',{from:info?info.at-3:0});
    if(ticket!==current)return;
    if(info && (info.instance!==latest.instance||latest.at<info.at))reset();
    // Read in two-hour blocks to stay below Chrome’s native message size limit.
    let base=latest.begin;
    if(firstLoad||!info||base>info.at) {
      const floor=firstLoad||!info?latest.at-86400:info.at;
      while(base>floor) {
        const older=await send('read',{from:Math.max(floor,base-7200),until:base});
        if(ticket!==current)return;
        if(older.instance!==latest.instance || older.begin>=base){reset();return;}
        for(const row of older.rows)historyRows.set(row[0],row);
        base=older.begin;
      }
      firstLoad=false;
    }
    for(const row of latest.rows)historyRows.set(row[0],row);
    for(const t of historyRows.keys())if(t<latest.at-86400 && (!freezeAt||t<freezeAt-span||t>=freezeAt))historyRows.delete(t);
    info=latest;
    render();
  } catch(e) {
    if(ticket===current){disconnect();setup(e.message);}
  } finally {if(ticket===current)fetching=false;}
}
async function action(key,params) {
  try {
    const result=await send(key,params);
    if(result.message){alert(result.message);return;}
    await poll();
  } catch(e){status(e.message,'error');}
}
$('connect').onclick=connect;
$('settings').onclick=()=>action('settings');
$('toggle').onclick=()=>action(info.running?'stop':'start');
$('folder').onclick=()=>action('files');
$('save').onclick=()=>action('sample');
$('demo').onclick=()=>{
  disconnect();reset();
  if(simulation) {
    simulation=false;$('demo').textContent='Explore sample data';
    setup('Sample closed. Connect the companion for live readings.');
    status('Sample closed. Connect the companion for live readings.');
    return;
  }
  simulation=true;
  info=Quality.demo(Math.floor(Date.now()/1000));
  for(const row of info.rows)historyRows.set(row[0],row);
  span=21600;render();
};
async function readPosition() {
  const key=location.hash.slice(1);
  if(!/^gga-[a-f0-9-]{36}$/.test(key))return;
  position=(await chrome.storage.session.get(key))[key];
  await chrome.storage.session.remove(key);
  history.replaceState(null,'',location.pathname);
  if(!position)return;
  $('position').hidden=false;
  $('picked').textContent='Selected test position · '+position.lat.toFixed(6)+', '+position.lon.toFixed(6)+' · Review and save in Windows before use.';
  $('apply').onclick=()=>action('position',position);
}
readPosition();
function describe(id) {
  const system=['GPS','GLONASS','Galileo','SBAS','QZSS','BeiDou','NavIC'][Math.floor(id/10)-107];
  if(system&&id%10>=1&&id%10<=7)return system+' MSM'+id%10;
  if(id>=1001&&id<=1004)return 'GPS observations';
  if(id>=1009&&id<=1012)return 'GLONASS observations';
  return ({1005:'Reference coordinates',1006:'Reference & height',1033:'Receiver & antenna',1230:'GLONASS biases'})[id]||'RTCM 3';
}
function pairs(el,rows) {
  $(el).replaceChildren(...rows.flatMap(([name,value])=>[node('dt',name),node('dd',value??'—')]));
}
function render() {
  const d=info;
  $('welcome').hidden=true;
  $('settings').hidden=$('toggle').hidden=$('folder').hidden=$('save').hidden=simulation;
  $('connect').hidden=!simulation;
  $('demo').textContent=simulation?'Close sample':'Explore sample data';
  $('apply').disabled=simulation;
  $('toggle').textContent=d.running?'Stop monitoring':'Start monitoring';
  $('toggle').disabled=!d.configured;
  $('source').textContent=d.mount+' · '+d.host+' · NTRIP 2 · Plain TCP · GGA after acceptance';
  $('clock').textContent=time(d.at)+' UTC';
  if(simulation)status('SIMULATION  /  Generated data for exploring the charts. No connection to a caster.','demo');
  else status((d.configured?Quality.states[d.state]+' · '+d.note:'Open Connection settings, review the profile and save it in Windows.')+
    (d.warning?' · '+d.warning:''),d.state>=2||d.warning?'error':'');
  const row=historyRows.get(d.at-1);
  const fresh=d.running&&row;
  $('metrics').replaceChildren(
    metric('Incoming data',fresh?row[1]+' B/s':'—','Last complete second'),
    metric('Valid RTCM',fresh?row[2]+' /s':'—','CRC-checked frames'),
    metric('Observation gap',d.running&&d.lastObs?d.at-d.lastObs+' s':'—','Warn at '+d.threshold+' s'),
    metric('GPS epoch lag',d.running&&d.lag!=null?d.lag.toFixed(2)+' s':'—','At arrival'),
    metric('CRC errors',d.crc??d.rows.reduce((n,r)=>n+r[3],0),'This run'),
    metric('Last GGA',time(d.lastGga),'Every '+d.period+' s'));
  $('types').replaceChildren(...d.types.map(([id,n,last])=>{
    const tr=node('tr','');
    tr.append(...[id,describe(id),n,time(last)].map(v=>node('td',v)));
    return tr;
  }));
  $('alerts').textContent=d.missing.length?'Missing expected messages · '+d.missing.join(', '):'';
  pairs('session',[
    ['Caster TCP',d.tcp],['Sourcetable',d.table],['Accepted UTC',stamp(d.accepted)],
    ['First valid frame',time(d.first)],['First observation',time(d.firstObs)],
    ['Reference ID',d.station],['Reference offset',d.distance==null?'—':d.distance+' m horizontal'],
    ['Reconnects',Math.max(0,d.attempts-1)],['Hourly recording',d.record?'Enabled':'Off']]);
  pairs('events',d.events.map(([t,what])=>[stamp(t),what]));
  $('dashboard').hidden=false;
  const now=Date.now();
  if(!freezeAt||!view)plot();
  if(now>=refreshAt||simulation) {
    refreshAt=now+10000;
    $('availability').replaceChildren(...[900,3600,86400].map(seconds=>{
      const a=Quality.period(historyRows,d.at-seconds,d.at,seconds);
      const m=metric(seconds===900?'15 min':seconds/3600+' h',pct(a.good,a.recorded),pct(a.recorded,seconds)+' coverage');
      const meter=node('meter',''); meter.value=a.good/(a.recorded||1); m.append(meter);
      return m;
    }));
  }
}
function plot() {
  if(!info)return;
  const end=zoom!=null?zoom+300:freezeAt??info.at;
  const width=zoom!=null?300:span;
  view=Quality.period(historyRows,end-width,end,width===86400?60:width===21600?15:1);
  for(const b of $('ranges').children)b.setAttribute('aria-pressed',Number(b.dataset.span)===span);
  $('range').textContent=stamp(view.start)+' – '+stamp(end)+' UTC · '+view.step+' s intervals';
  $('zoom').hidden=zoom==null;
  $('freeze').disabled=zoom!=null;
  $('freeze').textContent=freezeAt?'Resume':'Freeze';
  $('earlier').disabled=zoom<=freezeAt-span;
  $('later').disabled=zoom>=freezeAt-300;
  const outage=metric('Longest interruption',view.recorded?duration(view.longest):'—',view.when?'':'No recorded interruption');
  if(view.when) {
    const inspect=node('button',stamp(view.when)+' UTC','text');
    inspect.onclick=()=>focusPeriod(view.when);outage.append(inspect);
  }
  const total=metric('Total received',size(view.bytes),view.frames.toLocaleString()+' valid frames');
  total.title=view.bytes.toLocaleString()+' bytes';
  $('totals').replaceChildren(total,metric('Recording coverage',pct(view.recorded,width),duration(width-view.recorded)+' unmonitored'),
    outage,metric('GGA transmissions',view.sends,view.errors+' CRC errors'));
  for(const id of ['volume','frames','delay'])draw(id);
}
function draw(id) {
  const canvas=$(id), w=canvas.clientWidth,h=canvas.clientHeight, scale=window.devicePixelRatio||1;
  canvas.width=w*scale; canvas.height=h*scale;
  const ctx=canvas.getContext('2d');
  ctx.scale(scale,scale);ctx.font='11px Segoe UI';ctx.lineWidth=1;
  const left=47,right=w-13,bottom=h-(id==='volume'?40:24);
  const values=view.bins.filter(b=>b&&b[id]!=null).map(b=>b[id]);
  const low=Math.min(0,Math.floor(Math.min(...values))), high=Math.max(id==='delay'?info.threshold:1,Math.ceil(Math.max(...values)*1.1));
  const x=t=>left+(t-view.start)*(right-left)/(view.end-view.start);
  const y=v=>bottom-(v-low)*(bottom-12)/(high-low);
  ctx.textAlign='right';ctx.fillStyle='#52646a';
  for(let k=0;k<=4;k++) {
    const v=low+k*(high-low)/4;
    ctx.fillText(String(+v.toFixed(2)),left-7,y(v)+3);
    ctx.fillStyle='#e3ebea';ctx.fillRect(left,y(v),right-left,1);ctx.fillStyle='#52646a';
  }
  const n=Math.max(2,Math.floor((right-left)/100));
  for(let k=0;k<=n;k++) {
    const t=view.start+Math.round((view.end-view.start)*k/n);
    ctx.textAlign=k===0?'left':k===n?'right':'center';ctx.fillText(time(t),x(t),bottom+16);
  }
  if(id==='volume') {
    ctx.fillStyle='#eef2f2';ctx.fillRect(left,h-12,right-left,8);
  }
  const colors=['#008477','#cb8112','#bd433b','#bd433b','#87969a'];
  for(const b of view.bins) {
    if(!b)continue;
    const px=x(b.at);
    if(id==='volume') {
      ctx.fillStyle=colors[b.state];ctx.fillRect(px,h-12,Math.max(1,x(b.at+b.n)-px),8);
      if(b.gga){ctx.fillStyle='#6248ac';ctx.textAlign='center';ctx.fillText('◆',px,10);}
    }
    if(b.bad){ctx.fillStyle='#c03f39';ctx.fillRect(px,12,1.5,bottom-12);}
  }
  for(const key of id==='frames'?['frames','obs']:[id]) {
    ctx.strokeStyle=key==='obs'?'#5c49b0':'#007867';ctx.lineWidth=1.5;
    ctx.beginPath();
    let last=null;
    for(const b of view.bins) {
      if(!b||b[key]==null){last=null;continue;}
      const px=x(b.at),py=y(b[key]);
      if(last==null||last!==b.at){ctx.moveTo(px,py);ctx.lineTo(px+1,py);}
      else ctx.lineTo(px,py);
      last=b.at+b.n;
    }
    ctx.stroke();
  }
  if(!values.length){ctx.textAlign='center';ctx.fillStyle='#627579';ctx.fillText(id==='delay'?'No GPS epochs recorded':'No monitored seconds',w/2,h/2);}
}
function locate(e) {
  const w=e.currentTarget.clientWidth;
  const portion=Math.max(0,Math.min(.999999,(e.offsetX-47)/(w-60)));
  return view.start+Math.floor(portion*(view.end-view.start));
}
function focusPeriod(t) {
  if(span<=300)return;
  freezeAt??=info.at;
  zoom=Math.max(freezeAt-span,Math.min(freezeAt-300,t-150));plot();
}
for(const id of ['volume','frames','delay']) {
  $(id).onclick=e=>focusPeriod(locate(e));
  $(id).onpointermove=e=>{
    const t=locate(e),b=view.bins[Math.floor((t-view.start)/view.step)];
    $('inspect').textContent=!b?stamp(t)+' UTC · No recording':stamp(b.at)+' UTC · '+Quality.states[b.state]+' · '+
      b.volume.toFixed(1)+' B/s · '+b.frames.toFixed(1)+' frames/s · GPS lag '+(b.delay==null?'—':b.delay.toFixed(3)+' s')+
      ' · '+b.gga+' GGA · '+b.bad+' CRC errors · '+b.n+'/'+view.step+' s recorded';
  };
}
$('ranges').onclick=e=>{if(e.target.dataset.span){span=+e.target.dataset.span;zoom=freezeAt=null;plot();}};
$('earlier').onclick=()=>focusPeriod(zoom-150);
$('later').onclick=()=>focusPeriod(zoom+450);
$('wider').onclick=()=>{zoom=freezeAt=null;plot();};
$('freeze').onclick=()=>{freezeAt=freezeAt?null:info.at;plot();};
function download(gga) {
  const lines=[gga?'utc,gga_count':'utc,bytes,valid_frames,crc_errors,gps_lag_s,observation_gap_s,state,observation_frames,gga_count'];
  for(let t=view.start;t<view.end;t++) {
    const r=historyRows.get(t);
    if(!r)continue;
    if(gga) {if(r[8])lines.push([stamp(t),r[8]].join(','));}
    else lines.push([stamp(t),...r.slice(1,6),Quality.states[r[6]],r[7],r[8]].join(','));
  }
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([lines.join('\r\n')],{type:'text/csv'}));
  a.download=(simulation?'demo-':'')+(gga?'gga-':'quality-')+view.start+'.csv';
  a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000);
}
$('csv').onclick=()=>download(false);
$('gga').onclick=()=>download(true);
window.addEventListener('resize',()=>{if(info&&!$('dashboard').hidden)plot();});
setInterval(poll,2000);
