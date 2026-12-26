import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import path from 'node:path';
import Provider from '../src/providers/openai-batch.js';
import {triageDirectory} from '../src/orchestrator.js';

vi.mock('../src/chatClient.js', async () => ({
  ...await vi.importActual('../src/chatClient.js'),
  prefetchPeople: async () => ({}), getPeople: async () => [],
}));

let dir, create, contextPath, promptPath, providers, options, intercept;
const model='gpt-6-luna', prefix='Stable source material. '.repeat(500);
const gate=()=>{let release; const done=new Promise(resolve=>{release=resolve;});return {done,release};};
beforeEach(async()=>{
  dir=await mkdtemp(path.join(tmpdir(),'flex-test-'));
  contextPath=path.join(dir,'context.md');
  promptPath=path.join(dir,'prompt.hbs');
  await writeFile(contextPath,prefix);
  await writeFile(promptPath,'{{context}}\nReview {{images}}');
  intercept=()=>{};
  create=vi.fn(async body=>{
    const i=create.mock.calls.length;
    const names=body.input.at(-1).content.map(c=>c.text);
    const response={id:'resp_'+i,model,status:'completed',service_tier:'flex',
      usage:{input_tokens:7000,input_tokens_details:{cached_tokens:i===1?0:6000,cache_write_tokens:i===1?6000:0}},
      output_text:JSON.stringify({minutes:[{speaker:'A',text:'Next?'}],decisions:names.map(filename=>({filename,decision:'keep',reason:'ok'}))})};
    await intercept(i,response);
    return response;
  });
  providers=()=>new Provider({client:{responses:{create}},aggregationWindowMs:2,
    adaptiveOptions:{cacheKeyRequestsPerMinute:Infinity,successesPerIncrease:1},
    helpers:{buildInput:async (prompt,images)=>({instructions:prompt,used:images,
      input:[{role:'user',content:images.map(image=>({type:'input_text',text:path.basename(image)}))}]}),
      schemaForBatch:()=>({name:'Test',schema:{type:'object',properties:{}}})}});
  options={dir,contextPath,promptPath,model,workers:4,batchSize:1,reasoningEffort:'max',curators:['A'],recurse:false};
});
afterEach(()=>rm(dir,{recursive:true,force:true}));
async function photos(n){
  await Promise.all(Array.from({length:n},(_,i)=>writeFile(path.join(dir,i+'.jpg'),'photo')));
}
const ledger=async()=> (await readFile(path.join(dir,'_level-001/.batch/jobs.ndjson'),'utf8')).trim().split('\n').map(JSON.parse);
const run=()=>triageDirectory({...options,provider:providers()});

it('files verified work and refills warm Flex slots while one reader is still running',async()=>{
  await photos(10);
  const slow=gate();
  intercept=i=>i===3?slow.done:undefined;
  const job=run();
  let count;
  try {
    await vi.waitFor(()=>expect(create.mock.calls.length).toBeGreaterThanOrEqual(6),{timeout:5000});
    count=(await readdir(path.join(dir,'_keep'))).filter(f=>f.endsWith('.jpg')).length;
  } finally {slow.release();await job;}
  expect(count).toBeGreaterThan(1);
  expect(create).toHaveBeenCalledTimes(10);
  expect(create.mock.calls.every(([body,opts])=>body.reasoning.effort==='max' && opts.maxRetries===0)).toBe(true);
  const roles=(await ledger()).filter(x=>x.event==='completed').map(x=>x.cache_role);
  expect(roles).toEqual(['seed','probe',...Array(8).fill('reader')]);
});

it('stops at a failed probe and preserves the released seed',async()=>{
  await photos(8);
  intercept=(i,r)=>{if(i===2)r.usage.input_tokens_details.cached_tokens=1;};
  await expect(run()).rejects.toMatchObject({code:'PROMPT_CACHE_PROBE_MISS'});
  expect(create).toHaveBeenCalledTimes(2);
  expect((await readdir(path.join(dir,'_keep'))).filter(f=>f.endsWith('.jpg'))).toHaveLength(1);
});

