import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, stat, readFile, writeFile, rm, symlink, readdir, chmod, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ensurePeopleSnapshot, readPeopleSnapshot } from '../src/peopleSnapshot.js';

const A = 'a'.repeat(64), B = 'b'.repeat(64);
const files = n => Array.from({length:n}, (_, i) => '/input/' + i + '.jpg');
const identify = file => createHash('sha256').update(path.basename(file)).digest('hex');
const page = (filenames, corpusSha256 = A) => ({
  meta:{ schemaVersion:1, corpusSha256, sourceCount:1, sourceFreshness:'unknown' },
  data:filenames.map(filename => ({filename, resolvedFilename:filename, status:'exact', people:['Synthetic']}))
});
const body = options => JSON.parse(options.body);
const response = data => Response.json(data);
const ok = async (_, options) => response(page(body(options).filenames));
let temp, dir, run;
beforeEach(async () => {
  temp = await mkdtemp(path.join(os.tmpdir(), 'people-snap-'));
  dir = path.join(temp, 'private');
  run = (opts={}) => ensurePeopleSnapshot({
    dir, files:files(2), apiBase:'http://example.invalid', identify, fetchImpl:ok, maxRetries:0, ...opts
  });
});
afterEach(async () => rm(temp, {recursive:true, force:true}));

it('preserves exact filenames, raw evidence, sanitized tags, aliases and confirmed empties privately', async () => {
  const original=' e\u0301.jpg ';
  const fetchImpl = vi.fn(async (url, options) => {
    expect(url).toBe('http://example.invalid/api/photos/by-filenames/persons');
    expect(body(options)).toEqual({filenames:['é.jpg','b.jpg'],refresh:'verify'});
    const data = page(body(options).filenames);
    Object.assign(data.data[0], {status:'alias', resolvedFilename:'c.jpg', people:['A',' A ','Unknown']});
    data.data[1].people=[];
    return response(data);
  });
  const snap = await run({files:[original,'b.jpg'], fetchImpl});
  expect(snap.get(original)).toEqual({filename:original,resolvedFilename:'c.jpg',status:'alias',
    people:['A'],rawPeople:['A',' A ','Unknown'],identity:identify(original)});
  expect(snap.get('b.jpg').people).toEqual([]);
  expect([...snap.names()]).toEqual([original,'b.jpg']);
  expect(() => snap.get('é.jpg')).toThrow();
  expect(() => snap.get(original).people.push('B')).toThrow();
  expect((await stat(dir)).mode & 0o777).toBe(0o700);
  for (const file of await readdir(dir)) expect((await stat(path.join(dir,file))).mode & 0o077).toBe(0);
  expect((await readPeopleSnapshot(snap.path)).digest).toBe(snap.digest);
});

it('reopens a verified subset and an empty later level offline while holding mismatches', async () => {
  const snap = await run();
  const fetchImpl = vi.fn();
  for (const subset of [[], ['/later/1.jpg'],files(2).reverse()]) {
    const resumed = await run({files:subset,fetchImpl});
    expect(resumed).toMatchObject({reused:true,count:2,digest:snap.digest});
    expect(resumed.get('0.jpg').people).toEqual(['Synthetic']);
  }
  for (const changes of [{identify:()=>B},{files:files(3)},{policy:'new'},{files:files(1),force:true}]) {
    await expect(run({...changes,fetchImpl})).rejects.toMatchObject({code:'PEOPLE_SNAPSHOT_HELD'});
  }
  expect(fetchImpl).not.toHaveBeenCalled();
});

it('requires honest identities and refuses path or normalized-key collisions before requesting', async () => {
  const fetchImpl=vi.fn();
  for (const opts of [{files:['a.jpg','A.PNG']},{files:['a.jpg','a.jpg']},{files:['a\\b.jpg']},
    {files:['e\u0301.jpg','é.jpg']},{identify:()=>null},{identify:()=>'bad'}]) {
    await expect(run({...opts,fetchImpl})).rejects.toMatchObject({code:'PEOPLE_SNAPSHOT_HELD'});
  }
  expect(fetchImpl).not.toHaveBeenCalled();
});

it('pins 500-name pages and discards every staged row on generation conflict or transport error', async () => {
  const attempts=[], waits=[], telemetry=[];
  const fetchImpl = vi.fn(async (_,opts) => {
    const q=body(opts);
    attempts.push([q.filenames.length,q.refresh,q.expectedCorpusSha256]);
    switch (attempts.length) {
      case 1: throw new Error('private network details');
      case 2: return new Response(null,{status:429,headers:{'retry-after':'120'}});
      case 3: return new Response(null,{status:503});
      case 5: return new Response(null,{status:409});
      case 7: return response(page(q.filenames,B));
      default: return response(page(q.filenames,attempts.length>=8 ? B : A));
    }
  });
  const snap=await run({files:files(501),fetchImpl,maxRetries:5,
    sleep:async ms=>waits.push(ms),onProgress:event=>telemetry.push(event)});
  expect(snap.corpusSha256).toBe(B);
  expect(waits).toHaveLength(5);
  expect(waits[1]).toBeGreaterThanOrEqual(120000);
  expect(attempts.slice(-2)).toEqual([[500,'verify',undefined],[1,'snapshot',B]]);
  expect(attempts[4]).toEqual([1,'snapshot',A]);
  expect(JSON.stringify(telemetry)).not.toMatch(/private network|Synthetic|\.jpg/);
  expect(telemetry.some(e=>e.stage==='waiting')).toBe(true);
});

