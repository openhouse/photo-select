// Offline sensitivity study. No transport, photos, account or private journal.
import assert from 'node:assert/strict';
import {preparationStep,targetDepth} from '../src/core/preparationPolicy.js';
import {ReaderHealth} from '../src/core/pairRecovery.js';
import {ServiceHealth} from '../src/core/serviceHealth.js';

const workloads=['healthy','slow Luna','slow Meta','only Luna','isolated','clustered',
  'outage','cache miss','memory pressure','busy desktop','last groups','restart'];
const masks=[0,1,2,4,3,5,6,7], ceilings=[10,64,256,1000,2000];
const seeds=[91,182,273],letters='ABCDEFGH';
const range=xs=>[Math.min(...xs),[...xs].sort((a,b)=>a-b)[1],Math.max(...xs)];
function simulate(w,slots,mask,seed){
  // Ten-second buckets. A common random trace drives each policy.
  let state={limit:4},ready=0,target=4,peak=0,starved=0,rendered=0,work=0,blocked=0;
  const max=w===10?15:3000;
  let p=new ServiceHealth(),old=new ReaderHealth();
  const left=[max,w===3?0:max],active=[0,0],done=[0,w===3?max:0];
  let charged=0,holds=0,down=0,paused=0,pressureTime=0,step=0,sends=0;
  const returns=Array.from({length:900},()=>[]);
  for(;step<720&&Math.min(...done)<max;step++){
    const now=step*10000;
    seed=(Math.imul(1664525,seed)+1013904223)>>>0;
    const r=seed/4294967296;
    const capped=!!(mask&2);
    const pressure=(w===8||w===9)&&step%120<50;
    if(w===11&&step===300){
      ready=0;state={limit:4};p=new ServiceHealth(p.snapshot());
    }
    if(w===7&&step===240)down=step+12;
    for(const role of returns[step]){
      const n=active[role]--;
      const fail=!role&&((w===4&&step%41===0)||(w===5&&step%90<2)||(w===6&&step>=240&&step<300));
      if(fail){
        holds++;
        const isolated=capped?p.failure(now,'reader',{status:502},n):old.isolate(now,'reader',{status:502});
        if(!isolated)down=Math.max(down,step+6);
      }else{
        done[role]++;
        if(!role){p.ok(now,n);old.verified(now,n,slots)}
      }
    }
    const stop=w===11&&step>=300&&step<305;
    if(down>step)paused+=10;
    const ceiling=pressure?(w===8?1:Math.ceil(slots/2)):slots;
    let free=Math.max(0,ceiling-active[0]-active[1]);
    const budget=mask&4&&!pressure&&!stop?target:0;
    ready=Math.min(ready,budget);
    const demand=left.map((x,i)=>stop||(!i&&down>step)?0:Math.min(x,Math.max(0,(i||!capped?slots:p.limit??slots)-active[i])));
    // 10 s of single-slot preparation, diminishing returns after eight.
    const potential=Math.floor(Math.min(state.limit,8)*(.75+r*.5)*(pressure?.55:1)+.5);
    let built=Math.max(0,Math.min(potential,Math.min(free+budget,demand[0]+demand[1])-ready));
    rendered+=built;
    work+=built*10;
    if(pressure&&built>2)pressureTime+=10;
    ready+=built;
    if(free>ready&&demand[0]+demand[1]>ready)starved++;
    let turn=step%2;
    while(ready&&free&&demand[0]+demand[1]){
      if(!demand[turn])turn=1-turn;
      active[turn]++;left[turn]--;demand[turn]--;charged++;sends++;ready--;free--;
      const latency=turn===0?(w===1?900:456):(w===2?900:260);
      returns[step+Math.ceil(latency*(.70+.60*r)/10)].push(turn);
      turn=1-turn;
    }
    ready=Math.min(ready,budget);
    peak=Math.max(peak,ready);
    assert(ready<=16 && active[0]+active[1]<=slots);
    if(step%6===5){
      if(mask&1)state=preparationStep(state,{workers:slots,pressure,elapsed:60000,
        rate:rendered/60,starved:starved>0,filled:!!budget&&ready===budget});
      target=targetDepth(slots,sends/60,10000);
      blocked+=starved*10;
      rendered=starved=sends=0;
    }
  }
  const filed=Math.min(...done);
  return {rate:Math.round(filed*3600/step),peakMiB:peak*16,busySeconds:pressureTime,
    pauseSeconds:paused,failedReadings:holds,attemptsPer100:Math.round(charged*100/Math.max(1,filed)),
    prepSeconds:work,starvedSeconds:blocked};
}
const out=[];
for(const [w,name] of workloads.entries())for(const slots of ceilings){
  const runs=masks.map((mask,i)=>{
    const trials=seeds.map(s=>simulate(w,slots,mask,s));
    return {name,slots,policy:letters[i],...Object.fromEntries(Object.keys(trials[0]).map(k=>[k,range(trials.map(t=>t[k]))]))};
  });
  const score=r=>[r.rate[1],-r.busySeconds[1],-r.failedReadings[1],-r.attemptsPer100[1],-r.peakMiB[1]];
  const dominates=(a,b)=>a.every((v,k)=>v>=b[k])&&a.some((v,k)=>v>b[k]);
  for(const v of runs)v.frontier=!runs.some(o=>dominates(score(o),score(v)));
  out.push(...runs);
}
assert.equal(out.length,480);
if(process.argv.includes('--json'))console.log(JSON.stringify({seeds,trials:1440,results:out},null,2));
else {
  console.log('Modeled photos/hour · median of three traces at 2,000 workers · A to H');
  for(const w of workloads){
    const set=out.filter(r=>r.slots===2000&&r.name===w);
    console.log(w,set.map(r=>r.rate[1]).join(' '),set.filter(r=>r.frontier).map(r=>r.policy).join(''));
  }
}
