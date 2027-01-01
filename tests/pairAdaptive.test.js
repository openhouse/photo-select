import {it,expect} from 'vitest';

import {main} from '../src/pair/cli.js';
it('rejects unrestricted activation of an unreviewed scheduling mode',async()=>{
  await expect(main(['resume','--workspace','/invalid','--throughput-policy','fast'])).rejects.toThrow(/Use --throughput-policy/);
});
it('grows only on sustained starvation and contracts under pressure',async()=>{
  const { preparationStep }=await import('../src/core/preparationPolicy.js');
  const w={workers:2000,rate:1,starved:true,elapsed:60000,filled:false};
  let s={limit:4};
  s=preparationStep(s,w); expect(s.limit).toBe(4);
  s=preparationStep(s,w); expect(s.limit).toBeGreaterThan(4);
  const trial=s;
  s=preparationStep(s,{...w,rate:1.01});expect(s.limit).toBe(4);
  expect(preparationStep(trial,{...w,pressure:true}).limit).toBe(Math.floor(trial.limit/2));
  expect(preparationStep(trial,{...w,workers:1}).limit).toBe(1);
});
it('degrades on clustered faults, honors deadlines, stops on persistent failures and restores conservatively',async()=>{
 const {ServiceHealth}=await import('../src/core/serviceHealth.js');
 const h=new ServiceHealth();
 for(let i=0;i<100;i++)h.ok(i,120);
 expect(h.failure(110,'reader',{status:502},120)).toBe(true);
 expect(h.failure(111,'reader',{status:503},120)).toBe(true);
 expect(h.limit).toBe(90);
 for(let i=0;i<2;i++)expect(h.failure(112+i,'reader',{status:503},120)).toBe(true);
 expect(h.failure(115,'reader',{status:503},120)).toBe(false);
 for(const err of [{status:429},{status:503,retryAfter:'1'},{status:502,retryAfterMs:'2000'}]){
  const y=new ServiceHealth();y.ok(0,20);y.ok(1,20);expect(y.failure(2,'reader',err,20)).toBe(false);
 }
});
it('bounds ready and preparing payloads, deduplicates work, and discards without dispatch',async()=>{
 const {PreparedQueue}=await import('../src/pair/preparedQueue.js');
 const q=new PreparedQueue(2,100);
 let count=0;
 const create=async()=>{count++;return {luna:{request:'x'},meta:{request:'y'}}};
 expect(q.stage(1,60,create)).toBe(true);
 expect(q.stage(2,60,create)).toBe(false);
 expect(q.stage(1,20,create)).toBe(false);
 expect(await q.take(1)).toBeTruthy();expect(count).toBe(1);
 expect(q.bytes).toBe(0);
 q.stage(2,50,create);await q.close();expect(q.bytes).toBe(0);
});

it('does not reset a degraded service on restart or on a single successful response',async()=>{
  const {ServiceHealth}=await import('../src/core/serviceHealth.js');
  const h=new ServiceHealth();
  for(let i=0;i<70;i++)h.ok(i,12);
  h.failure(100,'cold',{status:502},12);
  h.failure(200,'cold',{status:502},12);
  const restored=new ServiceHealth(h.snapshot());
  expect(restored.limit).toBe(9);
  restored.ok(60500,9);
  expect(restored.limit).toBe(9);
  for(let i=1;i<9;i++)restored.ok(60500+i,9);
  expect(restored.limit).toBeNull();
});
it('measures eligible preparation waits and releases a speculative slot before foreground ownership',async()=>{
  const {pipeline}=await import('../src/pair/performance.js');
  let ms=0;
  const p=pipeline({plan:{policy:{sharedWorkers:2000}},map:new Map(),text:''},7,()=>ms);
  p.waiting(true); ms+=1000;p.tick(null);p.waiting(false);
  expect(p.snapshot().starvedMs).toEqual(1000);
  expect(p.snapshot().constraint).toMatch(/preparation/);
  p.queue.stage(3,500,async()=>{throw Error('dropped')});
  expect(await p.queue.take(3)).toBeUndefined();
  expect(p.queue.bytes).toBe(0);
  await p.close();
});
it('does not poison byte accounting when rendering a deferred image for the first time',async()=>{
  const {pipeline}=await import('../src/pair/performance.js');
  const map=new Map([['i',{stamp:'1:2:4096:4:5'}]]);
  const p=pipeline({plan:{policy:{sharedWorkers:64}},map,text:'x'},7,()=>0);
  const g={ids:['i'],pending:true};
  await p.build(g,async()=>{map.get('i').preparedBytes=501});
  expect(Number.isSafeInteger(p.snapshot().peakBytes)).toBe(true);
  expect(p.available(g)).toBe(true);
  await p.close();
});

