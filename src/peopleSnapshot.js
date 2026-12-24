// Selection-wide people evidence. No provider or archive writes here.
import path from 'node:path';
import { constants as C } from 'node:fs';
import { lstat, mkdir, open, readdir, rename } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { lock, publishNew } from './storage/native.js';
import { assertDistinct, assertIdentity, hash, held, isDigest, parsePage,
  snapshotView, wireName } from './core/peopleSnapshot.js';

function checkPrivate(stat, directory=false) {
  if (!(directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1) ||
      (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077))))
    throw held('People snapshot storage must be private to its owner.');
}

async function readPrivate(file) {
  const handle = await open(file, C.O_RDONLY | C.O_NOFOLLOW | C.O_NONBLOCK);
  try {
    checkPrivate(await handle.stat());
    return await handle.readFile();
  } finally { await handle.close(); }
}

async function publish(file, bytes, replace=false) {
  const dir = path.dirname(file), temp = path.join(dir, randomUUID()+'.tmp');
  const h = await open(temp,'wx',0o600);
  try { await h.writeFile(bytes); await h.sync(); }
  finally { await h.close(); }
  if (replace) await rename(temp,file);
  else await publishNew(temp,file);
  await syncDir(dir);
}

async function syncDir(dir) {
  if (process.platform === 'win32') return;
  const directory = await open(dir,'r');
  try { await directory.sync(); }
  finally { await directory.close(); }
}

export async function readPeopleSnapshot(file) {
  try {
    checkPrivate(await lstat(path.dirname(file)),true);
    const digest = path.basename(file,'.json');
    const bytes = await readPrivate(file);
    if (!isDigest(digest) || hash(bytes) !== digest) throw held('People snapshot digest mismatch.');
    return snapshotView(JSON.parse(bytes), {path:file, digest, reused:true});
  } catch (error) {
    if (error.code === 'PEOPLE_SNAPSHOT_HELD') throw error;
    throw held('Cannot read a verified people snapshot.');
  }
}

async function finishInitial(dir) {
  await rename(path.join(dir,'pending'),path.join(dir,'current'));
  await syncDir(dir);
}

async function current(dir) {
  let pin;
  try { pin = (await readPrivate(path.join(dir,'current'))).toString(); }
  catch (error) {
    if (error.code !== 'ENOENT') throw held('Unreadable people snapshot pointer.');
    // A crash after the first edition was flushed, just before the pointer
    // rename, leaves exactly one edition and its matching pending pin.
    const names = await readdir(dir);
    const editions = names.filter(f=>isDigest(path.basename(f,'.json')));
    if (!editions.length) {
      if (names.includes('groups') && (await readdir(path.join(dir,'groups'))).length)
        throw held('Restore the original people snapshot for existing group receipts.');
      return null;
    }
    if (editions.length !== 1 || !names.includes('pending'))
      throw held('Missing people snapshot pointer.');
    const pending = (await readPrivate(path.join(dir,'pending'))).toString();
    if (pending+'.json' !== editions[0]) throw held('Incomplete people snapshot publication.');
    const first = await readPeopleSnapshot(path.join(dir,editions[0]));
    if (first.previousDigest !== null) throw held('Missing earlier people snapshot.');
    await finishInitial(dir);
    return first;
  }
  if (!isDigest(pin)) throw held('Invalid people snapshot pointer.');
  return readPeopleSnapshot(path.join(dir, pin+'.json'));
}

function retryAfter(response) {
  const retry = response.headers?.get('retry-after');
  if (!retry) return 0;
  return Math.max(0, /^\d+$/.test(retry) ? Number(retry)*1000 : Date.parse(retry)-Date.now()) || 0;
}

async function requestPage({apiBase,fetchImpl,signal,timeoutMs}, query) {
  let response;
  const timeout = AbortSignal.timeout(timeoutMs);
  try {
    response = await fetchImpl(apiBase.replace(/\/$/,'')+'/api/photos/by-filenames/persons', {
      method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(query),
      signal: signal ? AbortSignal.any([signal,timeout]) : timeout, redirect:'error'
    });
    if (response.ok) return {page:await response.json()};
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof SyntaxError) throw held('Malformed Photo Filter JSON.');
    return {reason:timeout.aborted ? 'timeout' : 'transport'};
  }
  if ([500,503].includes(response.status)) {
    const payload=await response.json().catch(()=>null);
    const code=payload?.errors?.[0]?.code;
    if (typeof code==='string' && /^PEOPLE_(SYNC_[A-Z_]{1,40}|INDEX_(PERMISSIONS|INVALID_SOURCE))$/.test(code))
      throw held(code+'. Check Photo Filter exports, permissions and sync evidence before retrying.');
  }
  if (!response.bodyUsed) await response.body?.cancel().catch(()=>{});
  const status = response.status;
  if (![408,409,429,500,502,503,504].includes(status))
    throw held('Photo Filter bulk lookup unavailable. HTTP '+status+'.');
  return {reason:'http-'+status, retryMs:retryAfter(response)};
}

