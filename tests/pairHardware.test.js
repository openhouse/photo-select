import {it,expect} from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import {hash} from '../src/core/peopleSnapshot.js';
import {pipeline} from '../src/pair/performance.js';
import {main} from '../src/pair/cli.js';

function testContext(dir,profile='balanced'){
  return {plan:{root:dir+'/workspace',inv:{dir:path.join(dir,'source')},policy:{sharedWorkers:2000,resourceProfile:profile}},
    map:new Map(),text:'private',id:'a'.repeat(64),hardware:{'image-cache-dir':dir+'/previews'}};
}
const temp=()=>fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'prep32-')));
it('uses the selected preparation profile and returns native limits on exit',async()=>{
  const dir=temp(),prior=sharp.concurrency(),p=pipeline(testContext(dir),7,Date.now);
  try{
    p.start();
    expect(p.snapshot().hardware.profile).toBe('balanced');
    expect(p.queue.capacity).toBeGreaterThanOrEqual(256*1024**2);
    expect(p.snapshot().hardware.images).toBeLessThanOrEqual(4);
  }finally{await p.close();fs.rmSync(dir,{recursive:true,force:true})}
  expect(sharp.concurrency()).toBe(prior);
});
it('rejects an unbounded profile before opening work',async()=>{
  await expect(main(['resume','--resource-profile','monster','--workspace','/invalid'])).rejects.toThrow(/profile.*interactive/);
});
it('orders concurrent items and waits for all in-flight operations on failure',async()=>{
  const {imagePool}=await import('../src/pair/hardware.js');
  let live=0,peak=0;
  const pool=imagePool(2);
  async function render(i){peak=Math.max(peak,++live);await new Promise(r=>setTimeout(r,i===0?20:2));live--;return i}
  const [a,b]=await Promise.all([pool.ordered([0,1,2,3],render),pool.ordered([4,5],render)]);
  expect([a,b,peak]).toEqual([[0,1,2,3],[4,5],2]);
  await expect(pool.ordered([0,1,2],i=>i===1?Promise.reject(Error('bad')):render(i))).rejects.toThrow('bad');
  expect(live).toBe(0);
});
it('reuses only committed bytes, deduplicates and evicts invalid entries without trusting links',async()=>{
  const {imageStore}=await import('../src/pair/imageStore.js');
  const dir=temp(),ctx=testContext(dir),data=Buffer.from('verified'),item={hash:hash('input'),preparedHash:hash(data),preparedBytes:data.length};
  try{
    let calls=0;
    const render=async()=>{calls++;return data};
    const store=imageStore(ctx,{directory:dir+'/cache',cap:1e7,reserve:0});
    await Promise.all([store.get(item,render),store.get(item,render)]);
    await store.get(item,render);
    expect(calls).toBe(1);
    const file=store.file(item);
    expect(fs.statSync(file).mode&0o077).toBe(0);
    fs.writeFileSync(file,Buffer.from('falsified'));
    expect(await store.get(item,render)).toEqual(data);expect(calls).toBe(2);
    fs.unlinkSync(file);
    const other=dir+'/other';fs.writeFileSync(other,'foreign');fs.symlinkSync(other,file);
    expect(await store.get(item,render)).toEqual(data);
    expect(fs.readFileSync(other,'utf8')).toBe('foreign');
    expect(store.file({...item,hash:hash('new')})).not.toEqual(file);
    await store.get({hash:item.hash},render);
    expect(calls).toBe(4);
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
it('limits memory trials and reverses unproductive growth under pressure',async()=>{
  const {memoryStep,resources,MiB}=await import('../src/core/resourcePolicy.js');
  const x=resources('balanced',{}, {cores:12,memory:96*1024*MiB,workers:2000});
  expect(x).toMatchObject({capacity:1024*MiB,ceiling:2048*MiB,images:4,depth:4,threads:2});
  const sample={rate:10,blocked:true,ceiling:x.ceiling};
  const trial=memoryStep(x,sample);
  expect(trial.capacity).toBe(1536*MiB);
  expect(memoryStep(trial,sample).capacity).toBe(x.capacity);
  expect(memoryStep(x,{...sample,pressure:true}).capacity).toBe(512*MiB);
  expect(resources('intensive',{}, {cores:2,memory:4*1024*MiB,workers:1})).toMatchObject({images:1,depth:1,capacity:256*MiB});
});
it('enforces disk limits, project scope and source exclusions, and survives cache loss',async()=>{
  const {imageStore}=await import('../src/pair/imageStore.js');
  const base=temp(),ctx=testContext(base),data=Buffer.from('12345');
  const item={hash:hash('A'),preparedHash:hash(data),preparedBytes:5};
  const second={...item,hash:hash('B')},render=async()=>data;
  try{
    const args={directory:base+'/cache',cap:5,reserve:0};
    const cache=imageStore(ctx,args);
    await cache.get(item,render);await cache.get(second,render);
    expect(cache.metrics).toMatchObject({evicted:1,writes:2,cacheBytes:5});
    expect(fs.existsSync(cache.file(item))).toBe(false);
    const foreign=imageStore({...ctx,id:'other'},args);
    expect(await foreign.get(second,render)).toBe(data);
    expect(foreign.metrics.hits).toBe(0);
    expect(foreign.prune(0)).toBe(false);
    expect(fs.existsSync(cache.file(second))).toBe(true);
    const inside=imageStore(ctx,{...args,directory:ctx.plan.inv.dir});
    await inside.get(item,render);expect(fs.existsSync(ctx.plan.inv.dir)).toBe(false);
    const full=imageStore(ctx,{...args,reserve:Number.MAX_SAFE_INTEGER});
    expect(await full.get(item,render)).toBe(data);
    expect(full.metrics.writes).toBe(0);
    expect(fs.existsSync(cache.file(second))).toBe(true);
    fs.rmSync(args.directory,{recursive:true});
    expect(await cache.get(second,render)).toBe(data);
    expect(cache.metrics.bypass).toBe(1);
  }finally{fs.rmSync(base,{recursive:true,force:true})}
});
it('checks changed originals before reading even a committed surrogate',async()=>{
  const {prepareItem}=await import('../src/pair/inputs.js');
  const dir=temp(),filename='frame.jpg',f=path.join(dir,filename);
  try{
    fs.writeFileSync(f,'unexpected');
    const st=fs.statSync(f,{bigint:true});
    const stamp=[st.dev,st.ino,st.size,st.ctimeNs,st.mtimeNs].join(':');
    let lookups=0;
    await expect(prepareItem({id:hash(filename),path:f,filename,stamp,hash:hash('expected')},
      undefined,undefined,undefined,{get(){lookups++}})).rejects.toThrow();
    expect(lookups).toBe(0);
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