it('reuses a saved response after interruption before filing, including a singleton tail',async()=>{
  await photos(3);
  const p=providers();
  vi.spyOn(p,'collect').mockRejectedValueOnce(Error('interrupted'));
  await expect(triageDirectory({...options,provider:p})).rejects.toThrow('interrupted');
  await run();
  expect(create).toHaveBeenCalledTimes(3);
  const rows=await ledger();
  expect(rows.filter(x=>x.event==='completed')).toHaveLength(3);
  expect(rows.some(x=>x.event==='reused' && !x.usage)).toBe(true);
});

it.each(['lost acknowledgement','wrong tier','partial cache','duplicate response','empty decisions'])('holds %s across restarts',async problem=>{
  await photos(6);
  intercept=(i,r)=>{
    if (i!==2) return;
    if (problem==='lost acknowledgement') throw Error('connection lost');
    if (problem==='wrong tier') r.service_tier='default';
    if (problem==='partial cache') r.usage.input_tokens_details.cached_tokens=7;
    if (problem==='empty decisions') r.output_text='{"decisions":[]}';
    if (problem==='duplicate response') r.id='resp_1';
  };
  await expect(run()).rejects.toThrow();
  await expect(run()).rejects.toThrow(/Uncertain/);
  expect(create).toHaveBeenCalledTimes(2);
});

it('keeps a changed context and partial file move from spending again',async()=>{
  await photos(6);
  const p=providers();
  options.batchSize=2;
  const queue=Array.from({length:6},(_,i)=>path.join(dir,i+'.jpg'));
  const levelDir=path.join(dir,'_level-001');
  await p.startFlex({...options,queue,levelDir});
  await expect(p.startFlex({...options,queue:queue.slice(1),levelDir})).rejects.toThrow(/Partial/);
  await writeFile(contextPath,prefix+'change');
  await expect(p.startFlex({...options,queue,levelDir})).rejects.toThrow(/Changed Flex/);
  expect(create).not.toHaveBeenCalled();
});

it('does not retry an unresolved legacy group through a new queue',async()=>{
  await photos(4);
  const root=path.join(dir,'_level-001/.batch/tickets');
  await mkdir(root,{recursive:true});
  await writeFile(path.join(root,'old.ticket.json'),JSON.stringify({used_images:['1.jpg']}));
  await expect(run()).rejects.toThrow(/prior ticket/);
  expect(create).not.toHaveBeenCalled();
});

it('uses one separately recorded repair on malformed JSON',async()=>{
  await photos(3);
  intercept=(i,r)=>{if(i===1) r.output_text='{';};
  await run();
  expect(create).toHaveBeenCalledTimes(4);
  expect((await ledger()).filter(e=>e.event==='retry_recovered')).toHaveLength(1);
});

it('checks freshness, changes of identity, rate limits and the worker ceiling',async()=>{
  const {FlexWindow}=await import('../src/providers/flexWindow.js');
  const {AdaptiveConcurrencyController}=await import('../src/core/adaptiveConcurrency.js');
  let now=0;
  const control=new AdaptiveConcurrencyController({maxConcurrency:3,successesPerIncrease:1,
    now:()=>now,sleep:async ms=>{now+=ms;}});
  const window=new FlexWindow(control), roles=[];
  let peak=0;
  const send=async role=>{
    roles.push(role);
    peak=Math.max(peak,window.active);
    await new Promise(setImmediate);
    return {adaptiveObservation:{headers:{'x-ratelimit-remaining-requests':roles.length>8?'1':'20'}}};
  };
  await Promise.all(Array.from({length:16},()=>window.add('same',send)));
  expect(peak).toBe(3);
  expect(control.targetConcurrency).toBe(1);
  now+=1800000;
  await window.add('same',send);
  await window.add('same',send);
  await window.add('different',send);
  expect(roles.slice(-3)).toEqual(['seed','probe','seed']);
});

