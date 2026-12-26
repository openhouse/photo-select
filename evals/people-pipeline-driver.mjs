// Isolated child adapter for people-pipeline.mjs. Never import in an actual run.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {writeFileSync,readFileSync} from 'node:fs';
import fs from 'node:fs/promises';
import {Socket} from 'node:net';
import path from 'node:path';
import {setImmediate} from 'node:timers/promises';
export * from 'node:fs/promises';
export {pickRandom} from '../src/imageSelector.js';

const temp=process.env.PHOTO_SELECT_PIPELINE_TEMP;
const phase=process.env.PHOTO_SELECT_PIPELINE_PHASE;
assert.equal(process.cwd(),temp);
assert.match(path.basename(temp),/^people-pipeline-/);
assert.ok(['outage','first','restart'].includes(phase));
const totals={attempts:0,submitted:0,verified:0,groups:0,decisions:0,filed:0,kept:0,peakActive:0,network:0};
Socket.prototype.connect=function(){totals.network++;throw Error('Offline evaluation. Network disabled.');};
const restart=phase==='restart';
const root=path.join(temp,'images');
const dir=restart ? path.join(root,'_keep') : root;
const keptPath=path.join(temp,'kept.json');
const names=restart ? JSON.parse(readFileSync(keptPath,'utf8')) :
  Array.from({length:phase==='outage'?20:170000},(_,n)=>n+'.jpg');
const remaining=new Set(names);
const kept=[];
const corpusSha256='b'.repeat(64);
const states=new Map(names.map(name=>[name,'ready']));
let active=0, release;
const firstWave = new Promise(resolve=>{release=resolve;});
const slots=Math.min(64,names.length/10);
const advance=(name,before,after)=>{
  assert.equal(states.get(name),before,'Missing or repeated synthetic step '+before);
  states.set(name,after);
};
function decision(name){return parseInt(name,10)%8500===0?'keep':'aside';}
function record(filename, data){
  writeFileSync(filename,JSON.stringify(data),{flag:'wx',mode:0o600});
}
process.once('exit',code=>{
  if(code===0 && phase==='first') record(keptPath,kept);
  record(path.join(temp,phase+'.json'),{...totals,peakRSSMiB:Math.ceil(process.resourceUsage().maxRSS/1024)});
});
globalThis.fetch=async(url,{body})=>{
  totals.attempts++;
  try {
    assert.equal(url,'http://synthetic.invalid/api/photos/by-filenames/persons');
    assert.ok(!restart,'Offline restart unexpectedly requested metadata');
    assert.equal(totals.submitted,0);
    const {filenames,refresh,expectedCorpusSha256}=JSON.parse(body);
    if(phase==='outage') return new Response(null,{status:totals.attempts===1?503:404});
    const offset=(totals.attempts-1)*500;
    assert.deepEqual(filenames,names.slice(offset,offset+500));
    assert.equal(refresh,offset?'snapshot':'verify');
    assert.equal(expectedCorpusSha256,offset?corpusSha256:undefined);
    return Response.json({meta:{schemaVersion:1,corpusSha256,sourceCount:1,sourceFreshness:'unknown'},
      data:filenames.map(filename=>({filename,resolvedFilename:filename,status:'exact',people:['Guest','Guest','unknown','Only '+filename]}))});
  } catch(error) {
    console.error(error.message.slice(0,500));
    return new Response(null,{status:400});
  }
};
export async function listImages(folder) {
  return folder===dir ? Array.from(remaining,n=>path.join(folder,n)) : [];
}
export async function ensureArchiveLevel({files}) {
  assert.equal(files.length,names.length);
  return {failed:[],names:()=>names.values(),identity:name=>createHash('sha256').update(name).digest('hex'),
    async verifyGroup(batch) {
      for(const f of batch){advance(path.basename(f),'ready','verified');totals.verified++;}
    }};
}
export function getProvider(){
  return {preventAutomaticResubmit:true,
    async submit({photoPeople,curators,model,reasoningEffort,prompt}){
      assert.notEqual(phase,'outage');
      assert.equal(totals.attempts,restart?0:340);
      assert.equal(model,'gpt-6-luna');
      assert.equal(reasoningEffort,'max');
      assert.deepEqual(curators,['Panel','Guest']);
      assert.equal(photoPeople.length,10);
      assert.ok(prompt.includes('Panel, Guest'));
      totals.groups++;
      const decisions=photoPeople.map(({file:filename,people})=>{
        advance(filename,'verified','submitted');
        assert.deepEqual(people,['Guest','Only '+filename]);
        assert.ok(prompt.split('\n').includes(filename));
        totals.submitted++;
        return {filename,decision:decision(filename),reason:'Synthetic.'};
      });
      totals.peakActive=Math.max(totals.peakActive,++active);
      // Hold the first wave until all 64 slots are in use. Subsequent
      // completions proceed independently through the actual worker pool.
      if(totals.groups===slots)release();
      if(totals.groups<=slots)await firstWave;
      else await setImmediate();
      active--;
      return {raw:JSON.stringify({minutes:[{speaker:'Guest',text:'Next?'}],decisions})};
    },async collect(h){return h;}};
}
export async function writeFile(file,data,...args) {
  if(!path.basename(file).startsWith('minutes-')) return fs.writeFile(file,data,...args);
  assert.equal(path.dirname(file),dir);
  for(const d of JSON.parse(data).decisions){
    advance(d.filename,'submitted','recorded');
    assert.equal(d.decision,decision(d.filename));
    totals.decisions++;
  }
}
export async function moveFiles(files,target){
  if(!files.length)return;
  await fs.mkdir(target,{recursive:true});
  for(const file of files){
    const name=path.basename(file);
    advance(name,'recorded','filed');
    assert.equal(target,path.join(dir,'_'+decision(name)));
    assert.ok(remaining.delete(name));
    totals.filed++;
    if(decision(name)==='keep'){kept.push(name);totals.kept++;}
  }
}
