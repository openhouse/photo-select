import { it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import { runQueues } from '../src/pair/queues.js';
import { ALLOCATION_DEFAULTS } from '../src/core/pairAllocation.js';
import { Lane } from '../src/pair/dispatch.js';
import { folder, Journal } from '../src/pair/journal.js';
import { planPair, loadPlan } from '../src/pair/plan.js';

vi.setConfig({ testTimeout: 30000 });
let base;
afterEach(() => {
  if (base) fs.rmSync(base, { recursive: true, force: true });
});
async function fixture({ long = false, budget = 4, sharedWorkers = 2, per = 1, photos = 34 } = {}) {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pair-queues-')));
  const dir = folder(base, 'input'),
    workspace = path.join(base, 'work');
  const img = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'blue' } })
    .jpeg()
    .toBuffer();
  for (let i = 0; i < photos; i++) fs.writeFileSync(path.join(dir, i + '.jpg'), img);
  const context = path.join(base, 'brief.md');
  const text = long ? 'A quiet meeting. '.repeat(300) : '';
  fs.writeFileSync(context, text);
  await planPair(
    {
      dir,
      workspace,
      basis: 'fresh',
      'no-people': true,
      curators: 'A, B',
      'luna-account': 'a',
      'meta-account': 'b',
      'budget-usd': String(budget),
      'request-limit': '4000',
      ...(long && { context }),
    },
    {}
  );
  const { digest: id, plan } = loadPlan(workspace);
  plan.version = 2;
  Object.assign(plan.policy, {
    sharedWorkers,
    schedule: 'auto',
    allocation: ALLOCATION_DEFAULTS,
    workers: { luna: per, meta: per },
  });
  const level = folder(workspace, 'level-001');
  folder(level, 'replies');
  const calls = [],
    joined = new Set();
  const ctx = {
    level: 1,
    id,
    dir: level,
    j: await Journal.open(workspace, id),
    plan,
    text,
    keys: { luna: 'test-key-luna', meta: 'test-key-meta' },
    responseIds: new Set(),
    lanes: { luna: new Lane('luna', per), meta: new Lane('meta', per) },
    map: new Map(plan.inv.items.map((i) => [i.id, i])),
    hostPressure: () => null,
    fetcher: async (url, init) => {
      const role = url.includes('openai.com') ? 'luna' : 'meta';
      const body = JSON.parse(init.body);
      const files = (body.input?.at(-1) ?? body.messages[1]).content
        .filter((c) => c.text?.startsWith('{"filename"'))
        .map((c) => JSON.parse(c.text).filename);
      const index = calls.length;
      calls.push({ role, files });
      const output = JSON.stringify({
        minutes: [{ speaker: 'A', text: 'What comes next?' }],
        decisions: files.map((filename) => ({ filename, decision: 'keep', reason: 'Symmetry' })),
      });
      const envelope =
        role === 'luna'
          ? {
              id: 'resp_' + index,
              model: body.model,
              status: 'completed',
              service_tier: 'flex',
              output: [{ type: 'message', content: [{ type: 'output_text', text: output }] }],
              usage: {
                input_tokens: 5500,
                output_tokens: 109,
                input_tokens_details: {
                  cached_tokens: 0,
                  cache_write_tokens: long && calls.filter((a) => a.role === 'luna').length === 1 ? 5000 : 0,
                },
              },
            }
          : {
              id: 'meta_' + index,
              model: body.model,
              choices: [{ finish_reason: 'stop', message: { content: output } }],
              usage: {
                prompt_tokens: 5500,
                completion_tokens: 109,
                prompt_tokens_details: { cached_tokens: 0 },
              },
            };
      return (await ctx.intercept?.(role, envelope)) ?? Response.json(envelope);
    },
  };
  const run = () =>
    runQueues(ctx, plan.groups, {
      keyFor: (l, i) => l + '-' + i,
      join(ctx, key, g, i) {
        const row = ctx.j.get(key);
        if (!row?.luna.receipt || !row?.meta.receipt) return false;
        joined.add(i);
        return true;
      },
    });
  const count = (r) => calls.filter((c) => c.role === r).length;
  return { ctx, calls, joined, run, count };
}
function recover(ctx) {
  const waits = [];
  let now = Date.now();
  ctx.now = () => now;
  ctx.recoverService = true;
  ctx.setTimer = (wake, delay) => setTimeout(() => {
    waits.push(delay);
    now += delay;
    wake();
  }, 5);
  return waits;
}