async function heldFixture() {
  const {sha256}=await import('../src/core/knowledgeLive.js');
  await photos(8);
  const levelDir=path.join(dir,'_level-001'), root=path.join(levelDir,'.batch');
  await mkdir(path.join(root,'tickets'),{recursive:true});
  await mkdir(path.join(root,'inputs'));
  await writeFile(path.join(root,'tickets/old.ticket.json'),JSON.stringify({custom_id:'t',used_images:['1.jpg','gone.jpg']}));
  const wire=JSON.stringify({custom_id:'o',body:{input:[{role:'user',content:[
    {type:'input_text',text:'{"filename":"2.jpg"}'}, {type:'input_image'}]}]}});
  await writeFile(path.join(root,'inputs/old.jsonl'),wire+'\n');
  const file=path.join(dir,'prior.json');
  const plan={version:1,levelDir,hold:['1.jpg','2.jpg'],orphans:[{file:'old.jsonl',custom_id:'o',hash:sha256(wire),images:['2.jpg']}]};
  vi.stubEnv('PHOTO_SELECT_PRIOR_HOLD',file);
  const save=async()=>{const text=JSON.stringify(plan);await writeFile(file,text);vi.stubEnv('PHOTO_SELECT_PRIOR_HOLD_SHA256',sha256(text));};
  await save();
  return {file,plan,save,root,wire};
}
afterEach(()=>vi.unstubAllEnvs());

it('files only unclaimed groups and leaves earlier requests and photos untouched',async()=>{
  const {root,wire}=await heldFixture();
  await expect(run()).rejects.toThrow(/2 .*held for prior requests/);
  expect(create).toHaveBeenCalledTimes(6);
  expect((await readdir(dir)).filter(f=>f.endsWith('.jpg')).sort()).toEqual(['1.jpg','2.jpg']);
  expect(await readFile(path.join(root,'inputs/old.jsonl'),'utf8')).toEqual(wire+'\n');
  await expect(run()).rejects.toThrow(/2 .*held for prior requests/);
  expect(create).toHaveBeenCalledTimes(6);
});
it.each(['digest','ticket','orphan','scope','short queue','small prefix','wire','missing photo','descent'])('prior hold fails closed for %s',async fault=>{
  const {file,plan,save,root,wire}=await heldFixture();
  if(fault==='digest')await writeFile(file,'{}');
  if(fault==='ticket')plan.hold.shift();
  if(fault==='orphan')plan.hold.pop();
  if(fault==='scope')plan.levelDir=dir;
  if(fault==='short queue')options.workers=1;
  if(fault==='small prefix')await writeFile(contextPath,'short');
  if(fault==='wire')await writeFile(path.join(root,'inputs/old.jsonl'),wire.replace('2.jpg','3.jpg'));
  if(fault==='missing photo')await rm(path.join(dir,'1.jpg'));
  if(fault==='descent')options.recurse=true;
  if(fault!=='digest')await save();
  await expect(run()).rejects.toThrow(/prior hold|prior ticket|acknowledgement/i);
  expect(create).not.toHaveBeenCalled();
});
it('binds a prior hold to the frozen queue across interruption',async()=>{
  const {plan,save}=await heldFixture();
  const p=providers();
  vi.spyOn(p,'collect').mockRejectedValueOnce(Error('interrupted'));
  await expect(triageDirectory({...options,provider:p})).rejects.toThrow('interrupted');
  const n=create.mock.calls.length;
  plan.hold.reverse();await save();
  await expect(run()).rejects.toThrow(/Changed Flex/);
  expect(create).toHaveBeenCalledTimes(n);
  plan.hold.reverse();await save();
  await expect(run()).rejects.toThrow(/held for prior requests/);
  expect(create).toHaveBeenCalledTimes(6);
});

