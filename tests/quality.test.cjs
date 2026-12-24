const {test}=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const fs=require('node:fs');
const crypto=require('node:crypto');
const vm=require('node:vm');
const {period,demo}=require('../extension/ntrip/series.js');
const end=1800000000;
const data=new Map(demo(end).rows.map(r=>[r[0],r]));
test('a missing interval splits two observed interruptions',()=>{
  const rows=new Map([2,3,5,6,7].map(t=>[t,[t,12,2,1,null,6,2,1,0]]));
  const a=period(rows,1,9,4);
  assert.equal(a.longest,3);
  assert.equal(a.when,5);
  assert.equal(a.recorded,5);
  assert.equal(a.bytes,60);
  assert.equal(a.bins[0].delay,null);
  assert.equal(a.errors,5);
});
for(const span of [120,300,900,3600,21600,86400])test(span+' second totals survive chart aggregation',()=>{
  const a=period(data,end-span,end,span>=21600?60:1);
  const rows=[...data.values()].filter(r=>r[0]>=end-span);
  assert.equal(a.bytes,rows.reduce((n,r)=>n+r[1],0));
  assert.equal(a.recorded,rows.length);
  assert.equal(a.sends,rows.reduce((n,r)=>n+r[8],0));
  assert.equal(a.errors,rows.reduce((n,r)=>n+r[3],0));
  if(span>=21600) {
    assert.equal(a.longest,208);
    assert.equal(a.when,end-9128);
    assert.equal(a.recorded,span-1299);
  }
});
test('paused and absent seconds stay out of availability',()=>{
  const map=new Map([[40,[40,0,0,0,null,null,5,0,0]]]);
  assert.equal(period(map,0,100).recorded,0);
});
test('local build ID matches public key and native host',()=>{
  const key=Buffer.from(fs.readFileSync('tests/unpacked-public-key.txt','utf8'),'base64');
  const id=crypto.createHash('sha256').update(key).digest('hex').slice(0,32).replace(/./g,x=>String.fromCharCode(97+parseInt(x,16)));
  assert.ok(fs.readFileSync('companion/Bridge.cs','utf8').includes(id));
  const json=Buffer.from('{"action":"read"}');
  const length=Buffer.alloc(4);length.writeUInt32LE(json.length);
  function ask(origin) {
    return spawnSync('build/Companion.exe',['chrome-extension://'+origin+'/'],{input:Buffer.concat([length,json]),timeout:4500});
  }
  assert.equal(ask('a'.repeat(32)).stdout.length,0);
  const reply=ask(id);
  assert.equal(reply.status,0);
  assert.equal(reply.stdout.readUInt32LE(),reply.stdout.length-4);
  const message=JSON.parse(reply.stdout.subarray(4).toString());
  assert.ok(message.installed||message.version);
});
test('dashboard sample opens, drills into the worst interruption, and returns',()=>{
  const elements={};
  const dummy=()=>{};
  function element(){
    return {dataset:{},style:{},children:[],append(...n){this.children.push(...n)},replaceChildren(...n){this.children=n},
      clientWidth:600,clientHeight:180,setAttribute:dummy,getContext:()=>new Proxy({},{get:()=>dummy})};
  }
  const get=id=>elements[id]||=element();
  const context=vm.createContext({document:{getElementById:get,createElement:element},
    window:{addEventListener:dummy},location:{hash:''},setInterval:dummy,console});
  for(const script of ['series','quality'])vm.runInContext(fs.readFileSync('extension/ntrip/'+script+'.js','utf8'),context);
  get('demo').onclick();
  assert.match(get('status').textContent,/SIMULATION/);
  assert.equal(get('dashboard').hidden,false);
  get('totals').children[2].children.at(-1).onclick();
  assert.equal(get('zoom').hidden,false);
  assert.equal(vm.runInContext('view.end-view.start',context),300);
  get('wider').onclick();
  assert.equal(get('zoom').hidden,true);
  get('demo').onclick();
  assert.equal(get('dashboard').hidden,true);
});
