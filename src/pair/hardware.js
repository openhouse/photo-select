import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {MiB,resources,memoryStep} from '../core/resourcePolicy.js';
import {imageStore} from './imageStore.js';

// One FIFO per level. Promise.allSettled drains work before releasing the group
// reservation, including on exceptions. Results retain their original positions.
export function imagePool(initial){
  let active=0,peak=0,limit=initial;
  const waiting=[];
  function wake(){
    while(active<limit&&waiting.length){
      active++;peak=Math.max(peak,active);
      waiting.shift()();
    }
  }
  async function acquire(x,render){
    await new Promise(resolve=>{waiting.push(resolve);wake()});
    try{return await render(x)}finally{active--;wake()}
  }
  return {
    set(n){limit=n;wake()},
    snapshot:()=>({activeImages:active,peakImages:peak,images:limit}),
    async ordered(ids,render){
      const rows=await Promise.allSettled(ids.map(x=>acquire(x,render)));
      const fail=rows.find(row=>row.status==='rejected');
      if(fail)throw fail.reason;
      return rows.map(x=>x.value);
    }
  };
}

export function hardware(ctx){
  const options=ctx.hardware??{},policy=ctx.plan.policy;
  const profile=options['resource-profile']??policy.resourceProfile;
  if(!profile)return;
  const memory=os.totalmem(),cores=os.availableParallelism();
  const config=resources(profile,options,{cores,memory,workers:policy.sharedWorkers});
  const pool=imagePool(config.images);
  const directory=options['image-cache-dir']??path.join(ctx.plan.root,'verified-images-v1');
  const store=imageStore(ctx,{directory,cap:(Number(options['image-cache-max-gib'])||250)*1024*MiB,
    reserve:Math.max(4*1024*MiB,policy.reserveBytes??0),off:options['image-cache']==='off'});
  let state={capacity:config.capacity},denied=0,lastDenied=0,prior;
  const cpu=process.cpuUsage(),start=performance.now();
  return {
    config,pool,store,
    start(){prior=sharp.concurrency();sharp.concurrency(config.threads)},
    close(){if(prior!==undefined)sharp.concurrency(prior)},
    deny(){denied++},
    adjust(pressure,rate){
      state=memoryStep(state,{pressure,rate,blocked:denied>lastDenied,ceiling:config.ceiling});
      lastDenied=denied;
      pool.set(pressure?Math.max(1,Math.floor(config.images/2)):config.images);
      return state.capacity;
    },
    snapshot(){
      const {rss,external,heapUsed,arrayBuffers}=process.memoryUsage();
      const use=process.cpuUsage(cpu);
      return {profile,cores,memory,threads:config.threads,capacity:state.capacity,denied,
        cpuPercent:Math.round((use.user+use.system)/Math.max(1,performance.now()-start)/10),
        rss,heapUsed,external,arrayBuffers,...pool.snapshot(),...store.metrics};
    }
  };
}
