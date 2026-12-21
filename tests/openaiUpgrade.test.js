import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { computeOutputBudget } from '../src/tokenEstimate.js';
import { buildPrompt } from '../src/templates.js';
import { countGithubTextTokens } from '../src/core/githubBrief.js';
import Provider from '../src/providers/openai-batch.js';

const model = 'gpt-6.3-astra';
const curators = Array.from({ length: 9 }, (_, i) => 'Reader ' + (i + 1));
const prefix = 'A room full of people. '.repeat(480);
const shared = countGithubTextTokens(prefix);
const usage = (read, total = shared) => ({
  input_tokens: total + 500, output_tokens: 42,
  input_tokens_details: { cached_tokens: read, cache_write_tokens: total - read },
});
let root, files, jobs, client, observed;
const helpers = { buildInput: async (instructions, used) => ({
  instructions, used, input: [{role:'user', content: used.map(() =>
    ({type:'input_image', image_url:'data:image/jpeg;base64,AA==', detail:'high'}))}],
}) };
function driver(options) {
  return new Provider({client, helpers, aggregationWindowMs: 5, pollIntervalMs: 0, ...options});
}
function submit(p, n = 4, overrides = {}) {
  return Promise.allSettled(Array.from({length:n}, (_,i) => p.submit({
    model, levelDir:root, curators, images:[i+'.jpg'], reasoningEffort:'xhigh',
    promptCachePrefix:prefix, prompt:prefix+'\nReview '+i+'.jpg', ...overrides,
  })));
}
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'ps-generation-'));
  files = []; jobs = []; observed = [];
  const reply = (body, i, tier) => ({
    id:'resp_'+i, status:'completed', model:body.model, service_tier:tier,
    usage:observed[i] ?? usage(i ? shared : 0),
    output_text:JSON.stringify({minutes:[],decisions:[{filename:i+'.jpg',decision:'keep',reason:'Test'}]}),
  });
  client = {
    files:{
      create:vi.fn(async ({file}) => {
        let bytes=''; for await (const chunk of file) bytes+=chunk;
        files.push(bytes.trim().split('\n').map(s=>JSON.parse(s)));
        return {id:'file_'+files.length};
      }),
      content:vi.fn(async id => ({text:async () => jobs[Number(id.slice(4))].map(({custom_id, body, i}) =>
        JSON.stringify({custom_id,response:{status_code:200, body:reply(body,i,'default')}})).reverse().join('\n')})),
    },
    batches:{
      create:vi.fn(async ({input_file_id}) => {
        const offset=jobs.flat().length;
        jobs.push(files[Number(input_file_id.slice(5))-1].map((row,i)=>({...row,i:i+offset})));
        return {id:'batch_'+(jobs.length-1),status:'validating'};
      }),
      retrieve:vi.fn(async id=>({id,status:'completed',output_file_id:'out_'+id.slice(6)})),
    },
    responses:{create:vi.fn(async body=>reply(body,client.responses.create.mock.calls.length-1,body.service_tier))},
  };
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(root,{recursive:true,force:true}); });

