import {it, expect} from 'vitest';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {mkdtemp, rm, writeFile, readdir} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

it('shows the explicit Sol pair exposure in the launcher and rejects the flag for other models',async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'ps sol '));
  try {
    const script=fileURLToPath(new URL('../photo-select-here.sh',import.meta.url));
    const context=path.join(root,'context.txt');
    await writeFile(context,'test input '.repeat(900));
    for(const file of ['a.jpg','b.jpg','c.jpg'])await writeFile(path.join(root,file),'unopened');
    const run=model=>promisify(execFile)('bash',[script,'--preflight','--provider','openai-batch',
      '--sol-paired-probe','--workers','3','--batch-size','1','--model',model,'--context',context],
      {cwd:root,env:{PATH:process.env.PATH,HOME:root,NVM_DIR:root,DOTENV_CONFIG_PATH:path.join(root,'absent')}});
    const plan=JSON.parse((await run('gpt-6.2-sol')).stdout.trim().split('\n').at(-1));
    expect(plan).toMatchObject({requestsSent:0,firstLevelRequests:3,cachePolicy:{probeLimit:2,longContextReaderLimit:2}});
    expect(plan.prefixOnlyUSD.seedAndPairWrites).toBeCloseTo(plan.prefixOnlyUSD.write*3,8);
    await expect(run('gpt-6-luna')).rejects.toMatchObject({code:1});
    expect((await readdir(root)).sort()).toEqual(['a.jpg','b.jpg','c.jpg','context.txt']);
  } finally {await rm(root,{recursive:true,force:true});}
},30000);

it('preflights a complete large context through the checkout launcher before archive or network',async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'ps check '));
  try {
    const script=fileURLToPath(new URL('../photo-select-here.sh',import.meta.url));
    const context=path.join(root,'brief.md');
    await writeFile(context,'private detail '.repeat(271500));
    await writeFile(path.join(root,'sample.jpg'),'unopened');
    const args=['--provider','openai-batch','--model','gpt-6.3-astra','--reasoning-effort','xhigh',
      '--workers','20','--verbose','--curators','A,B,C,D,E,F,G,H,I','--context',context,'--preflight'];
    const env={PATH:path.dirname(process.execPath)+':'+process.env.PATH, NVM_DIR:root, HOME:root,
      DOTENV_CONFIG_PATH:path.join(root,'absent'), PHOTO_SELECT_MAX_OLD_SPACE_MB:'32768'};
    const result=await promisify(execFile)('bash',[script,...args],{cwd:root,env,timeout:20000});
    const plan=JSON.parse(result.stdout.trim().split('\n').at(-1));
    expect(plan).toMatchObject({model:'gpt-6.3-astra',transport:'batch',workers:20,images:1,
      baseCurators:9,effort:'xhigh',maxOutputTokens:128000,requestsSent:0});
    expect(plan.cachePolicy).toMatchObject({ttl:'30m',minimumReadFraction:0.95,
      maxWarmStartRewritesPerLevelAndKey:1,longContextReaderLimit:4});
    expect(plan.prefixTokens).toBeGreaterThan(540000);
    expect(plan.prefixOnlyUSD.oneWriteThenReads).toBeCloseTo(5.43,2);
    expect(plan.prefixOnlyUSD.read).toBeCloseTo(0.2172,4);
    expect(result.stdout+result.stderr).not.toContain('private detail');
    expect((await readdir(root)).sort()).toEqual(['brief.md','sample.jpg']);
    await expect(promisify(execFile)('bash',[script,...args,'--context','/missing-context'],{cwd:root,env}))
      .rejects.toMatchObject({code:1});
  } finally {await rm(root,{recursive:true,force:true});}
},30000);