it('aggregates every unresolved filename across pages in a private report', async () => {
  const error = await run({files:files(501),fetchImpl:async (_,opts)=>{
    const q=body(opts), d=page(q.filenames);
    Object.assign(d.data[0],{status:q.refresh==='verify'?'ambiguous':'missing',people:[],resolvedFilename:null});
    return response(d);
  }}).catch(e=>e);
  expect(error.code).toBe('PEOPLE_SNAPSHOT_HELD');
  expect(error.message).not.toContain('0.jpg');
  const report=JSON.parse(await readFile(error.reportPath));
  expect(report.issues).toEqual([{filename:'0.jpg',status:'ambiguous'},{filename:'500.jpg',status:'missing'}]);
  expect(await readdir(dir)).not.toContain('current');
});

it('never converts malformed or unsupported replies to empty lists', async () => {
  for (const corrupt of [
    d=>d.data.reverse(), d=>d.data.pop(), d=>d.data.push(d.data[0]), d=>d.data[1]=d.data[0],
    d=>d.data[0].resolvedFilename=' ', d=>d.data[0].status='other', d=>d.data[0].people=[''],
    d=>d.data[0].people=null, d=>d.meta.schemaVersion=2, d=>d.meta.sourceCount=0, d=>d.meta.corpusSha256='bad'
  ]) {
    const d=page(['0.jpg','1.jpg']); corrupt(d);
    await expect(run({fetchImpl:async()=>response(d)})).rejects.toMatchObject({code:'PEOPLE_SNAPSHOT_HELD'});
  }
  for(const status of [400,404,405]) {
    await expect(run({fetchImpl:async()=>new Response(null,{status})})).rejects.toMatchObject({code:'PEOPLE_SNAPSHOT_HELD'});
  }
  expect(await readdir(dir)).not.toContain('current');
});

it('aborts reconnect and releases the lock without publishing a partial snapshot', async () => {
  const controller=new AbortController();
  await expect(run({signal:controller.signal,maxRetries:2,fetchImpl:async()=>new Response(null,{status:503}),
    onProgress:e=>{if(e.stage==='waiting')controller.abort();}})).rejects.toMatchObject({name:'AbortError'});
  expect(await readdir(dir)).not.toContain('current');
  expect((await run()).count).toBe(2);
});

it('preserves previous editions and keeps a failed refresh from replacing the current pointer', async () => {
  const snap = await run();
  await expect(run({force:true,fetchImpl:async()=>new Response(null,{status:503})})).rejects.toThrow();
  expect((await run()).digest).toBe(snap.digest);
  const other=await run({force:true,fetchImpl:async(_,opts)=>{
    const q=body(opts);
    expect(q.refresh).toBe('force');
    return response(page(q.filenames,B));
  }});
  expect(other.digest).not.toBe(snap.digest);
  expect((await readPeopleSnapshot(snap.path)).corpusSha256).toBe(A);
  expect((await run()).digest).toBe(other.digest);
});

it.each(['corrupt','missing','unsafe','symlink','missingPointer'])('holds %s evidence without refetching',async kind=>{
  const snap=await run(), fetchImpl=vi.fn(), pointer=path.join(dir,'current');
  if(kind==='corrupt') await writeFile(snap.path,'{}');
  if(kind==='missing') await unlink(snap.path);
  if(kind==='unsafe') await chmod(snap.path,0o644);
  if(kind==='symlink'){await unlink(pointer);await symlink(snap.path,pointer);}
  if(kind==='missingPointer') await unlink(pointer);
  await expect(run({fetchImpl,force:true})).rejects.toMatchObject({code:'PEOPLE_SNAPSHOT_HELD'});
  expect(fetchImpl).not.toHaveBeenCalled();
});

it('resumes a fully flushed first edition interrupted before pointer publication', async () => {
  const first=await run(), fetchImpl=vi.fn();
  await writeFile(path.join(dir,'pending'),first.digest,{mode:0o600});
  await unlink(path.join(dir,'current'));
  await writeFile(path.join(dir,'partial.tmp'),'uncommitted',{mode:0o600});
  expect((await run({fetchImpl})).digest).toBe(first.digest);
  expect((await readdir(dir))).toContain('current');
  expect(fetchImpl).not.toHaveBeenCalled();
});

it('rejects simultaneous writers and releases the OS lock after an interrupted acquisition', async () => {
  let entered, proceed;
  const started=new Promise(done=>{entered=done;});
  const latch=new Promise(done=>{proceed=done;});
  const pending=run({fetchImpl:async(...args)=>{entered();await latch;return ok(...args);}});
  await started;
  try { await expect(run()).rejects.toMatchObject({code:'PEOPLE_SNAPSHOT_HELD'}); }
  finally { proceed(); await pending; }
  expect((await run()).reused).toBe(true);
});

it('keeps caller-owned identity objects independent and verifies JSON round trips', async () => {
  const identity={sha256:A,id:7};
  const first=await run({files:files(1),identify:()=>identity});
  identity.id=8;
  expect(first.get('0.jpg').identity.id).toBe(7);
  await expect(run({files:files(1),identify:()=>identity})).rejects.toMatchObject({code:'PEOPLE_SNAPSHOT_HELD'});
});

it('holds a malformed base URL instead of backing off forever',async()=>{
  const fetchImpl=vi.fn();
  await expect(run({apiBase:'bad',fetchImpl})).rejects.toMatchObject({code:'PEOPLE_SNAPSHOT_HELD'});
  expect(fetchImpl).not.toHaveBeenCalled();
});

it('distinguishes a stale correction overlay from a transient server outage',async()=>{
  const fetchImpl=vi.fn(async()=>Response.json({errors:[{code:'PEOPLE_SYNC_STALE',detail:'Private label'}]},{status:503}));
  const sleep=vi.fn();
  await expect(run({fetchImpl,sleep,maxRetries:1})).rejects.toThrow(/PEOPLE_SYNC_STALE.+Photo Filter/);
  expect(sleep).not.toHaveBeenCalled();
});