it('keeps a full or pressured queue bounded without funding any speculative work',async()=>{
  const {pipeline}=await import('../src/pair/performance.js');
  const {targetDepth}=await import('../src/core/preparationPolicy.js');
  expect(targetDepth(2000,0.01,2000)).toBe(1);
  expect(targetDepth(2000,3,30000)).toBe(16);
  expect(targetDepth(2,3,30000)).toBe(2);
  let ms=0;
  const p=pipeline({plan:{policy:{sharedWorkers:2000}},map:new Map()},7,()=>ms);
  const create=()=>({luna:{request:'image'},meta:{request:'photo'}});
  for(let i=0;i<4;i++)expect(p.queue.stage(i,4096,create)).toBe(true);
  await Promise.all(p.queue.pending.values());
  expect(p.queue.stage(4,4096,create)).toBe(false);
  expect(p.snapshot()).toMatchObject({ready:4,sent:0,limit:4});
  ms=1000;
  p.tick('memory');
  expect(p.snapshot()).toMatchObject({ready:0,target:0,dropped:4,retained:0,sent:0,limit:2});
  ms=62000;
  p.tick(null);
  expect(p.queue.target).toBeGreaterThan(0);
  await p.close();
});
it('isolates ordinary faults only with verified recent successes and a safe phase',async()=>{
  const {ServiceHealth}=await import('../src/core/serviceHealth.js');
  for(const phase of ['seed','probe','unavailable']){
    const h=new ServiceHealth();
    h.ok(10,30);h.ok(20,30);
    expect(h.failure(30,phase,{status:503},30)).toBe(false);
  }
  const h=new ServiceHealth();
  for(let n=0;n<19;n++)h.ok(n,100);
  expect(h.failure(20,'cold',{status:502},100)).toBe(true);
  expect(h.limit).toBe(50);
  h.ok(21,42);
  expect(h.failure(22,'reader',{status:502},42)).toBe(true);
  expect(h.limit).toBe(50);
  expect(h.failure(23,'reader',{status:502},42)).toBe(true);
  expect(h.failure(24,'reader',{status:502},42)).toBe(false);
  expect(h.failure(300100,'reader',{status:502},42)).toBe(false);
});
it('keeps preparation counters separate from completed progress and cost in terminal readback',async()=>{
  const {progress}=await import('../src/core/pairReadback.js');
  const policy={caps:{total:{micros:1000000}}},status={state:'started',level:2,photos:20};
  const performance={active:3,limit:4,ready:2,retained:3145728,photosPerHour:0,starvedMs:5000,
    health:{luna:'degraded',meta:'healthy'}};
  const schedule={level:2,time:1000,pauses:{},backlog:{luna:2,meta:0},rates:{luna:0},performance};
  const out=progress({status,rows:new Map(),schedule,policy,full:true},1000);
  expect(out).toContain('0 / 20');
  expect(out).toContain('Preparation 3/4 · 2 ready · 3.0 MiB');
  expect(out).toContain('Luna degraded · Meta healthy');
  expect(out).toContain('local admission wait 5s');
  expect(out).toContain('forecast unavailable');
});
