import { afterEach, expect, test } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { digest } from '../src/core/anthropic.js';

const roots = [];
afterEach(() => { for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
function fixture() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'finder-reader-')));
  roots.push(root);
  const items = ['a', 'b', 'c', 'd'].map(id => ({ id, filename: id+'.jpg', people: [] }));
  const ids = items.map(x=>x.id), roster = ['Reader'];
  const plan = { root, groups:[{ids, roster}], policy:{seed:'seed',curators:roster}, inv:{level:1,items} };
  const id = digest(plan);
  function save(file, obj) {
    const name = path.join(root,file);
    fs.mkdirSync(path.dirname(name),{recursive:true,mode:0o700});
    fs.writeFileSync(name,JSON.stringify(obj),{mode:0o600});
  }
  save('plan.json',{plan,digest:id});
  save('level-001/order.json',{id,level:1,previous:null,groups:plan.groups});
  fs.mkdirSync(path.join(root,'level-001/votes'),{mode:0o700});
  const log=path.join(root,'events.ndjson');
  let hash=id;
  function add(key, row) {
    hash=digest([hash,key,row]);
    fs.appendFileSync(log,JSON.stringify([key,row,hash])+'\n',{mode:0o600});
    save('tip.json',{hash,bytes:fs.statSync(log).size});
  }
  add('status',{level:1,photos:4,groups:1,state:'started'});
  const lane=(kept)=>({
    receipt:{hash:digest(kept),rawHash:digest('raw'+kept),requestHash:digest('req'+kept)},
    decisions:items.map(({id,filename})=>({filename,decision:kept.includes(id)?'keep':'aside'}))
  });
  const luna=lane('ab'), meta=lane('ac');
  const joined={plan:id,level:1,index:0,buckets:{both:['a'],luna:['b'],meta:['c'],neither:['d']},luna:luna.receipt,meta:meta.receipt};
  function join() {
    add('1-0',{luna,meta,joined});
    save('level-001/votes/0.json',joined);
  }
  function seal() {
    join();
    const proof={level:1,photos:4,groups:[{ids}]};
    save('level-001/luna.json',{...proof,digest:digest(proof)});
    const record={plan:id,previous:null,level:1,keep:['a','b','c'],aside:['d'],votes:[digest(joined)],luna:digest(proof)};
    save('level-001/seal.json',{...record,digest:digest(record)});
    return digest(record);
  }
  return {root,items,id,log,save,add,joined,luna,meta,join,seal,roster};
}
const reader = async root => (await import('../src/finder/reader.js')).openReader(root);

test('publishes only paired votes, including disagreements, once the vote file arrives',async()=>{
  const f=fixture(), r=await reader(f.root);
  f.add('1-0',{luna:f.luna,meta:{held:'uncertain'}});
  expect((await r.read()).levels[0].groups).toEqual([]);
  f.add('1-0',{luna:f.luna,meta:f.meta,joined:f.joined});
  expect((await r.read()).levels[0].groups).toEqual([]);
  f.save('level-001/votes/0.json',f.joined);
  fs.appendFileSync(f.log,'["not yet committed');
  const cut=(await r.read()).levels[0];
  expect(cut.groups).toEqual([{index:0,keep:f.items.slice(0,3),aside:[f.items[3]]}]);
  expect(cut.seal).toBeNull();
});
test('rejects two matching copies of a vote that misrepresent a decision',async()=>{
  const f=fixture(); f.luna.decisions[1].decision='aside'; f.join();
  await expect((await reader(f.root)).read()).rejects.toThrow(/vote/i);
});
test('holds if a tail event breaks the bound journal prefix',async()=>{
  const f=fixture(),r=await reader(f.root); await r.read();
  fs.appendFileSync(f.log,'["status",{},"forged"]\n');
  f.save('tip.json',{hash:'forged',bytes:fs.statSync(f.log).size});
  await expect(r.read()).rejects.toThrow(/journal/i);
});
test('admits the exact parent keep set for the second level and checks the seal link on restart',async()=>{
  const f=fixture(), previous=f.seal();
  const ids=['a','b','c'].sort((a,b)=>digest(['seed',2,a])<digest(['seed',2,b])?-1:1);
  const order={id:f.id,level:2,previous,groups:[{ids,roster:f.roster}]};
  f.save('level-002/order.json',order); f.add('status',{level:2,state:'started',photos:3,groups:1});
  const {levels}=await (await reader(f.root)).read();
  expect(levels[0].seal).toBe(previous);
  expect(levels[1].input).toEqual(f.items.slice(0,3));
  f.save('level-002/order.json',{...order,previous:null});
  await expect((await reader(f.root)).read()).rejects.toThrow(/order/i);
  f.save('level-002/order.json',{...order,groups:[{ids:['d','a','b'],roster:f.roster}]});
  await expect((await reader(f.root)).read()).rejects.toThrow(/order/i);
});
test('keeps an earlier observation stable as new votes arrive',async()=>{
  const f=fixture(), r=await reader(f.root);
  const before=await r.read();
  f.join();
  expect((await r.read()).levels[0].groups).toHaveLength(1);
  expect(before.levels[0].groups).toEqual([]);
});
test('rejects a joined vote attached to an explicit image hold',async()=>{
  const f=fixture();
  f.add('group-check-0',{rows:[{index:0,pair:null,hold:{group:1,ids:['a','b','c','d']}}]});
  f.join();
  await expect((await reader(f.root)).read()).rejects.toThrow(/held/i);
});
test('detects a swapped vote file before handing the keep set to another level', async()=>{
  const f=fixture(); f.seal();
  f.save('level-001/votes/0.json',{...f.joined,index:17});
  await expect((await reader(f.root)).read()).rejects.toThrow(/vote/i);
});
