// One CLI selection, including its recursive levels and all provider input builders.
import { isPlaceholder } from './lib/people.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import {isDeepStrictEqual} from 'node:util';
import {randomUUID} from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, realpath, lstat, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ensurePeopleSnapshot } from './peopleSnapshot.js';
import { hash, held, isDigest } from './core/peopleSnapshot.js';
import { lock, publishNew } from './storage/native.js';

const sessions = new AsyncLocalStorage();
export const currentPeopleSession = () => sessions.getStore();
const pinName = '.photo-select-people-v1';
export async function labelPolicy(file) {
  let data={};
  if (file) {
    const h=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try {
      const st=await h.stat();
      if (!st.isFile() || st.size>1048576 || (process.getuid && (st.uid!==process.getuid() || st.mode&0o077)))
        throw held('Use an owner-only people policy file.');
      try {data=JSON.parse(await h.readFile('utf8'));} catch { throw held('Invalid people policy JSON.'); }
    } finally {await h.close();}
  }
  const text=x=>typeof x==='string' && !!x.trim() && x.trim()===x;
  const {exclude=[],aliases={}}=data??{};
  if(!data || typeof data!=='object' || Array.isArray(data) ||
    Object.keys(data).some(k=>!['exclude','aliases'].includes(k)) ||
    !Array.isArray(exclude) || !exclude.every(text) || !aliases || Array.isArray(aliases) || typeof aliases!=='object' ||
    !Object.entries(aliases).every(([a,b])=>text(a)&&text(b)&&!isPlaceholder(b)&&!Object.hasOwn(aliases,b)&&!exclude.includes(a)&&!exclude.includes(b)))
    throw held('Use exact label exclusions and one-step aliases.');
  const excluded=new Set(exclude);
  const policy=(process.env.PHOTO_SELECT_IDENTITY_POLICY||'passthrough')+
    (file ? ':'+hash(JSON.stringify([exclude.sort(),Object.entries(aliases).sort()])):'');
  return {policy,apply:names=>[...new Set(names.filter(n=>!excluded.has(n)).map(n=>Object.hasOwn(aliases,n)?aliases[n]:n))]};
}

export async function peoplePaths(root,store) {
  const project = await realpath(root);
  const base = path.resolve(store || process.env.PHOTO_SELECT_PEOPLE_DIR ||
    path.join(os.homedir(), '.local', 'share', 'photo-select', 'people-v1'));
  const dir = path.join(base, hash(project));
  return {project,dir,pin:path.join(project,pinName)};
}

export async function readPin(file) {
  try {
    const h = await open(file, constants.O_NOFOLLOW|constants.O_RDONLY|constants.O_NONBLOCK);
    try {
      const stat = await h.stat();
      if (!stat.isFile() || stat.size>64 || stat.nlink!==1) throw held('Unsafe selection pin.');
      const key = await h.readFile('utf8');
      if (!isDigest(key) && key!=='disabled') throw held('Invalid selection pin.');
      return key;
    } finally { await h.close(); }
  } catch (e) { if(e.code!=='ENOENT') throw e; }
}

export async function seal(file, text) {
  const tmp=file+'.'+randomUUID()+'.tmp';
  const h=await open(tmp,'wx',0o600);
  try { await h.writeFile(text); await h.sync(); } finally { await h.close(); }
  try {await publishNew(tmp,file);}
  finally {await unlink(tmp).catch(e=>{if(e.code!=='ENOENT') throw e;});}
  if (process.platform!=='win32') {
    const d=await open(path.dirname(file),'r');
    try { await d.sync(); } finally { await d.close(); }
  }
}

export async function readGroup(file) {
  const h=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const st=await h.stat();
    if(!st.isFile() || st.nlink!==1 || st.size>8*1024*1024 ||
      (process.getuid && (st.uid!==process.getuid() || st.mode&0o077))) throw held('Unsafe group receipt.');
    return await h.readFile('utf8');
  } finally {await h.close();}
}

export async function withSelectionPeople(options, action) {
  const { withSourceFence } = await import('./pair/ownership.js');
  return withSourceFence(options.root, () => selectWithPeople(options, action));
}