function enable(ctx) {
  ctx.autoCache = true;
  return recover(ctx);
}
function write(answer) { answer.usage.input_tokens_details.cache_write_tokens = 5000; }
function hit(answer) { answer.usage.input_tokens_details.cached_tokens = 5000; }
it('saves the miss and uses two untouched groups to prove reuse before resuming', async()=>{
  const {ctx, run, count, calls, joined}=await fixture({long:true,photos:50});
  const waits=enable(ctx);
  ctx.intercept=(role,a)=>{
    if(role==='luna' && count(role)===3) write(a);
    if(role==='luna' && count(role)>3) hit(a);
  };
  expect(await run()).toBeUndefined();
  expect(waits).toEqual([30000]);
  expect(joined.size).toBe(5);
  expect(count('luna')).toBe(5);
  expect(count('meta')).toBe(5);
  expect(new Set(calls.filter(c=>c.role==='luna').flatMap(c=>c.files)).size).toBe(50);
  expect(ctx.j.get('schedule').cache.luna).toMatchObject({used:1,phase:'resume'});
});
it('caps failed probes at three cycles across replays',async()=>{
  const {ctx,run,count}=await fixture({long:true,photos:100,budget:15});
  const waits=enable(ctx);
  ctx.intercept=(r,a)=>{if(r==='luna' && count(r)%2)write(a)};
  expect(await run()).toBe('cache');
  expect(waits).toEqual([30000,120000,600000]);
  expect(count('luna')).toBe(8);
  expect(ctx.j.get('schedule').cache.luna).toMatchObject({used:3,phase:'hold',reason:'exhausted'});
  ctx.j=await Journal.open(ctx.plan.root,ctx.id);
  ctx.lanes.luna=new Lane('luna',1);
  ctx.responseIds=new Set();
  expect(await run()).toBe('cache');
  expect(count('luna')).toBe(8);
});
it.each([2,3])('does not buy an unnecessary probe for %i groups',async(n)=>{
  const {ctx,run,count,joined}=await fixture({long:true,photos:10*n});
  const waits=enable(ctx);
  ctx.intercept=(r,a)=>{if(r==='luna' && count(r)===3)write(a)};
  expect(await run()).toBeUndefined();
  expect(count('luna')).toBe(n);
  expect(joined.size).toBe(n);
  expect(waits).toEqual(n===3?[30000]:[]);
});

import {execute} from '../src/pair/runner.js';
import {cacheRecovery, exposure} from '../src/pair/cacheRecovery.js';
import {cacheLine} from '../src/core/pairReadback.js';
import {parseShortcut} from '../src/core/pairShortcut.js';

it('replays the 196/216 stop, files 198 groups, preserves 18 peer votes, and reopens the journal',async()=>{
  vi.stubEnv('PHOTO_SELECT_PEOPLE_DIR',path.join(os.tmpdir(),'test-people-cache-'+process.pid));
  const {ctx,count,calls}=await fixture({long:true,photos:2160,sharedWorkers:32,per:8,budget:300});
  const {id,plan}=ctx;
  plan.pilot=[];
  Object.assign(plan.policy,{cacheRecovery:'auto',cachePolicy:exposure()});
  const root=path.join(base,'working'), signal=new AbortController();
  let now=Date.now(),release,drained,once=false;
  const wave=new Promise(r=>{release=r});
  const miss=new Promise(r=>{drained=r});
  ctx.intercept=async(r,a)=>{
    if(r!=='luna')return;
    const n=count(r);
    if(n>=189 && n<=196){
      if(n===196)release();
      await wave;
      if(n===189)return;
      await miss;
    }
    if(n===197)write(a);
    else if(n>1)hit(a);
    if(n===198)signal.abort();
  };
  const before = ctx.j.set.bind(ctx.j);
  ctx.j.set=(key,row)=>{
    before(key,row);
    if(key==='cache-window-1-luna' && row.phase==='drain')drained();
  };
  const env={key:'test',hostPressure:()=>null,workingRoot:root,validateOwnership:()=>{},
    signal:signal.signal,fetcher:ctx.fetcher,now:()=>now,
    setTimer:(wake,delay)=>setTimeout(()=>{
      if(count('meta')===216 && !once){
        once=true;
        now+=delay;
      }
      wake();
    },30)};
  const result=await execute({plan,digest:id},'resume',{},env,ctx.j);
  expect(result.state).toBe('paused');
  expect(once).toBe(true);
  expect(count('luna')).toBe(198);
  expect(count('meta')).toBe(216);
  expect(result.filedGroups).toBe(198);
  const j=await Journal.open(plan.root,id);
  expect(j.hash).toBe(ctx.j.hash);
  expect(j.get('schedule').cache.luna).toMatchObject({used:1,phase:'resume'});
  const rows=[...j.rows].filter(([k])=>/^1-\d+$/.test(k)).map(([,v])=>v);
  expect(rows.filter(x=>x.meta.receipt && !x.luna.receipt)).toHaveLength(18);
  expect(rows.every(x=>x.meta.attempts.length===1 && x.luna.attempts.length<=1)).toBe(true);
  for(const [sub,n] of [['_level-001',2160],['_keep',1980],['',180]])
    expect(fs.readdirSync(path.join(root,sub)).filter(f=>f.endsWith('.jpg'))).toHaveLength(n);
  expect(new Set(calls.filter(c=>c.role==='luna').flatMap(c=>c.files)).size).toBe(1980);
  vi.unstubAllEnvs();
},160000);

