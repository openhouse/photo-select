import {it,expect,beforeEach,afterEach} from 'vitest';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import Provider,{previewBatch} from '../src/providers/openai-batch.js';
import {countGithubTextTokens} from '../src/core/githubBrief.js';
import * as profiles from '../src/core/openaiProfiles.js';

const luna='gpt-6-luna', sol='gpt-6.2-sol';
const prefix='Curators in a quiet room. '.repeat(460);
const tokens=countGithubTextTokens(prefix);
let root, uploads, groups, requests, mutate, active, peak;
beforeEach(async()=>{
  root=await mkdtemp(path.join(tmpdir(),'ps-plan-'));
  uploads=[]; groups=[]; requests=[]; mutate=()=>{}; active=peak=0;
});
afterEach(()=>rm(root,{recursive:true,force:true}));

it('uses the same admission rules for a stale read, a worker ceiling and a limited budget',()=>{
  const plan=(extras={})=>profiles.planWave({model:luna,workers:8,budgetUSD:'1',remaining:8,now:1800000000000,
    prior:{created:1799999999},previous:2,key:true,...extras});
  expect(plan()).toMatchObject({role:'reader',width:4});
  expect(plan({workers:1}).width).toBe(1);
  expect(plan({budgetUSD:'0.3265'}).width).toBe(2);
  expect(plan({prior:{created:1799998200}})).toMatchObject({role:'probe',width:1});
  expect(()=>plan({now:1830000000000})).toThrow();
});
it('quotes each tier at the 272k boundary and counts reasoning once',()=>{
  const usage={input_tokens:272000,output_tokens:100,output_tokens_details:{reasoning_tokens:80},
    input_tokens_details:{cached_tokens:100000,cache_write_tokens:100000}};
  expect(profiles.chargeUSD?.(luna,usage)).toBe(0.010375);
  expect(profiles.chargeUSD?.(sol,{...usage,input_tokens:272001})).toBe(0.404752);
  expect(()=>profiles.chargeUSD(sol,{...usage,input_tokens:1000})).toThrow();
  expect(()=>profiles.chargeUSD('gpt-unknown',usage)).toThrow();
});

it('shows the authorized route even for a short tail, with no image decoding or uploads',async()=>{
  for(let i=0;i<11;i++)await writeFile(path.join(root,i+'.jpg'),'unopened');
  const args={dir:root,contextText:prefix,curators:['C'],workers:64,batchSize:10,model:luna,reasoningEffort:'xhigh',budgetUSD:'1'};
  const plan=await previewBatch(args);
  expect(plan).toMatchObject({requestsSent:0,transport:'flex',sharedPlan:{mode:'capped',groups:2,tailImages:1,firstWidth:1}});
  expect(plan.sharedPlan.reservePerRequestUSD).toBeGreaterThan(.115);
  expect(plan.sharedPlan.allWritesUSD).toBeGreaterThan(0);
  await expect(previewBatch({...args,budgetUSD:'0.001'})).rejects.toThrow(/budget/i);
});

const helpers={buildInput:async (instructions,used)=>({instructions,used,input:[]})};
async function answer(body,tier){
  const i=requests.push(body)-1;
  peak=Math.max(peak,++active);
  await new Promise(resolve=>setTimeout(resolve,15));
  active--;
  const filename=body.input[0].content[1].text.trim();
  const reply={id:'resp_'+i,status:'completed',model:body.model,service_tier:tier,created_at:Math.floor(Date.now()/1000),
    usage:{input_tokens:tokens+50,output_tokens:34,input_tokens_details:{cached_tokens:i?tokens:0,cache_write_tokens:i?0:tokens}},
    output_text:JSON.stringify({minutes:[{speaker:'C',text:'Which next?'}],decisions:[{filename,decision:'keep',reason:'Light'}]})};
  mutate(reply,i);
  return reply;
}
function driver(model,budgetUSD='100'){
  const client={
    responses:{create:body=>answer(body,'flex')},
    files:{create:async({file})=>{let bytes='';for await(const b of file)bytes+=b;
      return {id:uploads.push(bytes.trim().split('\n').map(JSON.parse))-1};},
      content:async id=>({text:async()=> (await Promise.all(groups[Number(id)].map(async row=>JSON.stringify({
        custom_id:row.custom_id,response:{status_code:200,body:await answer(row.body,'batch')}})))).reverse().join('\n')})},
    batches:{create:async({input_file_id})=>({id:String(groups.push(uploads[input_file_id])-1)}),
      retrieve:async id=>({id,status:'completed',output_file_id:id})}};
  const p=new Provider({client,helpers,aggregationWindowMs:4,pollIntervalMs:0});
  p.sharedPlan={dir:root,budgetUSD,workers:64};
  return (n=8,start=0,context=prefix)=>Promise.allSettled(Array.from({length:n},(_,i)=>p.submit({
    levelDir:path.join(root,'_level-001'),model,curators:['C'],minutesMin:1,images:[(i+start)+'.jpg'],
    promptCachePrefix:context,prompt:context+'\n'+(i+start)+'.jpg',reasoningEffort:'xhigh'})));
}