describe('local OpenAI model upgrade',()=>{
  it('keeps room for xhigh and clamps oversized configuration to the published limits',()=>{
    vi.stubEnv('PHOTO_SELECT_MAX_OUTPUT_TOKENS_CAP','500000');
    vi.stubEnv('PHOTO_SELECT_MODEL_CONTEXT_WINDOW','5000000');
    const b=computeOutputBudget({model,effort:'xhigh',estimatedInputTokens:580000,curatorCount:9});
    expect(b.limits.contextWindow).toBe(1050000);
    expect(b.maxOutputTokens).toBe(128000);
  });
  it('uses queued Responses and retains every curator, image and byte across twenty workers',async()=>{
    const p=driver();
    const requests=await Promise.all(Array.from({length:20},async (_,i)=>{
      const images=[i+'.jpg'];
      const rendered=await buildPrompt(undefined,{images,curators,contextText:prefix});
      return {levelDir:root,model,reasoningEffort:'xhigh',curators,images,...rendered};
    }));
    const results=await Promise.all(requests.map(request=>p.submit(request)));
    expect(client.responses.create).not.toHaveBeenCalled();
    expect(jobs.map(j=>j.length)).toEqual([1,1,18]);
    expect(client.files.content).toHaveBeenCalledTimes(3);
    for(const [i,row] of jobs.flat().entries()){
      expect(row.url).toBe('/v1/responses');
      expect(row.body).toMatchObject({model,reasoning:{effort:'xhigh'},text:{format:{strict:true}},
        prompt_cache_options:{mode:'explicit',ttl:'30m'}});
      expect(row.body.service_tier).toBeUndefined();
      expect(row.body.input[0].content.map(c=>c.text).join('')).toBe(
        (await buildPrompt(undefined,{images:[i+'.jpg'],curators,contextText:prefix})).prompt);
      expect(row.body.input[1].content[0].type).toBe('input_image');
      expect(JSON.parse((await p.collect(results[i])).raw).decisions[0].filename).toBe(i+'.jpg');
    }
    expect(await readFile(path.join(root,'.batch/jobs.ndjson'),'utf8')).toContain('"cache_role":"probe"');
  });
  it.each([model,'gpt-6.2-sol','gpt-6.2-astra','gpt-5.6-terra','gpt-6.1-terra'])(
    'stops %s after a one-token probe',async name=>{
      observed[1]=usage(1);
      const results=await submit(driver(),20,{model:name});
      expect(results[2].reason?.code).toBe('PROMPT_CACHE_PROBE_MISS');
      expect(jobs.flat().length+client.responses.create.mock.calls.length).toBe(2);
    });
  it('requires an actual Flex receipt on the eligible path',async()=>{
    client.responses.create.mockResolvedValueOnce({id:'wrong',status:'completed',service_tier:'default',usage:usage(0),output_text:'{}'});
    const result=await submit(driver(),4,{model:'gpt-5.6-terra'});
    expect(result[0].reason?.code).toBe('PROMPT_CACHE_TIER');
    expect(client.responses.create).toHaveBeenCalledTimes(1);
  });
  it('halts further reader partitions when a cache hit disappears',async()=>{
    observed[2]=usage(0);
    const results=await submit(driver({maxBatchRequests:2}),8);
    expect(results.at(-1).reason?.code).toBe('PROMPT_CACHE_READER_MISS');
    expect(jobs.map(j=>j.length)).toEqual([1,1,2]);
  });
  it('stops polling a cancelled Batch and preserves the partial output reference',async()=>{
    client.batches.retrieve
      .mockResolvedValueOnce({id:'batch_0',status:'cancelling'})
      .mockResolvedValueOnce({id:'batch_0',status:'cancelled',output_file_id:'partial'})
      .mockRejectedValue(new Error('Polling continued after terminal cancellation'));
    const results=await submit(driver());
    expect(results.every(r=>r.reason?.status==='cancelled')).toBe(true);
    expect(client.batches.retrieve).toHaveBeenCalledTimes(2);
    expect(client.batches.create).toHaveBeenCalledTimes(1);
    const id=jobs[0][0].custom_id;
    const status=JSON.parse(await readFile(path.join(root,'.batch/status',id+'.status.json'),'utf8'));
    expect(status).toMatchObject({id:'batch_0',status:'cancelled',output_file_id:'partial'});
  });
  it('never retries a lost create response on another endpoint or on restart',async()=>{
    client.batches.create.mockRejectedValueOnce(new Error('uncertain'));
    expect((await submit(driver())).every(r=>r.status==='rejected')).toBe(true);
    expect((await submit(driver())).every(r=>r.status==='rejected')).toBe(true);
    expect(client.batches.create).toHaveBeenCalledTimes(1);
    expect(client.batches.create.mock.calls[0][1]).toMatchObject({maxRetries:0});
  });
  it('recovers the original jobs after interrupted polling without another seed',async()=>{
    client.batches.retrieve.mockRejectedValueOnce(new Error('lost poll'));
    expect((await submit(driver())).every(r=>r.status==='rejected')).toBe(true);
    expect((await submit(driver())).every(r=>r.status==='fulfilled')).toBe(true);
    expect(jobs.map(j=>j.length)).toEqual([1,1,2]);
    expect(client.batches.retrieve.mock.calls.map(c=>c[0])).toEqual(['batch_0','batch_0','batch_1','batch_2']);
  });
  it.each([{reasoningEffort:'minimal'},{model:'gpt-6.9-test'}])('holds unsupported combinations %j before upload',async overrides=>{
    expect((await submit(driver(),4,overrides)).every(r=>r.status==='rejected')).toBe(true);
    expect(files).toHaveLength(0);
    expect(client.responses.create).not.toHaveBeenCalled();
  });
  it.each([model,'gpt-5.6-terra'])('stops %s on missing seed evidence',async name=>{
    observed[0]={input_tokens:4000};
    const results=await submit(driver(),4,{model:name});
    expect(results[3].reason?.code).toBe('PROMPT_CACHE_SEED_MISS');
    expect(jobs.length+client.responses.create.mock.calls.length).toBe(1);
  });
  it.each([['gpt-6.3-astra-fake','default'],[model,'flex'],[model,'priority']])('rejects unexpected identity %s or tier %s',async(returned,tier)=>{
    client.files.content.mockResolvedValueOnce({text:async()=>JSON.stringify({
      custom_id:jobs[0][0].custom_id,response:{status_code:200,body:{
        model:returned,service_tier:tier,status:'completed',output_text:'{}',usage:usage(0)}}})});
    const results=await submit(driver());
    expect(results.every(r=>r.status==='rejected')).toBe(true);
    expect(jobs).toHaveLength(1);
  });
  it('rechecks the next lone request instead of silently paying for another write',async()=>{
    const p=driver();
    await submit(p,1);
    observed[1]=usage(0);
    const [second]=await submit(p,1,{images:['different.jpg'],prompt:prefix+'other'});
    expect(second.reason?.code).toBe('PROMPT_CACHE_PROBE_MISS');
  });
  it('does not double-count paid work on a second collection',async()=>{
    await submit(driver());
    const replay=await submit(driver());
    expect(replay.every(r=>r.status==='fulfilled')).toBe(true);
    expect(jobs).toHaveLength(3);
    const entries=(await readFile(path.join(root,'.batch/jobs.ndjson'),'utf8')).trim().split('\n').map(JSON.parse);
    expect(entries.filter(e=>e.event==='completed')).toHaveLength(4);
  });
  it('stops a cached but misattributed probe before readers',async()=>{
    const content=client.files.content.getMockImplementation();
    client.files.content.mockImplementation(async id=>{
      const file=await content(id);
      return {text:async()=>(await file.text()).replace('1.jpg','wrong.jpg')};
    });
    const results=await submit(driver(),20);
    expect(results[2].reason?.code).toBe('INVALID_DECISIONS');
    expect(jobs).toHaveLength(2);
  });
  it('protects a cacheable prefix shorter than 4096 characters',async()=>{
    const p=driver();
    const small='🇺🇸 '.repeat(300);
    expect(countGithubTextTokens(small)).toBeGreaterThan(1024);
    const results=await Promise.allSettled([0,1,2].map((i)=>small+i).map((prompt,i)=>p.submit({
      levelDir:root,model,prompt,promptCachePrefix:small,images:[i+'.jpg'],curators,
    })));
    expect(results.map(r=>r.status)).toEqual(['fulfilled','fulfilled','fulfilled']);
    expect(jobs.map(group=>group.length)).toEqual([1,1,1]);
  });
  it('rejects too little remaining context before any request',async()=>{
    vi.stubEnv('PHOTO_SELECT_MODEL_CONTEXT_WINDOW','60000');
    expect((await submit(driver())).every(r=>r.status==='rejected')).toBe(true);
    expect(files).toHaveLength(0);
    expect(client.responses.create).not.toHaveBeenCalled();
  });
});