// Simulate SIGKILL between writing the exact request and receiving its reply.
// Groups are [0,3], [4,5], [6,7], [8,9], [10,11] and [12]. Old holds are 1,2.
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
async function interruption({fault,ordinary=false,role='reader'}={}) {
  const {file,root}=ordinary ? {root:path.join(dir,'_level-001/.batch')} : await heldFixture();
  if(ordinary) for(const sub of ['inputs','tickets']) await mkdir(path.join(root,sub),{recursive:true});
  await photos(13);
  const levelDir=path.dirname(root), p=providers();
  const priorHold=ordinary ? undefined : await p.readPriorHold(levelDir,file,process.env.PHOTO_SELECT_PRIOR_HOLD_SHA256);
  const queue=Array.from({length:13},(_,i)=>path.join(dir,i+'.jpg')).filter(f=>!priorHold?.names.has(path.basename(f)));
  options.batchSize=2;
  await p.startFlex({...options,queue,levelDir,priorHold});
  const saved=path.join(root,'prior-hold-v1.json');
  vi.unstubAllEnvs();
  options.recurse=true;
  const group=ordinary ? queue.slice(6,8) : queue.slice(4,6);
  const custom_id='ps:interrupted', body={model,service_tier:'flex',input:[{role:'user',
    content:group.flatMap(image=>[{type:'input_text',text:JSON.stringify({filename:path.basename(image)})},{type:'input_image',image_url:'synthetic'}])}]};
  const claim=path.join(root,'tickets','flex-v1-'+digest([group,fault==='repair'])+'.json');
  const input=path.join(root,'inputs','ps_interrupted.jsonl');
  await writeFile(claim,JSON.stringify({role:fault==='unknown'?'other':role,digest:digest([custom_id,body])}));
  if(fault==='changed')body.model='other';
  if(fault!=='absent')await writeFile(input,JSON.stringify({custom_id,body})+'\n');
  if(fault==='ledger')await writeFile(path.join(root,'jobs.ndjson'),JSON.stringify({custom_id,event:'tier_mismatch'})+'\n');
  if(fault==='ticket')await writeFile(path.join(root,'tickets','ps_interrupted.ticket.json'),'{}');
  if(fault==='status'){await mkdir(path.join(root,'status'),{recursive:true});await writeFile(path.join(root,'status','ps_interrupted.status.json'),'{}');}
  if(fault==='partial')await rm(group[1]);
  if(fault==='altered manifest')await writeFile(saved,(await readFile(file,'utf8'))+' ');
  return {root,claim,input,saved};
}

it('resumes a migrated queue with the ordinary command and files only intact unclaimed groups',async()=>{
  const {root,claim,input,saved}=await interruption();
  const files=[claim,input,saved,path.join(root,'queued-order-v1.json')];
  const before=await Promise.all(files.map(f=>readFile(f,'utf8')));
  await expect(run()).rejects.toMatchObject({code:'FLEX_HELD',blockedCount:4});
  // Workers can prepare in parallel. Group membership and order within each group stay fixed.
  expect(create.mock.calls.map(([body])=>body.input.at(-1).content.map(x=>x.text))).toEqual(expect.arrayContaining([
    ['0.jpg','3.jpg'],['4.jpg','5.jpg'],['8.jpg','9.jpg'],['10.jpg','11.jpg'],['12.jpg']]));
  expect(create).toHaveBeenCalledTimes(5);
  expect((await readdir(dir)).filter(n=>n.endsWith('.jpg')).sort()).toEqual(['1.jpg','2.jpg','6.jpg','7.jpg']);
  expect((await readdir(path.join(dir,'_keep'))).filter(n=>n.endsWith('.jpg'))).toHaveLength(9);
  await expect(run()).rejects.toMatchObject({code:'FLEX_HELD',blockedCount:4});
  expect(create).toHaveBeenCalledTimes(5);
  expect(await Promise.all(files.map(f=>readFile(f,'utf8')))).toEqual(before);
});
it('persists an explicitly bound legacy hold for future ordinary invocations',async()=>{
  const {saved}=await interruption();
  expect(JSON.parse(await readFile(saved,'utf8')).hold).toEqual(['1.jpg','2.jpg']);
  await expect(run()).rejects.toMatchObject({code:'FLEX_HELD',blockedCount:4});
});
it.each(['changed','absent','unknown','repair','partial','ledger','ticket','status','altered manifest'])('does not isolate ambiguous evidence — %s',async fault=>{
  await interruption({fault});
  await expect(run()).rejects.toThrow(/Uncertain|Partial|Changed Flex|prior hold/i);
  expect(create).not.toHaveBeenCalled();
});
it('rejects another writer while a Flex call is in flight and releases the lock on exit',async()=>{
  await photos(5);
  const gate1=gate(),started=gate();
  intercept=i=>{if(i===1){started.release();return gate1.done;}};
  const first=run();
  try{
    await started.done;
    await expect(run()).rejects.toMatchObject({code:'FLEX_BUSY'});
  }finally{gate1.release();await first;}
  await run();
  expect(create).toHaveBeenCalledTimes(5);
});

