import { test, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { digest } from '../src/core/anthropic.js';
import { openTree } from '../src/finder/tree.js';

const roots = [];
afterEach(() => { for (const p of roots.splice(0)) fs.rmSync(p, { recursive:true, force:true }); });

function fixture() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pair-finder-')));
  roots.push(root);
  const sourceDir = path.join(root,'original'), output = path.join(root,'selection');
  fs.mkdirSync(sourceDir);
  const items = ['1.jpg','2.jpg','3.jpg','4.jpg'].map(filename => {
    const file = path.join(sourceDir,filename);
    fs.writeFileSync(file, 'photo ' + filename);
    const s = fs.statSync(file,{bigint:true});
    return { filename, id:digest(filename), path:file, hash:digest('photo '+filename),
      stamp:[s.dev,s.ino,s.size,s.ctimeNs,s.mtimeNs].join(':') };
  });
  const opts = { id: digest('plan'), plan:{ root:path.join(root,'workspace'),
    inv:{ sourceDir, dir:sourceDir, archiveDir:sourceDir, level:1, items },policy:{ reserveBytes:0 } }, output, copy:true };
  const level = { level:1,input:items, groups:[{index:0,keep:items.slice(0,2),aside:items.slice(2,3)}],seal:null };
  return {opts,level,items,out:(...a)=>path.join(output,...a)};
}

test('a partial round exposes only joined images and resumes without rewriting existing copies',async()=>{
  const {opts,level,items,out}=fixture();
  const tree=await openTree(opts);
  try {
    await tree.sync([level]);
    expect(fs.readdirSync(out('_keep')).sort()).toEqual(['1.jpg','2.jpg']);
    expect(fs.readdirSync(out('_aside'))).toEqual(['3.jpg']);
    expect(fs.readdirSync(out('_level-001')).sort()).toEqual(['1.jpg','2.jpg','3.jpg']);
    await expect(openTree(opts)).rejects.toThrow();
  } finally { await tree.close() }
  const original=fs.statSync(out('_keep','1.jpg')).ino;
  expect(original).not.toBe(fs.statSync(items[0].path).ino);
  fs.unlinkSync(out('_keep','2.jpg'));
  const restart=await openTree(opts);
  try{
    await restart.sync([level]);
    expect(fs.statSync(out('_keep','1.jpg')).ino).toBe(original);
    expect(fs.readFileSync(out('_keep','2.jpg'),'utf8')).toBe('photo 2.jpg');
    fs.writeFileSync(out('_keep','1.jpg'),'changed');
    await expect(restart.sync([level],{verify:true})).rejects.toThrow();
    expect(fs.readFileSync(items[0].path,'utf8')).toBe('photo 1.jpg');
    expect(fs.readFileSync(out('_keep','1.jpg'),'utf8')).toBe('changed');
  } finally { await restart.close() }
});

test('second cut uses the closed parent keep and preserves both prior buckets',async()=>{
  const {opts,level,items,out}=fixture();
  const tree=await openTree(opts);
  const second={level:2,input:items.slice(0,2),groups:[{index:0,keep:items.slice(0,1),aside:items.slice(1,2)}],seal:digest('second')};
  try {
    await expect(tree.sync([level,second])).rejects.toThrow();
    level.seal=digest('first');level.groups.push({index:1,keep:[],aside:[items[3]]});
    await tree.sync([level,second]);
    expect(fs.readdirSync(out('_keep','_level-002')).sort()).toEqual(['1.jpg','2.jpg']);
    expect(fs.readdirSync(out('_keep','_keep'))).toEqual(['1.jpg']);
    expect(fs.readdirSync(out('_keep','_aside'))).toEqual(['2.jpg']);
    expect(fs.readFileSync(out('_keep','2.jpg'),'utf8')).toBe('photo 2.jpg');
    expect(fs.statSync(out('_keep','2.jpg')).ino).not.toBe(fs.statSync(out('_keep','_aside','2.jpg')).ino);
    fs.writeFileSync(out('_keep','_keep','extra.jpg'),'unrelated');
    await expect(tree.sync([level,second],{verify:true})).rejects.toThrow();
  } finally { await tree.close() }
});

test('refuses unrelated folders, source nesting, redirected output and another project',async()=>{
  const {opts,level,out}=fixture();
  await expect(openTree({...opts,output:path.join(opts.plan.inv.sourceDir,'_keep')})).rejects.toThrow();
  fs.mkdirSync(out());
  await expect(openTree(opts)).rejects.toThrow();
  fs.rmdirSync(out());
  const tree=await openTree(opts);
  try {
    fs.symlinkSync(opts.plan.inv.sourceDir,out('_keep'));
    await expect(tree.sync([level])).rejects.toThrow();
  } finally { await tree.close() }
  await expect(openTree({...opts,id:digest('other')})).rejects.toThrow();
});

