import {afterEach, expect, it, vi} from 'vitest';
import {mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import Provider from '../src/providers/openai-batch.js';
import {triageDirectory} from '../src/orchestrator.js';

vi.mock('../src/chatClient.js', async () => ({
  ...await vi.importActual('../src/chatClient.js'),
  prefetchPeople: async () => ({}), getPeople: async () => [],
}));

let dir;
afterEach(async()=>{ if (dir) await rm(dir,{recursive:true,force:true}); });

async function fixture(intercept, concurrency=1) {
  dir=await mkdtemp(path.join(tmpdir(),'reader-hold-'));
  const contextPath=path.join(dir,'context.md'), promptPath=path.join(dir,'prompt.hbs');
  const root=path.join(dir,'_level-001/.batch'), model='gpt-6-luna', sent=[];
  await writeFile(contextPath,'Stable source material. '.repeat(500));
  await writeFile(promptPath,'{{context}}\nReview {{images}}');
  for (let i=0;i<18;i++) await writeFile(path.join(dir,i+'.jpg'),'photo');
  const create=async (body,opts)=>{
    expect(opts.maxRetries).toBe(0);
    const names=body.input.at(-1).content.filter(c=>c.type==='input_text').map(c=>JSON.parse(c.text).filename);
    const i=sent.push(names);
    const reply={id:'resp_'+i,model,status:'completed',service_tier:'flex',
      usage:{input_tokens:7000,input_tokens_details:{cached_tokens:i===1?0:6000,cache_write_tokens:i===1?6000:0}},
      output_text:JSON.stringify({minutes:[{speaker:'A',text:'Next?'}],
        decisions:names.map(filename=>({filename,decision:'keep',reason:'ok'}))})};
    await intercept(i,reply);
    return reply;
  };
  const provider=new Provider({client:{responses:{create}},
    adaptiveOptions:{cacheKeyRequestsPerMinute:Infinity,initialConcurrency:concurrency,successesPerIncrease:100},
    helpers:{buildInput:async (instructions,used)=>({instructions,used,input:[{role:'user',content:used.flatMap(f=>[
      {type:'input_text',text:JSON.stringify({filename:path.basename(f)})},{type:'input_image',image_url:'synthetic'}])}]}),
      schemaForBatch:()=>({name:'Test',schema:{type:'object',properties:{}}})}});
  const run=()=>triageDirectory({dir,contextPath,promptPath,provider,model,workers:4,batchSize:2,
    reasoningEffort:'max',curators:['A'],recurse:true});
  return {root,sent,run};
}

const gateway=()=>Object.assign(Error('Unknown error'),{status:520});

it.each([1,4])('drains independent groups and leaves the whole invalid and uncertain groups untouched at concurrency %i',async concurrency=>{
  const {root,sent,run}=await fixture((i,reply)=>{
    if(i===3) reply.output_text='{"decisions":[]}';
    if(i===4) throw gateway();
  },concurrency);
  await expect(run()).rejects.toMatchObject({code:'FLEX_HELD',blockedCount:4});
  expect(sent).toHaveLength(9);
  expect(new Set(sent.flat()).size).toBe(18);
  const files=await readdir(dir);
  expect(files.filter(f=>f.endsWith('.jpg')).sort()).toEqual([...sent[2],...sent[3]].sort());
  expect(files.filter(f=>f.startsWith('minutes-'))).toHaveLength(7);
  expect((await readdir(path.join(dir,'_keep'))).filter(f=>f.endsWith('.jpg'))).toHaveLength(14);
  expect(await readdir(path.join(root,'results'))).toHaveLength(8);
  expect(JSON.parse(await readFile(path.join(root,'results/resp_3.jsonl'))).response.body.output_text).toBe('{"decisions":[]}');
  const rows=(await readFile(path.join(root,'jobs.ndjson'),'utf8')).trim().split('\n').map(JSON.parse);
  expect(rows.filter(r=>r.event==='submit_error')).toMatchObject([{status:520,cache_role:'reader'}]);
  const tickets=path.join(root,'tickets');
  const claims=await Promise.all((await readdir(tickets)).filter(n=>n.startsWith('flex-v1-')).map(async n=>JSON.parse(await readFile(path.join(tickets,n)))));
  expect(claims.filter(c=>!c.result)).toMatchObject([{role:'reader'},{role:'reader'}]);
});

it('closes admission on the third consecutive held reader',async()=>{
  const {sent,run}=await fixture(i=>{if(i>2 && i!==5) throw gateway();});
  await expect(run()).rejects.toMatchObject({code:'FLEX_READER_FAILURES'});
  expect(sent).toHaveLength(8);
  expect((await readdir(dir)).filter(f=>f.endsWith('.jpg'))).toHaveLength(12);
});

it.each([
  [1,'520',{status:520}], [2,'520',{status:520}], [3,'billing',{code:'BILLING_LIMIT'}],
  [3,'cache miss',{code:'PROMPT_CACHE_READER_MISS'}], [3,'other HTTP',{status:502}],
  [3,'unverified invalid',{code:'INVALID_DECISIONS'}],
])('holds admission immediately on request %i with %s',async(n,fault,expected)=>{
  const {sent,run}=await fixture((i,reply)=>{
    if(i!==n) return;
    if(fault==='cache miss') reply.usage.input_tokens_details.cached_tokens=0;
    else if(fault==='billing') throw Object.assign(gateway(),{error:{code:'insufficient_quota'}});
    else throw Object.assign(Error('failed'),expected);
  });
  await expect(run()).rejects.toMatchObject(expected);
  expect(sent).toHaveLength(n);
});

it('stops on an uncertain repair even after a verified probe',async()=>{
  const {sent,run}=await fixture((i,reply)=>{
    if(i===3) reply.output_text='{';
    if(i>3 && reply.output_text.includes('"filename":"'+sent[2][0]+'"')) throw gateway();
  });
  await expect(run()).rejects.toMatchObject({status:520});
  expect(sent.filter(group=>group[0]===sent[2][0])).toHaveLength(2);
});

it('fails closed if the saved reader output differs from the invalid reply',async()=>{
  const {sent,run}=await fixture((i,reply)=>{
    if(i!==3) return;
    reply.output_text='{"decisions":[]}';
    reply.toJSON=()=>({...reply,output_text:'{}'});
  });
  await expect(run()).rejects.toThrow(/Unverified reader result/);
  expect(sent).toHaveLength(3);
});
