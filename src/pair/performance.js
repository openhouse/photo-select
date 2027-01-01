import { hardware } from './hardware.js';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { preparationStep, targetDepth } from '../core/preparationPolicy.js';
import { PreparedQueue, reservePreparation } from './preparedQueue.js';

function stats(list) {
  const s=[...list].sort((a,b)=>a-b);
  const q=p=>Math.round(s[Math.max(0,Math.ceil(p*s.length)-1)]??0);
  return {p50:q(.5),p95:q(.95),p99:q(.99)};
}
export function pipeline(ctx,mask,now) {
  const workers=ctx.plan.policy.sharedWorkers;
  const hw=hardware(ctx);
  const queue=new PreparedQueue(mask&4?Math.min(hw?.config.depth??4,workers):0,hw?.config.capacity);
  const lag=monitorEventLoopDelay({resolution:50});
  const started=now(),textBytes=Buffer.byteLength(ctx.text??'');
  let state={limit:Math.min(workers,4)},time=started,last=time,waiting=false,starved=0,windowStarved=0;
  let prepared=0,sent=0,windowPrepared=0,windowSent=0,active=0,photos=0,pressureAt=-Infinity,loop=0;
  let pendingBytes=0,peakBytes=0,pressureReason=null;
  const samples={};
  const record=(step,ms)=>{
    const list=samples[step]??=[];
    if(list.length>=200)list.shift();
    list.push(Math.max(0,ms));
  };
  function tick(pressure){
    const t=now(),elapsed=t-time;
    if(waiting){starved+=t-last;windowStarved+=t-last}
    last=t;
    const stressed=!!pressure || (lag.count>5 && lag.percentile(95)>300e6);
    pressureReason=pressure || (stressed?'event loop':null);
    if(stressed)queue.trim(0);
    if(elapsed<60000 && (!stressed || t-pressureAt<15000))return;
    if(stressed)pressureAt=t;
    loop=lag.count?Math.round(lag.percentile(95)/1e6):0;
    lag.reset();
    const full=queue.target>0&&queue.ready.size>=queue.target;
    if(hw){
      queue.capacity=hw.adjust(stressed,windowPrepared*1000/Math.max(1,elapsed));
      if(queue.bytes+pendingBytes>queue.capacity)queue.trim(0);
    }
    if(mask&1)state=preparationStep(state,{elapsed,pressure:stressed,workers,
      filled:full,rate:1000*windowPrepared/Math.max(1,elapsed),starved:windowStarved>elapsed*.05});
    if(elapsed>=60000){
      if(!stressed&&mask&4)queue.trim(Math.max(hw?.config.depth??1,targetDepth(workers,windowSent*1000/elapsed,stats(samples.prepare??[]).p95)));
      time=t;windowPrepared=windowSent=windowStarved=0;
    }
  }
  const estimate=g=>reservePreparation(g,ctx.map,textBytes,hw?.config);
  return {
    mask,queue,record,tick,estimate,hardware:hw,
    start(){hw?.start();lag.enable()},
    get limit(){return state.limit},
    get active(){return active},
    available(g){return active<state.limit&&pendingBytes+queue.bytes+estimate(g)<=queue.capacity},
    canStart(i,g){
      if(queue.has(i)||!g)return true;
      const bytes=estimate(g);
      if(pendingBytes+queue.bytes+bytes<=queue.capacity)return true;
      hw?.deny();
      if(active||queue.pending.size)return false;
      // An oversize foreground job proceeds alone, with no retained queue.
      const target=queue.target; queue.trim(0);queue.target=target;
      return true;
    },
    async build(g,create,speculative=false){
      const bytes=speculative?0:estimate(g),t=now();
      active++;pendingBytes+=bytes;peakBytes=Math.max(peakBytes,pendingBytes+queue.bytes);
      try {
        const pair=await create();
        if(pair){prepared++;windowPrepared++}
        return pair;
      }finally{active--;pendingBytes-=bytes;record('prepare',now()-t)}
    },
    waiting(flag){waiting=flag},
    filed(n){photos+=n},
    sent(){sent++;windowSent++},
    snapshot(){
      const ms=Math.max(1,now()-started);
      const constraint=pressureReason?('host '+pressureReason):waiting||windowStarved>Math.min(ms,60000)*.05?
        'local preparation or preflight':undefined;
      return {...(hw&&{hardware:hw.snapshot()}),mask,prepared,active,constraint,limit:state.limit,ready:queue.ready.size,target:queue.target,
        retained:queue.bytes,peakBytes,dropped:queue.dropped,lagMs:loop,starvedMs:starved,sent,
        groupsPerMinute:Math.round(60000*prepared/ms),photosPerHour:Math.round(3600000*photos/ms),
        latency:Object.fromEntries(Object.entries(samples).map(([k,v])=>[k,stats(v)]))};
    },
    async close(){lag.disable();try{await queue.close()}finally{hw?.close()}}
  };
}
