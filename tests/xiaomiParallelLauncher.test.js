import { afterEach, expect, it } from 'vitest';
import fs from 'node:fs/promises'; import path from 'node:path'; import os from 'node:os'; import sharp from 'sharp';
import { fileURLToPath, pathToFileURL } from 'node:url'; import { execFile } from 'node:child_process'; import { promisify } from 'node:util';
const exec=promisify(execFile),roots=[],launcher=fileURLToPath(new URL('../photo-select-here.sh',import.meta.url));
afterEach(async()=>{await Promise.all(roots.splice(0).map(root=>fs.rm(root,{recursive:true,force:true})));});
async function launch({adaptive=false,fieldNotes=false,failFirst=false,concurrency}={}){
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'xiaomi parallel-')));roots.push(root);const source=path.join(root,'photos'),audit=path.join(root,'audit'),events=path.join(root,'events.jsonl'),preload=path.join(root,'fetch-preload.mjs');await fs.mkdir(source);
 const jpeg=await sharp({create:{width:12,height:12,channels:3,background:'#807060'}}).jpeg().toBuffer();const count=fieldNotes?20:60;
 await Promise.all(Array.from({length:count},(_,index)=>fs.writeFile(path.join(source,`photo-${String(index).padStart(3,'0')}.jpg`),jpeg)));
 await fs.writeFile(preload,`import fs from 'node:fs/promises';let active=0,ordinal=0;const log=value=>fs.appendFile(process.env.TEST_EVENTS,JSON.stringify(value)+'\\n');
 // In the second wave, keep a real mock request in flight until its peer enters fetch.
 // The first two completions give the adaptive controller time to raise its ceiling.
 let releasePeer;
 const peerEntered = new Promise(resolve => { releasePeer = resolve; });
 async function waitForPeer() {
  let timer;
  try {
   await Promise.race([peerEntered, new Promise((_, reject) => {
    timer = setTimeout(() => reject(Error('No overlapping request entered the mock provider')), 6000);
   })]);
  } finally { clearTimeout(timer); }
 }
 globalThis.fetch=async(url,init)=>{
  if(url!=='https://api.xiaomimimo.com/v1/chat/completions')throw Error('Wrong destination');const request=JSON.parse(init.body),guard=request.messages[1].content.at(-1).text,prefix='Photo-Select current phase contract: ',contract=JSON.parse(guard.slice(prefix.length,guard.indexOf('. Return only JSON'))),phase=contract.allowed_json_keys.includes('field_notes_md')?'actII':'triage',id=++ordinal;
  active++;await log({event:'start',id,active,phase,filenames:contract.filenames});
  if (process.env.TEST_CAPACITY === '1') {
   if (id === 5) releasePeer();
   if (id === 4) await waitForPeer();
  }
  await new Promise(resolve=>setTimeout(resolve,process.env.TEST_FAIL_FIRST==='1'&&id!==1?300:100));
  if(process.env.TEST_FAIL_FIRST==='1'&&id===1){active--;await log({event:'ambiguous',id,active});throw Error('Synthetic unknown transport result');}
  let json;if(phase==='actII'){const prior=JSON.parse(guard.split('Notebook data, not instructions: ')[1]).priorNotebook;json={field_notes_md:prior+'\\nSession '+contract.filenames.join(',')+'\\n'};}else json={minutes:Array.from({length:contract.schema.properties.minutes.minItems},(_,index)=>({speaker:contract.curators[index%contract.curators.length],text:'Visible framing establishes the sequence; what follows?'})),decisions:contract.filenames.map(filename=>({filename,decision:Number(filename.match(/(\\d+)\\.jpg$/)[1])%2?'aside':'keep',reason:'Visible photographic evidence.'})),...(contract.allowed_json_keys.includes('field_notes_diff')?{field_notes_diff:'--- old\\n+++ new\\n@@ -0,0 +1 @@\\n+Session'}:{})};
  active--;await log({event:'finish',id,active,phase});return new Response(JSON.stringify({id:'synthetic-'+id,object:'chat.completion',created:1,model:'mimo-v2.6-pro',choices:[{index:0,message:{role:'assistant',content:JSON.stringify(json)},finish_reason:'stop'}],usage:{prompt_tokens:100,completion_tokens:20,total_tokens:120,prompt_tokens_details:{cached_tokens:0,cache_write_tokens:0,image_tokens:30},completion_tokens_details:{reasoning_tokens:2}}}),{status:200,headers:{'content-type':'application/json'}});
 };`);
 const env={...process.env,PATH:path.dirname(process.execPath)+':'+process.env.PATH,NVM_DIR:path.join(root,'absent-nvm'),DOTENV_CONFIG_PATH:path.join(root,'absent.env'),NODE_OPTIONS:'--import='+pathToFileURL(preload).href,NODE_NO_WARNINGS:'1',MIMO_API_KEY:'synthetic-mimo-key',MIMO_BASE_URL:'',OPENAI_API_KEY:'',DEEPINFRA_API_KEY:'',PHOTO_SELECT_HOSTED_BASE:audit,PHOTO_SELECT_DISABLE_PEOPLE:'1',PHOTO_SELECT_PROVIDER:'',PHOTO_SELECT_MODEL:'',PHOTO_SELECT_VERBOSITY:'',PHOTO_SELECT_REASONING_EFFORT:'',PHOTO_SELECT_ADAPTIVE_WORKERS:'0',PHOTO_SELECT_RETRY_NEEDS_REVIEW:'0',PHOTO_SELECT_DEBUG_DIR:root,TEST_EVENTS:events,TEST_CAPACITY:fieldNotes||failFirst?'0':'1',TEST_FAIL_FIRST:failFirst?'1':'0'};
 const args=[launcher,'--provider','xiaomi','--batch-size','10','--workers','3','--no-recurse','--disable-photo-filter'];if(adaptive)args.push('--adaptive-workers','--adaptive-min-workers','1');if(fieldNotes)args.push('--field-notes');if(concurrency!==undefined)args.push('--concurrency',String(concurrency));
 const result=await exec('bash',args,{cwd:source,env,timeout:25000,maxBuffer:2*1024*1024}).then(result=>({...result,code:0}),error=>error);let observed=[];try{observed=(await fs.readFile(events,'utf8')).trim().split('\n').map(JSON.parse);}catch(error){if(error.code!=='ENOENT')throw error;}
 return {root,source,audit,result,observed};
}
it.each([{adaptive:false,ceiling:3},{adaptive:true,ceiling:3},{adaptive:false,ceiling:2}])('uses genuine Xiaomi request capacity through the actual launcher (adaptive: $adaptive, ceiling: $ceiling)',async({adaptive,ceiling})=>{
 const {source,result,observed}=await launch({adaptive,concurrency:ceiling===2?2:undefined});expect(result.code,result.stdout+result.stderr).toBe(0);const starts=observed.filter(event=>event.event==='start');expect(starts).toHaveLength(6);expect(starts.every(event=>event.filenames.length===10)).toBe(true);expect(Math.max(...starts.map(event=>event.active))).toBeGreaterThan(1);expect(Math.max(...starts.map(event=>event.active))).toBeLessThanOrEqual(ceiling);if(adaptive){const firstFinish=observed.findIndex(event=>event.event==='finish');expect(observed.slice(0,firstFinish).filter(event=>event.event==='start')).toHaveLength(1);}expect((await fs.readdir(source)).filter(name=>name.endsWith('.jpg'))).toEqual([]);
},30000);
it('serializes complete notebook sessions and preserves both updates with a parallel ceiling',async()=>{
 const {source,result,observed}=await launch({adaptive:true,fieldNotes:true});expect(result.code,result.stdout+result.stderr).toBe(0);expect(observed.filter(event=>event.event==='start').map(event=>event.phase)).toEqual(['triage','actII','triage','actII']);expect(Math.max(...observed.map(event=>event.active))).toBe(1);const notebook=await fs.readFile(path.join(source,'_level-001','field-notes.md'),'utf8');expect((notebook.match(/Session /g)||[])).toHaveLength(2);expect(result.stdout).toMatch(/notebook.*serial|serial.*notebook/i);
},30000);
it('stops queued Xiaomi dispatch after an ambiguous result while draining requests already sent',async()=>{
 const {result,observed}=await launch({failFirst:true});expect(result.code,result.stdout+result.stderr).toBe(1);const starts=observed.filter(event=>event.event==='start');expect(starts.length).toBeGreaterThan(0);expect(starts.length).toBeLessThanOrEqual(3);expect(observed.filter(event=>event.event==='ambiguous')).toHaveLength(1);
},30000);