async function selectWithPeople({root,store,disabled,force,signal,policyPath}, action) {
  const {project,dir,pin}=await peoplePaths(root,store);
  const prior=await readPin(pin);
  const labels=await labelPolicy(policyPath);
  if (prior && (prior==='disabled')!==Boolean(disabled))
    throw held('People lookup mode changed. Resume with the original setting.');
  if (disabled && (force || policyPath)) throw held('A disabled lookup cannot also request a refresh or people policy.');

  await mkdir(dir,{recursive:true,mode:0o700});
  const info=await lstat(dir);
  const location=await realpath(dir);
  if (!info.isDirectory() || (process.getuid && (info.uid!==process.getuid() || info.mode & 0o077)) ||
      location===project || location.startsWith(project+path.sep))
    throw held('Use private people storage outside the selection.');
  const writer=await open(path.join(dir,'selection.lock'),constants.O_RDWR|constants.O_CREAT|constants.O_NOFOLLOW,0o600);
  try {
    if (!await lock(writer,{wait:false})) throw held('This selection already has a people snapshot reader.');
    if (prior!==await readPin(pin)) throw held('Selection changed while waiting for its lock.');
    const pointer=path.join(dir,'current');
    const current=await readPin(pointer);
    // Losing the project marker must never authorize changing metadata mode
    // or replacing an existing edition. Plain restart can restore the marker.
    if (force && (prior || current || await readPin(path.join(dir,'pending'))))
      throw held('This selection has a fixed people edition. Use review-people to compare changes.');
    if (current && (current==='disabled')!==Boolean(disabled))
      throw held('People lookup mode changed. Resume with the original setting.');
    if (disabled) {
      if (await lstat(path.join(dir,'groups')).catch(e=>{if(e.code!=='ENOENT') throw e;}))
        throw held('Previously enabled people evidence requires reconciliation.');
      if (!current) await seal(pointer,'disabled');
      if (!prior) await seal(pin,'disabled');
      return await sessions.run({disabled:true,get:()=>[]},action);
    }
    if (prior && current!==prior)
      throw held('Restore the matching private people snapshot before resuming.');
    const groups=path.join(dir,'groups');
    await mkdir(groups,{recursive:true,mode:0o700});
    const st=await lstat(groups);
    if (!st.isDirectory() || (process.getuid && (st.uid!==process.getuid() || st.mode&0o077)))
      throw held('Unsafe group receipt directory.');
    const session={dir,
      async record({level,photos,base,roster,model,effort,prompt}) {
        if(photos.some(({file,people})=>!isDeepStrictEqual(people,session.get(file))))
          throw held('Saved group differs from the current people snapshot.');
        const bytes=JSON.stringify({schema:1,edition:session.snapshot.digest,level,
          names:photos.map(p=>p.file),base,roster,model,effort,promptDigest:hash(prompt)});
        const file=path.join(groups,hash(bytes)+'.json');
        try {await seal(file,bytes);} catch(e) {
          if (e.code!=='EEXIST'||await readGroup(file)!==bytes) throw held('Group evidence conflict.');
        }
      },
      get(name) {
        if (!session.snapshot) throw held('People snapshot not ready.');
        return labels.apply(session.snapshot.get(name).people);
      },
      async prepare(files,archive,onProgress,kept=[]) {
        const identify=file=>archive.identity(path.basename(file));
        for(const item of kept){
          const name=path.basename(item);
          if (!isDigest(identify(name))) throw held('Previously kept photograph has no archived identity.');
          if(session.snapshot && session.snapshot.get(name).identity!==identify(name))
            throw held('Previously kept photograph changed.');
        }
        if (session.snapshot) {
          for (const file of files)
            if (session.snapshot.get(path.basename(file)).identity!==identify(file))
              throw held('Photo content changed between levels.');
          return session.snapshot;
        }
        // On adoption of an existing selection, include earlier filed photos
        // from this level for later rounds without changing any decisions.
        const names=prior ? [...files,...kept] : [...new Set([...files.map(f=>path.basename(f)),...archive.names()])];
        const snapshot=await ensurePeopleSnapshot({dir,files:names,identify,policy:labels.policy,signal,
          apiBase:process.env.PHOTO_FILTER_API_BASE || 'http://localhost:3000',force,onProgress});
        if (!snapshot || (prior && snapshot.digest!==prior)) throw held('Different selection snapshot.');
        if (!prior) await seal(pin,snapshot.digest);
        session.snapshot=snapshot;
        return snapshot;
      },
    };
    return await sessions.run(session,action);
  } finally { await writer.close(); }
}
