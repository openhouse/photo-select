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
let root, files, jobs, client, observed, responseExtra;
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
  files = []; jobs = []; observed = []; responseExtra = [];
  const reply = (body, i, tier) => ({
    id:'resp_'+i, created_at:Math.floor(Date.now()/1000)-Math.max(0,162-i*162), ...responseExtra[i], status:'completed', model:body.model, service_tier:tier,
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

  const cold = (tokens = shared) => ({
    ...usage(0, tokens), input_tokens_details: {
      cached_tokens:0, cache_write_tokens:tokens,
      cache_write_tokens_details:{ttl_30m_tokens:tokens, ttl_12h_tokens:0},
    },
  });
  async function ledger() {
    return (await readFile(path.join(root,'.batch/jobs.ndjson'),'utf8')).trim().split('\n')
      .map(JSON.parse).filter(e=>e.event==='completed');
  }

  const sol = {model:'gpt-6.2-sol'};
  const paired = options => driver({solPairedProbe:true,...options});
  it.each(['warm','cold'])('checks two distinct Sol groups after a %s seed and limits readers to pairs',async start=>{
    observed[0]=start==='warm'?usage(shared):cold();
    const results=await submit(paired(),8,sol);
    expect(jobs.map(g=>g.length)).toEqual([1,2,2,2,1]);
    expect(jobs[1].map(r=>r.body.prompt_cache_options.comparison_response_id)).toEqual(['resp_0','resp_0']);
    expect(new Set(jobs.flat().map(r=>r.body.prompt_cache_key)).size).toBe(1);
    expect(results.map(r=>JSON.parse(r.value.completedResult.raw).decisions[0].filename))
      .toEqual(['0.jpg','1.jpg','2.jpg','3.jpg','4.jpg','5.jpg','6.jpg','7.jpg']);
    expect((await ledger()).map(e=>e.cache_role)).toEqual(['seed','paired_probe','paired_probe','reader','reader','reader','reader','reader']);
  });
  it.each([1,2])('charges both Sol probe rows and holds all readers when row %i rewrites',async miss=>{
    observed=[usage(shared),usage(shared),usage(shared)];
    observed[miss]=cold();
    responseExtra[miss]={prompt_cache_diagnostics:{type:'cache_hit'}};
    for(const p of [paired(),driver()]){
      const results=await submit(p,7,sol);
      expect(results.every(r=>r.reason?.code==='PROMPT_CACHE_PAIRED_PROBE_MISS')).toBe(true);
    }
    expect(jobs.map(g=>g.length)).toEqual([1,2]);
    expect((await ledger()).map(e=>e.verified)).toEqual([true,miss!==1,miss!==2]);
  });
  it('replays the measured Sol read sizes and ignores an unavailable diagnostic when usage proves reuse',async()=>{
    const large=' gallery'.repeat(543032);
    observed=Array(5).fill(usage(543066,543066));
    responseExtra[1]={prompt_cache_diagnostics:{type:'comparison_response_not_found'}};
    const results=await submit(paired(),5,{...sol,promptCachePrefix:large,prompt:large+' review'});
    expect(results.every(r=>r.status==='fulfilled')).toBe(true);
    expect(jobs.map(g=>g.length)).toEqual([1,2,2]);
    expect((await ledger()).map(e=>e.requiredCachedTokens)).toEqual(Array(5).fill(515881));
  },30000);
  it.each(['under threshold','duplicate response','missing ID','invalid decision'])(
    'stops the Sol pair before readers on %s even with a full first read',async problem=>{
      if(problem==='under threshold') observed[2]=usage(Math.ceil(shared*0.95)-1);
      if(problem==='duplicate response') responseExtra[2]={id:'resp_1'};
      if(problem==='missing ID') responseExtra[2]={id:undefined};
      if(problem==='invalid decision'){
        const content=client.files.content.getMockImplementation();
        client.files.content.mockImplementation(async id=>{
          const file=await content(id);
          return {text:async()=>(await file.text()).replace('2.jpg','other.jpg')};
        });
      }
      const results=await submit(paired(),6,sol);
      expect(results[3].status).toBe('rejected');
      expect(jobs.map(g=>g.length)).toEqual([1,2]);
      if (problem==='duplicate response' || problem==='missing ID') {
        for (const p of [paired(),driver()]) {
          expect((await submit(p,6,sol))[0].reason?.message).toMatch(/two distinct Sol probe responses/);
        }
        expect(jobs.map(g=>g.length)).toEqual([1,2]);
        const rows=(await ledger()).filter(e=>e.cache_role==='paired_probe');
        expect(rows).toHaveLength(2);
        expect(rows.every(e=>e.usage && !e.verified && e.cache_result==='invalid_receipt')).toBe(true);
      }
    });
  it('holds a partially recovered Sol pair and rejoins the complete job once without a new seed',async()=>{
    client.batches.retrieve.mockImplementationOnce(client.batches.retrieve.getMockImplementation())
      .mockRejectedValueOnce(Error('poll interrupted'));
    expect((await submit(paired(),5,sol))[0].reason.message).toContain('poll interrupted');
    expect((await submit(paired(),2,sol))[0].reason?.message).toMatch(/complete.*pair/i);
    expect(jobs.map(g=>g.length)).toEqual([1,2]);
    expect((await submit(paired(),5,sol)).every(r=>r.status==='fulfilled')).toBe(true);
    expect(jobs.map(g=>g.length)).toEqual([1,2,1,1]);
    expect(await ledger()).toHaveLength(5);
  });
  it('keeps a singleton when both comparison-bound Sol rows exceed the byte limit',async()=>{
    const first=await submit(paired({maxBatchRequests:1}),3,sol);
    expect(first.every(r=>r.status==='fulfilled')).toBe(true);
    const maxBatchInputBytes=jobs.slice(1).reduce((s,g)=>s+Buffer.byteLength(JSON.stringify(g[0].body)),0);
    const other=paired({maxBatchInputBytes});
    const next=await Promise.allSettled([3,4,5].map(i=>other.submit({
      ...sol,levelDir:path.join(root,'small'),curators,images:[i+'.jpg'],reasoningEffort:'xhigh',
      promptCachePrefix:prefix,prompt:prefix+'\nReview '+i+'.jpg',
    })));
    expect(next.every(r=>r.status==='fulfilled')).toBe(true);
    expect(jobs.map(g=>g.length)).toEqual([1,1,1,1,1,1]);
  });
  it('keeps the Sol singleton default and never manufactures a second probe row',async()=>{
    await submit(driver(),5,sol);
    expect(jobs.map(g=>g.length)).toEqual([1,1,3]);
  });
  it('uses only the two requested Sol groups when a pair would require buying another',async()=>{
    const results=await submit(paired(),2,sol);
    expect(results.every(r=>r.status==='fulfilled')).toBe(true);
    expect(jobs.map(g=>g.length)).toEqual([1,1]);
  });
  it.each([undefined, -1801, 60])('requires a fresh dated Sol seed before pairing, offset %s',async offset=>{
    responseExtra[0]={created_at:offset===undefined?undefined:Math.floor(Date.now()/1000)+offset};
    const results=await submit(paired(),4,sol);
    expect(results.every(r=>r.status==='fulfilled')).toBe(true);
    expect(jobs.map(g=>g.length)).toEqual([1,1,2]);
  });

  it('retains a warm read followed by a full 30m rewrite and never buys a dummy third job',async()=>{
    observed=[usage(shared), cold()];
    const results=await submit(driver(),2);
    expect(results.map(r=>r.status)).toEqual(['fulfilled','fulfilled']);
    expect(jobs).toHaveLength(2);
    expect((await ledger()).map(e=>[e.cache_role,e.verified,e.cache_result])).toEqual([
      ['seed',true,'read'],['probe',false,'rewrite'],
    ]);
    expect((await submit(driver(),2)).every(r=>r.status==='fulfilled')).toBe(true);
    expect(await ledger()).toHaveLength(2);
    expect(jobs).toHaveLength(2);
  });
  it('rejoins a lost recheck and gets a fresh single read before releasing more work',async()=>{
    observed=[usage(shared), cold()];
    const retrieve=client.batches.retrieve.getMockImplementation();
    client.batches.retrieve.mockImplementationOnce(retrieve).mockImplementationOnce(retrieve)
      .mockRejectedValueOnce(Error('lost poll'));
    expect((await submit(driver(),6))[0].reason.message).toContain('lost poll');
    expect(jobs.map(j=>j.length)).toEqual([1,1,1]);
    const finished=await submit(driver(),6);
    expect(finished.every(r=>r.status==='fulfilled')).toBe(true);
    expect(jobs.map(j=>j.length)).toEqual([1,1,1,1,2]);
    expect((await ledger()).map(e=>e.cache_role)).toEqual(['seed','probe','recheck','probe','reader','reader']);
    expect(jobs.map(j=>j[0].body.prompt_cache_options.comparison_response_id))
      .toEqual([undefined,'resp_0','resp_1','resp_2','resp_3']);
    expect(new Set(jobs.flat().map(row=>row.body.prompt_cache_key)).size).toBe(1);
  });
  it('releases readers only after an independently billed read, without skipping the original filenames',async()=>{
    observed=[usage(shared),cold(),usage(shared)];
    const results=await submit(driver(),6);
    expect(jobs.map(group=>group.length)).toEqual([1,1,1,3]);
    expect(results.map(r=>JSON.parse(r.value.completedResult.raw).decisions[0].filename))
      .toEqual(['0.jpg','1.jpg','2.jpg','3.jpg','4.jpg','5.jpg']);
    expect((await ledger()).map(e=>e.cache_role)).toEqual(['seed','probe','recheck','reader','reader','reader']);
  });
  it('can still collect the rewritten group after the validated seed group has moved',async()=>{
    observed=[usage(shared),cold()];
    await submit(driver(),2);
    const [remaining]=await submit(driver(),1,{images:['1.jpg'],prompt:prefix+'\nReview 1.jpg'});
    expect(remaining.status).toBe('fulfilled');
    expect(jobs).toHaveLength(2);
  });
  it('won’t release readers from an expired read, even if its counters were high',async()=>{
    responseExtra[1]={created_at:Math.floor(Date.now()/1000)-1801};
    observed=[cold(),usage(shared),usage(1)];
    const results=await submit(driver(),9);
    expect(jobs.map(group=>group.length)).toEqual([1,1,1]);
    expect(results.at(-1).reason?.code).toBe('PROMPT_CACHE_PROBE_MISS');
  });
  it('rejects contradictory paid lifetime breakdowns before further work',async()=>{
    observed=[cold()];
    observed[0].input_tokens_details.cache_write_tokens_details.ttl_30m_tokens=1;
    expect((await submit(driver()))[0].reason?.code).toBe('PROMPT_CACHE_SEED_MISS');
    expect(jobs).toHaveLength(1);
  });
  it('never allows a different group to replace an uncertain recheck, even on a fresh provider',async()=>{
    observed=[usage(shared),cold()];
    const create=client.batches.create.getMockImplementation();
    client.batches.create.mockImplementationOnce(create).mockImplementationOnce(create)
      .mockRejectedValueOnce(Error('uncertain recheck'));
    expect((await submit(driver(),4))[0].reason?.message).toContain('uncertain recheck');
    const [next]=await submit(driver(),1,{images:['4.jpg'],prompt:prefix+'next'});
    expect(next.reason?.message).toContain('Reconcile the original cache recheck');
    expect(files).toHaveLength(3);
  });
  it('holds a malformed rewrite and never spends on a recheck for the wrong photo',async()=>{
    observed=[usage(shared),cold()];
    const content=client.files.content.getMockImplementation();
    client.files.content.mockImplementation(async id=>{
      const file=await content(id);
      return {text:async()=>(await file.text()).replace('1.jpg','wrong.jpg')};
    });
    expect((await submit(driver(),6))[0].reason?.code).toBe('INVALID_DECISIONS');
    expect(jobs).toHaveLength(2);
  });
  it('holds a second rewrite on replay without a fourth charge',async()=>{
    observed=[usage(shared), cold(), cold()];
    for(let i=0;i<2;i++){
      expect((await submit(driver(),20))[3].reason?.code).toBe('PROMPT_CACHE_RECHECK_MISS');
    }
    expect(jobs).toHaveLength(3);
    expect(await ledger()).toHaveLength(3);
  });
  it('keeps the rewrite limit after a fresh provider starts with the next group',async()=>{
    observed=[usage(shared),cold(),cold()];
    await submit(driver(),2);
    const [next]=await submit(driver(),1,{images:['2.jpg'],prompt:prefix+'next'});
    expect(next.reason?.code).toBe('PROMPT_CACHE_RECHECK_MISS');
    expect(jobs).toHaveLength(3);
  });
  it.each(['cold start','expired','short write','wrong lifetime','settings changed','missing breakdown'])(
    'stops on an ineligible probe write (%s)',async reason=>{
      observed=[reason==='cold start'?cold():usage(shared),cold(reason==='short write'?shared-1:shared)];
      if(reason==='expired') responseExtra[1]={created_at:Math.floor(Date.now()/1000)+1800};
      if(reason==='settings changed') responseExtra[1]={prompt_cache_diagnostics:{type:'cache_miss',reason:'model_changed'}};
      if(reason==='missing breakdown') observed[1]=usage(0);
      if(reason==='wrong lifetime') observed[1].input_tokens_details.cache_write_tokens_details={ttl_12h_tokens:shared,ttl_30m_tokens:0};
      expect((await submit(driver()))[3].reason?.code).toBe('PROMPT_CACHE_PROBE_MISS');
      expect(jobs).toHaveLength(2);
    });
  it('trusts response usage over envelope counters and a diagnostic hit, records the whole accepted job',async()=>{
    const content=client.files.content.getMockImplementation();
    client.files.content.mockImplementation(async id=>{
      const file=await content(id);
      return {text:async()=>(await file.text()).split('\n').map(line=>{
        const row=JSON.parse(line);
        if(row.response.body.id==='resp_2'){
          row.response.usage=usage(shared);
          row.response.body.usage=usage(0);
          row.response.body.prompt_cache_diagnostics={type:'cache_hit'};
        }
        return JSON.stringify(row);
      }).join('\n')};
    });
    expect((await submit(driver({maxBatchRequests:2}),8))[6].reason?.code).toBe('PROMPT_CACHE_READER_MISS');
    expect((await ledger()).map(e=>e.verified)).toEqual([true,true,false,true]);
    expect(jobs).toHaveLength(3);
  });
  it('caps long-context exposure while preserving the complete photo groups and changing people',async()=>{
    const large=' gallery'.repeat(273000);
    observed=[cold(273000),...Array(10).fill(usage(273000,273000))];
    const p=driver();
    const results=await Promise.all(Array.from({length:11},(_,i)=>p.submit({
      model,levelDir:root,curators:[...curators,'Guest '+i],images:[i+'.jpg'],
      promptCachePrefix:large,prompt:large+' Guest '+i,
    })));
    expect(results).toHaveLength(11);
    expect(jobs.map(j=>j.length)).toEqual([1,1,2,4,3]);
    expect(jobs.flat().map(j=>j.body.input[0].content[1].text)).toEqual(Array.from({length:11},(_,i)=>' Guest '+i));
  },30000);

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