it.each([luna,sol])('bounds waves, resumes saved results, rejects changed inputs on %s',async model=>{
  const results=await driver(model)();
  expect(results.map(r=>r.status)).toEqual(Array(8).fill('fulfilled'));
  expect(peak).toBe(4);
  if(model===sol)expect(groups.map(g=>g.length)).toEqual([1,1,2,4]);
  expect((await driver(model)()).every(r=>r.status==='fulfilled')).toBe(true);
  expect((await driver(model)(1,0,prefix+'extra'))[0].status).toBe('rejected');
  expect(requests).toHaveLength(8);
});
it.each([luna,sol])('stops after a split reader wave and keeps all four billed records on %s',async model=>{
  mutate=(r,i)=>{if(i===2)r.usage.input_tokens_details.cached_tokens=0;};
  const rows=await driver(model)();
  expect(rows.at(-1).reason?.code).toBe('PROMPT_CACHE_READER_MISS');
  expect(requests).toHaveLength(4);
  const log=await readFile(path.join(root,'_level-001/.batch/jobs.ndjson'),'utf8');
  expect(log.trim().split('\n').map(JSON.parse).filter(r=>r.event==='completed')).toHaveLength(4);
});
it('sizes the next wave from unspent funds and remembers charges across restarts',async()=>{
  // Luna reserves 922k input at $0.125/M and 128k output at $0.375/M.
  const rows=await driver(luna,'0.16325')(4);
  expect(rows.at(-1).reason?.message).toMatch(/budget/i);
  expect(requests).toHaveLength(1);
  expect((await driver(luna,'0.16325')(4)).at(-1).reason?.message).toMatch(/budget/i);
  expect(requests).toHaveLength(1);
});
it('protects a run from changed budget or model',async()=>{
  const d=driver(luna);
  await d(3);
  expect((await driver(sol)(1,3))[0].status).toBe('rejected');
  expect((await driver(luna,'110')(1,3))[0].status).toBe('rejected');
  expect(requests).toHaveLength(3);
});
it.each([luna,sol])('stops after two invalid JSON responses without buying retries on restart on %s',async model=>{
  mutate=r=>{r.output_text='{'};
  for(let n=0;n<2;n++)expect((await driver(model)(4))[0].reason?.code).toBe('INVALID_JSON');
  expect(requests).toHaveLength(2);
});
it.each([luna,sol])('rejects the same receipt attributed to different groups on %s',async model=>{
  mutate=r=>{r.id='resp_duplicate';};
  expect((await driver(model)())[2].status).toBe('rejected');
  expect(requests).toHaveLength(2);
});
it.each([luna,sol])('holds missing write evidence on %s',async model=>{
  mutate=(r,i)=>{if(i===1)delete r.usage.input_tokens_details.cache_write_tokens;};
  expect((await driver(model)())[2].status).toBe('rejected');
  expect(requests).toHaveLength(2);
});
it('never sends an unaffordable group, even without preflight',async()=>{
  const rows=await driver(sol,'0.01')();
  expect(requests).toHaveLength(0);
  expect(rows[0].reason?.message).toMatch(/budget/i);
});
it('retains ambiguous Flex submissions across restart and never falls back',async()=>{
  mutate=()=>{throw Object.assign(Error('capacity'),{status:429});};
  for(let n=0;n<2;n++)expect((await driver(luna)())[0].status).toBe('rejected');
  expect(requests).toHaveLength(1);
  expect(uploads).toHaveLength(0);
});
it.each([luna,sol])('permits a single billed JSON repair and requires a closing question on %s',async model=>{
  mutate=(r,i)=>{if(!i)r.output_text='{'};
  expect((await driver(model)(1))[0].status).toBe('fulfilled');
  expect((await driver(model)(1))[0].status).toBe('fulfilled');
  expect(requests).toHaveLength(2);
  mutate=r=>{r.output_text=r.output_text.replace('next?','next.');};
  expect((await driver(model)(1,1))[0].status).toBe('rejected');
  expect(requests).toHaveLength(3);
});
