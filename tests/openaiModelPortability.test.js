import {expect, it} from 'vitest';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import Provider from '../src/providers/openai-batch.js';
import {buildPrompt} from '../src/templates.js';
import {finalizeCurators} from '../src/core/finalizeCurators.js';
import {verifiedRead, queuedCachePolicy} from '../src/core/openaiProfiles.js';
import observations from '../evals/openai-cache-observations.json';

const routes = {'gpt-6.3-astra':'batch', 'gpt-6.2-sol':'batch', 'gpt-6.1-terra':'flex', 'gpt-6-luna':'flex'};
const panel = Array.from({length:9}, (_,i) => 'Reviewer '+i);
const contextText = 'Synthetic exhibition notes. '.repeat(510);
const names = Array.from({length:30}, (_,i) => 'frame-'+i+'.jpg');

it('changes only the model or Luna effort on the real launcher with three cacheable groups', async () => {
  const cwd = await mkdtemp(path.join(tmpdir(),'portability '));
  try {
    const script = fileURLToPath(new URL('../photo-select-here.sh',import.meta.url));
    const env = {PATH:path.dirname(process.execPath)+':'+process.env.PATH, HOME:cwd,
      NVM_DIR:cwd, DOTENV_CONFIG_PATH:path.join(cwd,'absent')};
    await writeFile(path.join(cwd,'brief.txt'),contextText);
    for (const name of names) await writeFile(path.join(cwd,name),'unopened');
    const args = [script,'--preflight','--dir',cwd,'--provider','openai-batch','--workers','64','--batch-size','10','--curators',panel.join(', '),'--context',path.join(cwd,'brief.txt'),'--model'];
    const run = (model,effort='xhigh') => promisify(execFile)('bash',
      [...args,model,'--reasoning-effort',effort],{cwd,env,timeout:15000});
    const sizes = new Set();
    for (const [model,transport] of Object.entries(routes)) {
      const {stdout,stderr} = await run(model);
      const plan = JSON.parse(stdout.trim().split('\n').at(-1));
      expect(plan).toMatchObject({model,transport,workers:64,batchSize:10,images:30,firstLevelRequests:3,
        effort:'xhigh',baseCurators:9,cacheable:true,requestsSent:0});
      expect(stdout+stderr).not.toContain('Synthetic exhibition notes');
      sizes.add(plan.prefixTokens);
    }
    const {stdout} = await run('gpt-6-luna','max');
    const maxPlan = JSON.parse(stdout.trim().split('\n').at(-1));
    expect(maxPlan).toMatchObject({model:'gpt-6-luna',effort:'max',transport:'flex',
      workers:64,batchSize:10,baseCurators:9,firstLevelRequests:3,cacheable:true,requestsSent:0});
    sizes.add(maxPlan.prefixTokens);
    expect(sizes.size).toBe(1);
    await expect(run('gpt-6-luna','maxx')).rejects.toMatchObject({code:1});
    await expect(run('gpt-6.2-sol','max')).rejects.toMatchObject({code:1});
    await expect(run('gpt-6-unreviewed-test')).rejects.toMatchObject({code:1});
    expect((await readdir(cwd)).sort()).toEqual([...names,'brief.txt'].sort());
  } finally { await rm(cwd,{recursive:true,force:true}); }
},30000);

it('keeps the rendered brief, panel, photo order and schema while isolating model keys',async()=>{
  const images = names.slice(0,10);
  const tags = images.map((file,i)=>({file,people:i<2?['Guest']:[]}));
  const {finalCurators:curators} = finalizeCurators(panel,tags);
  expect(curators).toEqual([...panel,'Guest']);
  const rendered = await buildPrompt(undefined,{images,curators,contextText});
  expect(rendered.prompt).toContain(contextText);
  expect(rendered.prompt).toContain(curators.join(', '));
  const provider = new Provider({client:{},helpers:{buildInput:async(instructions,used)=>({
    instructions,used,input:[{role:'user',content:tags.map(t=>({type:'input_text',text:JSON.stringify(t)}))}],
  })}});
  const keys = new Set();
  let baseline;
  for(const model of Object.keys(routes)){
    const input = {model,...rendered,images,curators,baseCuratorCount:9,reasoningEffort:'xhigh',verbosity:'low'};
    const {body,used,requiredCachedTokens,prefixTokens} = await provider.buildResponsesRequest(input);
    const [shared,suffix] = body.input[0].content;
    expect(used).toEqual(images);
    expect(shared.text+suffix.text).toBe(rendered.prompt);
    expect(shared.prompt_cache_breakpoint.mode).toBe('explicit');
    expect(body.prompt_cache_options).toMatchObject({mode:'explicit',ttl:'30m'});
    expect(requiredCachedTokens).toBe(Math.ceil(.95*prefixTokens));
    const common = {input:body.input,text:body.text,reasoning:body.reasoning};
    baseline ??= common;
    expect(common).toEqual(baseline);
    expect(body.prompt_cache_key).toBeTruthy();
    keys.add(body.prompt_cache_key);
  }
  expect(keys.size).toBe(4);
});

it('separates per-response reuse from jobs safe to advance, excluding pending trials',()=>{
  const min = Math.ceil(observations.prefixTokens*queuedCachePolicy.minimumReadFraction);
  const check = (cached, size) => verifiedRead({input_tokens:size+128,input_tokens_details:
    {cached_tokens:cached,cache_write_tokens:cached===0?size:0}},min);
  expect([min-1,min].map(n=>check(n,observations.prefixTokens))).toEqual([false,true]);
  const jobs = route => observations.trials.filter(t=>t.route===route && t.completed)
    .flatMap(t=>t.completed.map(row=>row.map(n=>check(n,t.billedPrefix))));
  const batch = jobs('batch');
  expect(batch).toHaveLength(9);
  expect(batch.filter(([s])=>s)).toHaveLength(6);
  const paired = batch.flatMap(([,a,b])=>[a,b]);
  expect(paired).toHaveLength(18);
  expect(paired.filter(Boolean)).toHaveLength(15);
  expect(batch.filter(([,a,b])=>a&&b)).toHaveLength(6);
  expect(jobs('flex').flat()).toEqual(Array(6).fill(true));
});