it('stops at a missing held level instead of silently entering the next round',async()=>{
  await interruption();
  await mkdir(path.join(dir,'_keep'));
  for (let i=0;i<13;i++) await rm(path.join(dir,i+'.jpg'));
  await writeFile(path.join(dir,'_keep','other.jpg'),'photo');
  await expect(run()).rejects.toThrow(/Missing prior hold image/);
  expect(create).not.toHaveBeenCalled();
});

it.each(['reader','seed','probe'])('isolates a complete interrupted %s and warms a fresh cache',async role=>{
  await interruption({ordinary:true,role});
  await expect(run()).rejects.toMatchObject({code:'FLEX_HELD',blockedCount:2});
  expect((await readdir(dir)).filter(n=>n.endsWith('.jpg')).sort()).toEqual(['6.jpg','7.jpg']);
  expect(create).toHaveBeenCalledTimes(6);
  expect((await ledger()).filter(e=>e.event==='completed').map(e=>e.cache_role))
    .toEqual(['seed','probe','reader','reader','reader','reader']);
});

it.each([1,4])('pauses with %i worker(s), files in-flight work once and resumes normally',async workers=>{
  await photos(10);
  const p=providers(),first=gate(),go=gate();
  intercept=i=>{if(i===1){first.release();return go.done;}};
  if (workers===1) {
    const queue=Array.from({length:10},(_,i)=>path.join(dir,i+'.jpg'));
    await p.startFlex({...options,queue,levelDir:path.join(dir,'_level-001')});
  }
  const onFlexWindow=vi.fn();
  const task=triageDirectory({...options,workers,provider:p,onFlexWindow});
  await Promise.race([first.done,task]);
  try { onFlexWindow.mock.calls[0][0].pause(); } finally { go.release(); }
  await expect(task).rejects.toMatchObject({code:'FLEX_PAUSED'});
  expect(onFlexWindow).toHaveBeenLastCalledWith(undefined);
  expect(create).toHaveBeenCalledTimes(1);
  expect((await readdir(path.join(dir,'_keep'))).filter(n=>n.endsWith('.jpg'))).toHaveLength(1);
  await run();
  expect(create).toHaveBeenCalledTimes(10);
  expect(new Set(create.mock.calls.map(([b])=>b.input.at(-1).content[0].text)).size).toBe(10);
});

it('reports a real response error even during a pause',async()=>{
  await photos(8);
  const p=providers();
  intercept=(i,r)=>{if(i===1){p.window.pause();r.service_tier='default';}};
  await expect(triageDirectory({...options,provider:p})).rejects.toMatchObject({code:'PROMPT_CACHE_TIER'});
  expect(create).toHaveBeenCalledTimes(1);
  await expect(run()).rejects.toThrow(/Uncertain/);
  expect(create).toHaveBeenCalledTimes(1);
});