it('an interrupted seed cannot serve as a fresh live permit on restart',async()=>{
  const {ctx,run,count,joined}=await fixture({long:true,photos:60,budget:8});
  const waits=enable(ctx);
  const c=new AbortController();
  ctx.signal=c.signal;
  ctx.intercept=(r,a)=>{
    if(r!=='luna')return;
    if(count(r)===3){write(a); c.abort();}
    if(count(r)===4)write(a);
    if(count(r)>=5)hit(a);
  };
  expect(await run()).toBe('paused');
  expect(count('luna')).toBe(3);
  ctx.signal=new AbortController().signal;
  ctx.j=await Journal.open(ctx.plan.root,ctx.id);
  ctx.lanes={luna:new Lane('luna',1),meta:new Lane('meta',1)};
  ctx.responseIds=new Set();
  expect(await run()).toBeUndefined();
  expect(waits).toEqual([30000,120000]);
  expect(ctx.j.get('schedule').cache.luna).toMatchObject({used:2,phase:'resume'});
  expect(joined.size).toBe(6);
  expect(count('luna')).toBe(6);
});
it('charges no extra check when there is no usable meter',async()=>{
  const {ctx,run,count}=await fixture({long:true});
  const waits=enable(ctx);
  ctx.intercept=(r,a)=>{if(r==='luna')delete a.usage};
  expect(await run()).toBe('meter');
  expect(count('luna')).toBe(1);
  expect(waits).toEqual([]);
});
it('keeps the longer service delay after a failed seed and never trials a retry',async()=>{
  const {ctx,run,count}=await fixture({long:true,photos:60,budget:8});
  const waits=enable(ctx);
  ctx.intercept=(r,a)=>{
    if(r!=='luna')return;
    if(count(r)===3)return new Response(null,{status:503,headers:{'retry-after':'180'}});
    if(count(r)===4)write(a);
    if(count(r)>4)hit(a);
  };
  expect(await run()).toBe('held');
  expect(waits).toEqual([30000,180000]);
  expect(ctx.j.get('schedule').cache.luna).toMatchObject({used:2,phase:'resume'});
  expect(count('luna')).toBe(6);
});
it.each([0.9499,0.95])('requires an unrounded probe ratio, %f', value=>{
  let now=0;
  const j={rows:new Map(),get:()=>null,set:vi.fn(),used:{luna:{micros:0,requests:0},meta:{micros:0,requests:0}}};
  const ctx={j,level:4,pauses:{},plan:{policy:{caps:Object.fromEntries(['luna','meta','total'].map(r=>[r,{micros:1e7,requests:10}]))}}};
  const c=cacheRecovery(ctx,'luna',()=>now,()=>{});
  c.result({hash:'bad',phase:'reader',cache:{step:'ordinary',generation:0},cacheRatio:0},'4-0');
  c.tick(0,3,null,()=>{});
  now=30000;
  c.tick(0,3,null,()=>{});
  const slot={left:2,reserve:exposure().sendMicros,attempts:[]};
  const wire={reserveMicros:slot.reserve,cacheKey:'test'};
  for(const [key,phase] of [['4-1','seed'],['4-2','probe']]){
    const cache=c.intent(key,slot,wire,phase);
    const a={cache,hash:key,phase,rawHash:'raw',event:'verified',seedRatio:1,cacheRatio:value};
    c.sent(a,key);c.result(a,key);
  }
  expect(c.snapshot(1).phase).toBe(value===0.95?'resume':'drain');
  expect(cacheLine(c.snapshot(1))).toContain(value===0.95?'95%':'94.99%');
});
it.each(['expiry','clock','key'])('discards stale proof on %s without sending the probe',change=>{
  let time=0;
  const j={get:()=>null,set:vi.fn(),used:{luna:{micros:0,requests:0},meta:{micros:0,requests:0}}};
  const ctx={j,level:1,pauses:{},plan:{policy:{caps:Object.fromEntries(['luna','meta','total'].map(r=>[r,{micros:1e7,requests:10}]))}}};
  const c=cacheRecovery(ctx,'luna',()=>time,()=>{});
  c.result({hash:'a',phase:'reader',cache:{step:'ordinary',generation:0},cacheRatio:0},'1-0');
  c.tick(0,4,null,()=>{});
  time=30000;
  c.tick(0,4,null,()=>{});
  const s={left:2,reserve:exposure().sendMicros,attempts:[]}, w={reserveMicros:s.reserve,cacheKey:'k'};
  const a={hash:'b',cache:c.intent('1-1',s,w,'seed'),event:'verified',rawHash:'r',phase:'seed',seedRatio:1};
  c.sent(a,'1-1'); c.result(a,'1-1');
  if(change==='expiry')time+=1800000;
  if(change==='clock')time--;
  if(change==='key')w.cacheKey='z';
  expect(c.intent('1-2',s,w,'probe')).toBe(false);
  expect(c.snapshot(3)).toMatchObject({used:1,phase:'drain'});
});
it('does not infer cache approval from other flags',()=>{
  const args=['--dir','/input','--model','gpt-6-luna','--reasoning-effort','max','--second-model','muse-ember-1.1',
    '--second-reasoning-effort','xhigh','--selection','union','--workers','10','--budget-usd','1500','--context','/text','--level-recovery','auto'];
  expect(parseShortcut(args).cacheRecovery).toBeUndefined();
  expect(parseShortcut([...args,'--cache-recovery','auto']).cacheRecovery).toBe('auto');
  expect(()=>parseShortcut([...args,'--cache-recovery','auto','--schedule','fixed'])).toThrow();
});

