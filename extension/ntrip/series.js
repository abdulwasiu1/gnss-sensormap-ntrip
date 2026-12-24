'use strict';
// Row order is shared with MonitorRun.Advance. All times are UTC seconds.
const Quality = (() => {
  const states = ['Streaming','Degraded','No observations','Offline','Connecting','Paused'];
  const rank = [0,3,4,5,1,2];
  function period(data, start, end, step = 1) {
    const bins = [];
    let recorded=0, good=0, bytes=0, errors=0, frames=0, sends=0, run=0, longest=0, when=null;
    for(let t=start; t<end; t++) {
      const row=data.get(t);
      if(!row || row[6]===5) { run=0; continue; }
      const [,size,count,bad,lag,,state,obs,gga]=row;
      const i=Math.floor((t-start)/step);
      const bin=bins[i] ||= {at:start+i*step,n:0,volume:0,frames:0,obs:0,bad:0,delay:null,lags:0,state:0,gga:0};
      bin.n++;
      bin.volume+=size; bin.frames+=count; bin.obs+=obs; bin.bad+=bad; bin.gga+=gga;
      if(rank[state]>rank[bin.state]) bin.state=state;
      if(lag!=null) {bin.delay=(bin.delay??0)+lag;bin.lags++;}
      recorded++; good+=Number(state===0); bytes+=size; frames+=count; errors+=bad; sends+=gga;
      run=state===2 || state===3 ? run+1 : 0;
      if(run>longest) {longest=run;when=t-run+1;}
    }
    for(const bin of bins) {
      if(!bin)continue;
      for(const key of ['volume','frames','obs']) bin[key]/=bin.n;
      if(bin.lags) bin.delay/=bin.lags;
    }
    return {start,end,step,bins,recorded,good,bytes,frames,errors,sends,longest,when};
  }
  function demo(end) {
    const rows=[];
    for(let t=end-86400;t<end;t++) {
      const age=end-t;
      if(age>6600&&age<7900) continue;
      const failed=(age>8920 && age<=9128)||(age>=172&&age<=187);
      const degraded=age%3950<100;
      const bytes=failed?0:Math.round(585+115*Math.cos(t/37)+55*Math.sin(t/7)+42*Math.sin(t*.47));
      rows.push([t,bytes,failed?0:8+(t%4),!failed&&age%1421===0?1:0,
        failed?null:Math.round(1000*(degraded?3.6:0.72+.2*Math.sin(t/23)+.06*Math.sin(t/3)))/1000,
        failed?4:0,failed?2:degraded?1:0,failed?0:6,Number(!failed&&age%60===1)]);
    }
    return {at:end,host:'Simulated caster',mount:'DEMO_RTK',state:0,rows,note:'Simulation only',period:60,threshold:3,
      types:[[1005,1400,end-3],[1074,82000,end-1],[1084,81000,end-1]],events:[[end-171,'Observation stream recovered'],[end-187,'No fresh observations']],
      station:42,distance:11.2,tcp:'Simulated',table:'Simulated',attempts:3,first:end-86400,firstObs:end-86399,lastObs:end-1,lastGga:end-1,
      accepted:end-172,missing:[],record:false,configured:true,running:true,lag:.75,instance:'demo'};
  }
  return {period,states,demo};
})();
if(typeof module!=='undefined')module.exports=Quality;
