// Run in its own process. Both checkouts must be trusted and have dependencies.
// The only listener is ephemeral loopback. Fake Photos rows, no image bytes.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {hash} from '../src/core/peopleSnapshot.js';
import {ensurePeopleSnapshot} from '../src/peopleSnapshot.js';

const checkout=process.argv[2];
assert(checkout,'Supply the path to a trusted Photo Filter checkout.');
const backend=file=>import(pathToFileURL(path.resolve(checkout,'backend',file)).href);
const root=await mkdtemp(path.join(os.tmpdir(),'photo-interop-'));
let server;
try {
  Object.assign(process.env,{PF_ENV_FILE:path.join(root,'empty.env'),
    PF_LOCAL_ROOT:path.join(root,'fixture'),PF_PEOPLE_METADATA_ROOT:path.join(root,'fixture'),
    PF_EXPORT_ROOT:path.join(root,'export'),PF_LIBRARY_ROOT:path.join(root,'library')});
  for(const d of ['fixture/albums/first','fixture/albums/second','export','library'])
    await mkdir(path.join(root,d),{recursive:true,mode:0o700});
  const files=Array.from({length:501},(_,i)=>i===0?'Cafe\u0301.jpg':'frame-'+i+'.jpg');
  const rows=files.map((f,i)=>({
    uuid:'a1234567-89ab-cdef-0123-'+String(i).padStart(12,'0'),
    original_filename:f.normalize('NFC'),file_basename:f.normalize('NFC'),
    persons:i===0||i===500?['Test guest']:[]
  }));
  const db=path.join(root,'fixture/albums/first/photos.json');
  const copy=path.join(root,'fixture/albums/second/photos.json');
  await writeFile(db,JSON.stringify(rows));
  await writeFile(copy,JSON.stringify(rows.slice(-1)));
  const {app}=await backend('app.js');
  const {syncPeople}=await backend('scripts/sync-people.mjs');
  server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  const pages=[];
  const opts={dir:path.join(root,'selection'),files,identify:hash,policy:'passthrough',maxRetries:0,
    apiBase:'http://127.0.0.1:'+server.address().port,
    fetchImpl:(url,o)=>{
      const q=JSON.parse(o.body);
      pages.push([q.refresh,q.filenames.length]);
      return fetch(url,o);
    }};
  const first=await ensurePeopleSnapshot(opts);
  assert.equal(first.count,501);
  assert.deepEqual(first.get(files[0]).people,['Test guest']);
  assert.deepEqual(first.get(files[1]).people,[]);
  assert.deepEqual(first.get(files[500]).people,['Test guest']);
  const readLibrary=async ids=>{
    assert.deepEqual(ids,rows.map(r=>r.uuid));
    return {librarySha256:'a'.repeat(64),rows:rows.map((r,i)=>[r.uuid,r.original_filename,i===500?[]:r.persons])};
  };
  const plan=await syncPeople({readLibrary});
  assert.equal(plan.changedAssets,1);
  assert.equal(plan.changedRows,2);
  assert.equal(plan.retractions,1);
  assert.equal((await syncPeople({readLibrary,apply:plan.planSha256})).published,true);
  const next=await ensurePeopleSnapshot({...opts,dir:path.join(root,'later')});
  assert.notEqual(first.corpusSha256,next.corpusSha256);
  assert.deepEqual(next.get(files[500]).people,[]);
  assert.deepEqual(next.get(files[0]).people,['Test guest']);
  assert.equal(await readFile(db,'utf8'),JSON.stringify(rows));
  assert.equal(await readFile(copy,'utf8'),JSON.stringify(rows.slice(-1)));
  await new Promise(done=>server.close(done));
  const resumed=await ensurePeopleSnapshot({...opts,files:files.slice(-1)});
  assert.equal(resumed.digest,first.digest);
  assert.deepEqual(resumed.get(files[500]).people,['Test guest']);
  assert.deepEqual(pages,[['verify',500],['snapshot',1],['verify',500],['snapshot',1]]);
  console.log('PASS · 501 synthetic photos · 2 albums · 1 withdrawal · 4 HTTP pages · original resumed offline');
} finally {
  if(server?.listening) await new Promise(done=>server.close(done));
  await rm(root,{recursive:true,force:true});
}