async function closeoutFixture() {
  dir=options.dir=await (await import('node:fs/promises')).realpath(dir);
  const {ensureArchiveLevel}=await import('../src/archive/ensureArchiveLevel.js');
  const {sha256}=await import('../src/core/knowledgeLive.js');
  const {root,claim,saved}=await interruption();
  const level=path.dirname(root);
  const names=['1.jpg','2.jpg','6.jpg','7.jpg'];
  await ensureArchiveLevel({levelDir:level,files:names.map(n=>path.join(dir,n))});
  const order=JSON.parse(await readFile(path.join(root,'queued-order-v1.json'),'utf8'));
  const group={used:names,apply:[...names],effort:'max',model,request:'fixture',response:'resp_a',
    evidence:digest(names),kind:'replacement',reply:{minutes:[{speaker:'A',text:'Why?'}],
      decisions:names.map((filename,i)=>({filename,decision:i%2?'aside':'keep',reason:'reason'}))}};
  const packet={version:1,level,order:digest(order),prior:sha256(await readFile(saved,'utf8')),groups:[group]};
  const {settle}=await import('../src/providers/settleFlex.js');
  return {root,level,packet,claim,group,close:(opts={})=>settle({packet,expected:digest(packet),...opts})};
}

it('closeout resumes a partly moved packet, honors claims and resumes ordinary work exactly once',async()=>{
  const {level,claim,close}=await closeoutFixture();
  const {moveWorkingFile}=await import('../src/storage/materialize.js');
  const old=await readFile(claim,'utf8');
  expect(await close()).toMatchObject({count:4,applied:false});
  expect(await readdir(dir)).toContain('1.jpg');
  await mkdir(path.join(dir,'_keep'));
  await moveWorkingFile(path.join(dir,'1.jpg'),path.join(dir,'_keep/1.jpg'),'_keep');
  await close({apply:true});
  await close({apply:true});
  expect(await readFile(path.join(dir,'_aside/7.txt'),'utf8')).toBe('reason');
  expect((await readdir(dir)).filter(n=>n.startsWith('minutes-'))).toHaveLength(1);
  options.recurse=false;
  await run();
  expect(create).toHaveBeenCalledTimes(5);
  expect((await readdir(dir)).filter(n=>n.endsWith('.jpg'))).toHaveLength(0);
  await providers().assertFlexDrained(level);
  expect(await readFile(claim,'utf8')).toEqual(old);
  await writeFile(claim,'{}');
  await expect(providers().assertFlexDrained(level)).rejects.toThrow();
});
it.each(['missing','duplicate','archive','destination','minutes','order','decision','writer','digest'])('closeout rejects %s before moving anything',async fault=>{
  const {level,packet,group,close}=await closeoutFixture();
  if(fault==='missing') group.apply.pop();
  if(fault==='duplicate') group.apply.push('6.jpg');
  if(fault==='archive') await writeFile(path.join(level,'7.jpg'),'different');
  if(fault==='destination') {await mkdir(path.join(dir,'_keep'));await writeFile(path.join(dir,'_keep/7.jpg'),'different');}
  if(fault==='minutes') group.reply.minutes=[];
  if(fault==='order') packet.order=digest('other');
  if(fault==='decision') group.reply.decisions.pop();
  const attempt=()=>close({apply:true,...(fault==='digest'?{expected:'bad'}:{})});
  if(fault==='writer') await providers().withLevelLock(level,model,()=>expect(attempt()).rejects.toMatchObject({code:'FLEX_BUSY'}));
  else await expect(attempt()).rejects.toThrow();
  expect((await readdir(dir)).filter(n=>n.endsWith('.jpg'))).toHaveLength(13);
  expect(create).not.toHaveBeenCalled();
});

