#!/usr/bin/env node
// Compare evidence in a detached directory. No model client, moves or retries.
import path from 'node:path';
import {lstat,mkdtemp,readdir} from 'node:fs/promises';
import {isDeepStrictEqual} from 'node:util';
import {fileURLToPath} from 'node:url';
import {peoplePaths,readPin,readGroup,seal,labelPolicy} from '../src/selectionPeople.js';
import {readPeopleSnapshot,ensurePeopleSnapshot} from '../src/peopleSnapshot.js';
import {hash,held,isDigest} from '../src/core/peopleSnapshot.js';
import {finalizeCurators} from '../src/core/finalizeCurators.js';

export async function reviewPeople({root,store,policyPath,nextPolicyPath,fetchImpl}={}) {
  const {dir,pin}=await peoplePaths(root,store);
  const digest=await readPin(pin);
  if(!isDigest(digest) || await readPin(path.join(dir,'current'))!==digest)
    throw held('A recorded selection with verified people evidence is required.');
  const before=await readPeopleSnapshot(path.join(dir,digest+'.json'));
  const oldRules=await labelPolicy(policyPath);
  const newRules=nextPolicyPath ? await labelPolicy(nextPolicyPath) : oldRules;
  if(oldRules.policy!==before.policy) throw held('Supply the original label rules.');
  const detached=await mkdtemp(path.join(dir,'review-'));
  const after=await ensurePeopleSnapshot({
    dir:detached,files:[...before.names()],identify:name=>before.get(name).identity,
    policy:newRules.policy,apiBase:process.env.PHOTO_FILTER_API_BASE||'http://localhost:3000',
    maxRetries:0,fetchImpl
  });
  const updates=new Set(),changed=new Set(),affected=[],observed=new Set(),carry=new Set();
  for (const name of before.names()){
    const a=before.get(name), b=after.get(name);
    if(!isDeepStrictEqual(a,b)) updates.add(name);
    if(!isDeepStrictEqual(oldRules.apply(a.people),newRules.apply(b.people))) changed.add(name);
  }
  const folder=path.join(dir,'groups');
  const st=await lstat(folder);
  if(!st.isDirectory() || (process.getuid && (st.uid!==process.getuid() || st.mode&0o077)))
    throw held('Unsafe group directory.');
  const groups=[];
  for (const file of await readdir(folder)){
    if(file.endsWith('.tmp')) continue;
    if(!/^[a-f0-9]{64}\.json$/.test(file)) throw held('Unexpected group file.');
    const location=path.join(folder,file);
    const bytes=await readGroup(location);
    if(hash(bytes)+'.json'!==file) throw held('Changed group evidence.');
    const g=JSON.parse(bytes);
    if(g.schema!==1 || g.edition!==digest || !Number.isSafeInteger(g.level) || g.level<1 ||
      !g.names.length || new Set(g.names).size!==g.names.length) throw held('Invalid group evidence.');
    groups.push({...g,file});
  }
  let changedRosters=0;
  const roster=(g,s,r)=>finalizeCurators(g.base,g.names.map(file=>({file,people:r.apply(s.get(file).people)}))).finalCurators;
  let level=0;
  const nextLevel=new Set();
  for(const g of groups.sort((a,b)=>a.level-b.level || a.file.localeCompare(b.file))){
    if(g.level!==level){
      for(const name of nextLevel) carry.add(name);
      level=g.level;
    }
    if(!isDeepStrictEqual(g.roster,roster(g,before,oldRules))) throw held('Recorded roster differs from pinned evidence.');
    for(const n of g.names) observed.add(n);
    const direct=g.names.some(n=>changed.has(n));
    if(!direct && !g.names.some(n=>carry.has(n))) continue;
    const rosterChanged=!isDeepStrictEqual(g.roster,roster(g,after,newRules));
    if(rosterChanged) changedRosters++;
    affected.push({group:g.file,level:g.level,names:g.names,direct,rosterChanged});
    for(const n of g.names) nextLevel.add(n);
  }
  const report=path.join(detached,'report.json');
  const summary={edition:digest,candidate:after.digest,evidenceChanges:updates.size,changedPhotos:changed.size,
    recordedGroups:groups.length,affectedGroups:affected.length,changedRosters,unobserved:before.count-observed.size};
  await seal(report,JSON.stringify({...summary,updates:[...updates],changed:[...changed],affected,
    coverage:'Recorded preparations only. Earlier decisions and delivery status require separate verification.'}));
  return {...summary,report};
}

if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [root,policyPath,nextPolicyPath,...extra]=process.argv.slice(2);
  if(!root||extra.length) throw Error('Usage: review-people.mjs SELECTION [ORIGINAL_POLICY|-] [NEW_POLICY]');
  try {console.log(JSON.stringify(await reviewPeople({root,policyPath:policyPath==='-'?undefined:policyPath,nextPolicyPath})));}
  catch(e){console.error(e.code==='PEOPLE_SNAPSHOT_HELD'?e.message:'Review held. Inspect private evidence.');process.exitCode=1;}
}