it('drains concurrent misses and a late hit once with a 2,000-slot pool',async()=>{
  const {ctx,run,calls,count,joined}=await fixture({long:true,photos:140,budget:16,sharedWorkers:2000,per:2000});
  const waits=enable(ctx), transitions=[];
  let release, close;
  const wave=new Promise(done=>{release=done});
  const closed=new Promise(done=>{close=done});
  const set=ctx.j.set.bind(ctx.j);
  ctx.j.set=(key,row)=>{
    set(key,row);
    if(key==='cache-window-1-luna'){
      transitions.push(row.phase);
      if(row.phase==='drain')close();
    }
  };
  ctx.intercept=async(r,a)=>{
    if(r!=='luna')return;
    const n=count(r);
    if(n>=5 && n<=7){
      if(n===7)release();
      await wave;
      if(n===5)return;
      await closed;
      if(n===6)return;
    }
    const step=ctx.j.get('cache-window-1-luna');
    if(step?.phase==='seed')write(a);
    else if(n>1)hit(a);
  };
  expect(await run()).toBeUndefined();
  expect(waits).toEqual([30000]);
  for(const phase of ['drain','wait','resume'])expect(transitions.filter(x=>x===phase)).toHaveLength(1);
  expect(joined.size).toBe(14);
  for(const role of ['luna','meta']){
    expect(count(role)).toBe(14);
    expect(new Set(calls.filter(c=>c.role===role).flatMap(c=>c.files)).size).toBe(140);
  }
  expect(ctx.j.get('schedule').cache.luna).toMatchObject({used:1,phase:'resume'});
});
it('leaves an unfunded seed unsent and preserves the two paid votes',async()=>{
  const {ctx,run,count}=await fixture({long:true,photos:40});
  enable(ctx);
  ctx.plan.policy.caps.total.requests=6;
  expect(await run()).toBe('cache');
  expect(count('luna')).toBe(2);
  expect(ctx.j.get('schedule').cache.luna).toMatchObject({phase:'hold',used:0});
  expect(ctx.j.used.luna.requests+ctx.j.used.meta.requests).toBeLessThanOrEqual(6);
});