test('source drift and exhausted space hold before publishing',async()=>{
  const {opts,level,items,out}=fixture();
  const t=await openTree(opts);
  try {
    fs.appendFileSync(items[0].path,'different');
    await expect(t.sync([level])).rejects.toThrow();
    expect(fs.existsSync(out('_keep','1.jpg'))).toBe(false);
  } finally { await t.close() }
  const second=fixture();
  second.opts.plan.policy.reserveBytes=Number.MAX_SAFE_INTEGER;
  const full=await openTree(second.opts);
  try {await expect(full.sync([second.level])).rejects.toThrow()} finally { await full.close() }
});

test.runIf(process.platform==='darwin')('native APFS output has independent content and inodes',async()=>{
  const {opts,level,items,out}=fixture();
  const tree=await openTree({...opts,copy:false});
  try {
    const result=await tree.sync([level]);
    expect(result.cloned).toBe(6);
    const a=out('_level-001','1.jpg'),k=out('_keep','1.jpg');
    expect(new Set([a,k,items[0].path].map(f=>fs.statSync(f).ino)).size).toBe(3);
    fs.writeFileSync(k,'local experiment');
    expect(fs.readFileSync(a,'utf8')).toBe('photo 1.jpg');
    expect(fs.readFileSync(items[0].path,'utf8')).toBe('photo 1.jpg');
  } finally { await tree.close() }
});

test('the shell routes Finder directly to the local reader and refuses unknown payment flags',async()=>{
  const {spawnSync}=await import('node:child_process');
  const run=(...args)=>spawnSync('./photo-select-here.sh',['pair','finder',...args],
    {encoding:'utf8',env:{PATH:process.env.PATH,HOME:'/nonexistent',NVM_DIR:'/nonexistent'}});
  expect(run('--help').stdout).toContain('pair finder --workspace');
  expect(run('--allow-repair').status).not.toBe(0);
});

test('the real CLI backfills from an immutable vote, never opens a paid route and leaves the journal alone',async()=>{
  const {spawnSync}=await import('node:child_process');
  const {opts,items,out}=fixture(), workspace=opts.plan.root;
  const record=(name,value)=>{
    const file=path.join(workspace,name);
    fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
    fs.writeFileSync(file,JSON.stringify(value),{mode:0o600});
  };
  const groups=[{ids:items.map(x=>x.id),roster:['Reader']}];
  const plan={...opts.plan,groups,version:2},id=digest(plan);
  record('plan.json',{plan,digest:id});
  record('level-001/order.json',{id,level:1,previous:null,groups});
  const lane=n=>({receipt:{hash:digest('attempt'+n),rawHash:digest('raw'+n),requestHash:digest('request'+n)},
    decisions:items.map(({filename},i)=>({filename,decision:i===0||i===n?'keep':'aside'}))});
  const luna=lane(1),meta=lane(2);
  const [a,b,c,d]=groups[0].ids;
  const joined={plan:id,level:1,index:0,buckets:{both:[a],luna:[b],meta:[c],neither:[d]},luna:luna.receipt,meta:meta.receipt};
  record('level-001/votes/0.json',joined);
  let hash=id;
  const log=[['status',{level:1,groups:1,photos:4,state:'started'}],['1-0',{luna,meta,joined}]]
    .map(([k,v])=>JSON.stringify([k,v,hash=digest([hash,k,v])])+'\n').join('');
  const events=path.join(workspace,'events.ndjson');
  fs.writeFileSync(events,log,{mode:0o600});
  record('tip.json',{bytes:Buffer.byteLength(log),hash});
  const run=()=>spawnSync(process.execPath,['scripts/pair-finder.mjs','--workspace',workspace,'--output',out(),'--copy'],
    {env:{PATH:process.env.PATH},encoding:'utf8'});
  const first=run();
  expect(first.status,first.stderr).toBe(0);
  expect(fs.readdirSync(out('_keep')).sort()).toEqual(['1.jpg','2.jpg','3.jpg']);
  expect(fs.readdirSync(out('_aside'))).toEqual(['4.jpg']);
  expect(fs.readFileSync(out('Selection progress.txt'),'utf8')).toContain('3 keep');
  const second=run();
  expect(second.status,second.stderr).toBe(0);
  expect(second.stdout).toContain('new copies 0');
  expect(fs.readFileSync(events,'utf8')).toBe(log);
});

test('closing a descendant rechecks previous keeps even during the normal audit interval',async()=>{
  const {opts,level,items,out}=fixture();
  const tree=await openTree(opts);
  level.groups.push({index:1,keep:[],aside:[items[3]]});
  level.seal=digest('first');
  const child={level:2,input:items.slice(0,2),groups:[{index:0,keep:items.slice(0,1),aside:items.slice(1,2)}],seal:null};
  try {
    await tree.sync([level,child]);
    fs.writeFileSync(out('_keep','extra.jpg'),'unexpected');
    child.seal=digest('next');
    await expect(tree.sync([level,child])).rejects.toThrow();
  } finally {await tree.close()}
});
test('a full audit detects changes to originals even after output exists',async()=>{
  const {opts,level,items}=fixture();
  const tree=await openTree(opts);
  try {
    await tree.sync([level]);
    fs.appendFileSync(items[0].path,'changed');
    await expect(tree.sync([level],{verify:true})).rejects.toThrow();
  } finally {await tree.close()}
});