it.each(['archive id','lost review','lost seal','changed receipt','returned file'])('closeout fails closed on %s',async fault=>{
  const {level,root,close}=await closeoutFixture();
  const key=(await import('../src/core/knowledgeLive.js')).sha256('1.jpg');
  const entry=base=>path.join(base,'.photo-materialization',key.slice(0,2),key+'.json');
  if(fault==='archive id'){
    const file=entry(level),state=JSON.parse(await readFile(file));
    state.current.destination.ino='2';
    await writeFile(file,JSON.stringify(state));
    await expect(close({apply:true})).rejects.toThrow();
    return;
  }
  await close({apply:true});
  if(fault==='lost review') await rm(path.join(root,'flex-review-v1.json'));
  if(fault==='lost seal') await rm(path.join(root,'flex-settled-v1.json'));
  if(fault==='changed receipt') await writeFile(entry(path.join(dir,'_keep')),'{}');
  if(fault==='returned file')await writeFile(path.join(dir,'1.jpg'),'unexpected');
  await expect(run()).rejects.toThrow();
  expect(create).not.toHaveBeenCalled();
});
it('closeout still allows subsequent keep rounds after original keep files move again',async()=>{
  const {level,close}=await closeoutFixture();
  await close({apply:true});
  options.recurse=false;
  await run();
  await rm(path.join(dir,'_keep/1.jpg'));
  await providers().assertFlexDrained(level);
  expect(create).toHaveBeenCalledTimes(5);
});

it('consumes an immutable provider plan through the final partial group without shifting the plan',async()=>{
  await photos(11);
  const p=providers(), start=p.startFlex.bind(p);
  let order;
  p.startFlex=async opts=>{order=Object.freeze(await start(opts));return order;};
  await triageDirectory({...options,provider:p,batchSize:2});
  expect(order.length).toBe(11);
  const submitted=create.mock.calls.flatMap(([body])=>body.input.at(-1).content.map(row=>row.text));
  expect(submitted.sort()).toEqual(order.map(file=>path.basename(file)).sort());
  expect(create).toHaveBeenCalledTimes(6);
});