async function acquire(options, manifest) {
  const {force,dir,signal,onProgress} = options;
  const rows = [], issues = [];
  let corpusSha256;
  for (let start=0; start<manifest.length; start+=500) {
    signal?.throwIfAborted();
    const chunk = manifest.slice(start,start+500);
    const filenames = chunk.map(r=>wireName(r.filename));
    const reply = await requestPage(options, corpusSha256 ?
      {filenames, refresh:'snapshot', expectedCorpusSha256:corpusSha256} :
      {filenames, refresh:force ? 'force' : 'verify'});
    if (reply.reason) return reply;
    const parsed = parsePage(reply.page, filenames, corpusSha256);
    if (!parsed) return {reason:'generation-changed'};
    corpusSha256 = reply.page.meta.corpusSha256;
    parsed.forEach((row,i) => {
      if (row.rawPeople) rows.push({...chunk[i], ...row});
      else issues.push({filename:chunk[i].filename,status:row.status});
    });
    onProgress({stage:'reading',count:start+chunk.length,total:manifest.length});
  }
  if (issues.length) {
    const reportPath = path.join(dir,'unresolved-'+randomUUID()+'.json');
    await publish(reportPath, JSON.stringify({schemaVersion:1,corpusSha256,issues}));
    throw Object.assign(held(issues.length+' unresolved people records. See private report '+path.basename(reportPath)+'.'),
      {reportPath});
  }
  return {rows, corpusSha256};
}

async function acquireWithRetry(options, manifest) {
  const {signal, maxRetries, sleep, onProgress} = options;
  for (let attempt=0;;attempt++) {
    const result = await acquire(options,manifest);
    if (result.rows) return result;
    if (attempt >= maxRetries) throw held('People index unavailable after retries.');
    const cap = Math.min(60000,1000*2**attempt);
    const delayMs = Math.max(result.retryMs || 0, Math.ceil(cap*(0.5+Math.random()/2)));
    onProgress({stage:'waiting',attempt:attempt+1,reason:result.reason,delayMs});
    // Discard the entire generation before retrying. Never issue a single-file request.
    signal?.throwIfAborted();
    for (let remaining=delayMs; remaining>0; remaining-=2147483647)
      await sleep(Math.min(2147483647,remaining),signal);
  }
}

async function resolve(options) {
  const {dir,files,identify,signal,force,policy,onProgress} = options;
  const prior = await current(dir);
  if (prior && (!force && prior.policy !== policy || force && files.length !== prior.count))
    throw held('Changed people policy or incomplete selection. Review before refreshing.');
  const names = files.map(f=>path.basename(f));
  assertDistinct(names);
  const manifest = [];
  for (let start=0; start<files.length; start+=32) {
    signal?.throwIfAborted();
    const batch = await Promise.all(files.slice(start,start+32).map(async (file,offset)=>{
      const filename = names[start+offset], identity = await identify(file);
      assertIdentity(identity);
      if (prior && !isDeepStrictEqual(prior.get(filename).identity, identity))
        throw held('Archive identity no longer matches people snapshot.');
      const stored = typeof identity === 'string' ? identity : JSON.parse(JSON.stringify(identity));
      if (!isDeepStrictEqual(identity,stored)) throw held('Unstable archive identity.');
      return {filename, identity:stored};
    }));
    manifest.push(...batch);
  }
  signal?.throwIfAborted();
  if (prior && !force) return prior;
  if (!manifest.length) return null;
  if (!URL.canParse(options.apiBase) || !/^https?:$/.test(new URL(options.apiBase).protocol))
    throw held('Invalid Photo Filter endpoint.');
  const verified = await acquireWithRetry(options,manifest);
  signal?.throwIfAborted();
  const record = {schemaVersion:1, previousDigest:prior?.digest ?? null, policy, ...verified};
  const bytes = JSON.stringify(record);
  const digest = hash(bytes), file = path.join(dir, digest+'.json');
  const view = snapshotView(record,{path:file,digest,reused:false});
  if (!prior) await publish(path.join(dir,'pending'),digest,true);
  try { await publish(file,bytes); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    await readPeopleSnapshot(file); // A previous refresh may have stopped before the pointer commit.
  }
  if (prior) await publish(path.join(dir,'current'),digest,true);
  else await finishInitial(dir);
  onProgress({stage:'published',count:view.count,total:view.count});
  return view;
}

// Call once per level with a selection-wide, dedicated private directory.
// The OS releases the writer lock even if the process dies mid-request.
export async function ensurePeopleSnapshot({
  dir, files, identify, apiBase, force=false, policy='passthrough', signal,
  fetchImpl=globalThis.fetch, onProgress=()=>{}, timeoutMs=300000,
  maxRetries=Infinity, sleep=(ms,signal)=>delay(ms,undefined,{signal})
}) {
  signal?.throwIfAborted();
  await mkdir(dir,{mode:0o700,recursive:true});
  checkPrivate(await lstat(dir),true);
  const writer = await open(path.join(dir,'writer.lock'),C.O_NOFOLLOW|C.O_CREAT|C.O_RDWR,0o600);
  try {
    checkPrivate(await writer.stat());
    if (!await lock(writer,{wait:false})) throw held('Another process is preparing this snapshot.');
    return await resolve({dir,files,identify,apiBase,force,policy,signal,fetchImpl,onProgress,timeoutMs,maxRetries,sleep});
  } finally { await writer.close(); }
}