// A new reader can fail after the previous migration has already been settled.
async function lateReader(kind='520') {
  const {root,level,packet,close}=await closeoutFixture();
  await close({apply:true});
  const base=await readFile(path.join(root,'flex-settled-v1.json'),'utf8');
  const {queue}=JSON.parse(await readFile(path.join(root,'queued-order-v1.json')));
  const files=queue.slice(6,8), used=files.map(f=>path.basename(f));
  const {ensureArchiveLevel}=await import('../src/archive/ensureArchiveLevel.js');
  await ensureArchiveLevel({levelDir:level,files});
  const request='ps:later',response='resp_later',custom_id=request;
  const body={model,service_tier:'flex',reasoning:{effort:'max'},input:[{role:'user',content:used.flatMap(filename=>
    [{type:'input_text',text:JSON.stringify({filename})},{type:'input_image',image_url:'synthetic'}])}]};
  const claim=path.join(root,'tickets','flex-v1-'+digest([files,false])+'.json');
  await writeFile(claim,JSON.stringify({role:'reader',digest:digest([request,body])}));
  await writeFile(path.join(root,'inputs/ps_later.jsonl'),JSON.stringify({custom_id,body,method:'POST',url:'/v1/responses'}));
  const usage={input_tokens:4000,input_tokens_details:{cached_tokens:3000,cache_write_tokens:0}};
  const reply={minutes:[{speaker:'A',text:'Next?'}],decisions:used.map(filename=>({filename,decision:'aside',reason:'valid'}))};
  const raw={id:response,model,status:'completed',service_tier:'flex',usage,output_text:JSON.stringify(reply)};
  const common={custom_id,endpoint:'/v1/responses',service_tier:'flex',cache_role:'reader'};
  const row=kind==='520'?{...common,event:'submit_error',status:520}:
    {...common,event:'completed',status:'completed',batch_id:response,usage};
  if(kind!=='520'){
    for(const sub of ['status','results'])await mkdir(path.join(root,sub),{recursive:true});
    await writeFile(path.join(root,'tickets/ps_later.ticket.json'),JSON.stringify({...row,model,required_cached_tokens:2000,used_images:used}));
    await writeFile(path.join(root,'status/ps_later.status.json'),JSON.stringify({id:response,status:'completed',service_tier:'flex',usage}));
    await writeFile(path.join(root,'results/'+response+'.jsonl'),JSON.stringify({custom_id,response:{status_code:200,body:raw}}));
  }
  const log=path.join(root,'jobs.ndjson');
  await writeFile(log,JSON.stringify(row)+'\n');
  const requestDigest=digest([custom_id,body]);
  const approval=digest('review');
  const proof={custom_id,digest:requestDigest,approval};
  const replacement={claim:proof,receipt:{approval,claimHash:digest(proof),responseHash:digest(raw),status:200,id:response},text:JSON.stringify(raw)};
  const group={used,apply:[...used],effort:'max',model,request,response,requestDigest,replacement,kind:kind==='520'?'replacement':'recovered',
    evidence:digest(raw),reply,raw};
  const review={...packet,version:2,groups:[group]};
  const {settle}=await import('../src/providers/settleFlex.js');
  return {level,root,files,base,group,log,row,claim,review,submit:(apply=false)=>settle({packet:review,expected:digest(review),apply})};
}
it.each(['520','saved'])('keeps an exact %s reader behind the gate and drains the rest',async kind=>{
  const {files}=await lateReader(kind);
  await expect(run()).rejects.toMatchObject({code:'FLEX_HELD',blockedCount:2});
  expect(create).toHaveBeenCalledTimes(4);
  expect((await readdir(dir)).filter(n=>n.endsWith('.jpg')).sort()).toEqual(files.map(f=>path.basename(f)));
});
it.each(['520','saved'])('seals a later %s review without replacing a prior settlement',async kind=>{
  const {root,level,base,submit,files,claim}=await lateReader(kind);
  expect(await submit()).toMatchObject({count:2,applied:false});
  const {moveWorkingFile}=await import('../src/storage/materialize.js');
  await moveWorkingFile(files[0],path.join(dir,'_aside',path.basename(files[0])),'_aside');
  expect(await submit(true)).toMatchObject({count:2,applied:true});
  expect(await submit(true)).toMatchObject({count:2,applied:true});
  expect(await readFile(path.join(root,'flex-settled-v1.json'),'utf8')).toEqual(base);
  expect(create).not.toHaveBeenCalled();
  options.recurse=false;
  await run();
  expect(create).toHaveBeenCalledTimes(4);
  await providers().assertFlexDrained(level);
  await writeFile(claim,'{}');
  await expect(providers().assertFlexDrained(level)).rejects.toThrow();
});
it.each(['repeat','unknown','usage','vote','wire','order','receipt','journal','receipt id','payment','claim binding'])('blocks changed later evidence before settlement for %s',async fault=>{
  const {group,row,log,submit,files}=await lateReader(fault==='usage'?'saved':'520');
  if(fault==='journal')await writeFile(path.join(path.dirname(log),'flex-review-v2-'+digest('earlier')+'.json'),'{}');
  if(fault==='receipt id')group.replacement.receipt.id='resp_different';
  if(fault==='claim binding')group.requestDigest=digest('other');
  if(fault==='payment')await writeFile(log,JSON.stringify({...row,message:'Billing hard limit'}));
  if(fault==='repeat')await writeFile(log,JSON.stringify(row)+'\n'+JSON.stringify(row));
  if(fault==='unknown')await writeFile(log,JSON.stringify({...row,status:500}));
  if(fault==='usage')await writeFile(log,JSON.stringify({...row,usage:{}}));
  if(fault==='vote')group.reply.decisions[0].decision='keep';
  if(fault==='wire')group.request='ps:another';
  if(fault==='order')group.used.reverse();
  if(fault==='receipt')group.evidence=digest({});
  await expect(submit(true)).rejects.toThrow();
  expect((await readdir(dir)).filter(n=>files.includes(path.join(dir,n)))).toHaveLength(2);
  expect(create).not.toHaveBeenCalled();
});

it('resumes only the matching unsealed v2 journal and detects a missing review',async()=>{
  const {root,review,submit}=await lateReader();
  const file=path.join(root,'flex-review-v2-'+digest(review)+'.json');
  await writeFile(file,JSON.stringify(review));
  await expect(run()).rejects.toThrow(/unfinished/i);
  await submit(true);
  await rm(file);
  await expect(run()).rejects.toThrow();
  expect(create).not.toHaveBeenCalled();
});
