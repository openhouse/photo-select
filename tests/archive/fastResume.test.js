import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {ensureArchiveLevel} from '../../src/archive/ensureArchiveLevel.js';
import Provider from '../../src/providers/openai-batch.js';
import {triageDirectory} from '../../src/orchestrator.js';

let home,dir,levelDir,src,dest,cache,file;
const run = extras => ensureArchiveLevel({levelDir,files:[src],...extras});
const missing = name => expect(fs.stat(name)).rejects.toMatchObject({code:'ENOENT'});
beforeEach(async()=>{
  home=await fs.mkdtemp(path.join(os.tmpdir(),'ps-resume-'));
  dir=path.join(home,'photos');
  cache=path.join(home,'proofs');
  vi.stubEnv('PHOTO_SELECT_RESUME_DIR',cache);
  await fs.mkdir(dir);
  levelDir=path.join(dir,'_level-001');
  src=path.join(dir,'a.jpg');
  dest=path.join(levelDir,'a.jpg');
  await fs.writeFile(src,'first');
  await fs.utimes(src,100,100);
  const key=createHash('sha256').update('a.jpg').digest('hex');
  file=path.join(levelDir,'.photo-materialization',key.slice(0,2),key+'.json');
});
afterEach(async()=>{vi.unstubAllEnvs();await fs.rm(home,{recursive:true,force:true});});

it('blocks older requests before staging or changing an archive',async()=>{
  const tickets=path.join(levelDir,'.batch','tickets');
  await fs.mkdir(tickets,{recursive:true});
  await fs.writeFile(path.join(tickets,'old.ticket.json'),JSON.stringify({used_images:['a.jpg']}));
  const provider=new Provider({client:{}});
  await expect(triageDirectory({dir,provider,workers:4,contextPath:src,model:'gpt-6-luna'})).rejects.toThrow(/prior ticket/);
  await missing(dest);
  await missing(file);
  await missing(path.join(levelDir,'.ok'));
});

describe.runIf(process.platform==='darwin')('APFS archive generations',()=>{
  it('uses verified pairs in a new process and reads both files again on demand',async()=>{
    await run();
    const code=`import {ensureArchiveLevel} from './src/archive/ensureArchiveLevel.js';
      const [levelDir,src]=process.argv.slice(1);
      const r=await ensureArchiveLevel({levelDir,files:[src]});
      console.log(JSON.stringify({hits:r.generationHits,skips:r.skipped}));`;
    const reopen=()=>JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',code,levelDir,src],
      {encoding:'utf8'}).trim().split('\n').at(-1));
    expect(reopen()).toEqual({hits:1,skips:1});
    vi.stubEnv('PHOTO_SELECT_FULL_VERIFY','1');
    expect(reopen()).toEqual({hits:0,skips:1});
  });
  it('prepares an older archive outside the run without rewriting its records',async()=>{
    await run();
    await fs.rm(cache,{recursive:true,force:true});
    const before=await fs.readFile(file,'utf8');
    const marker=await fs.stat(path.join(levelDir,'.ok'),{bigint:true});
    const output=execFileSync(process.execPath,['scripts/prepare-archive-resume.mjs',levelDir],{encoding:'utf8'});
    expect(JSON.parse(output.trim().split('\n').at(-1))).toMatchObject({verified:1,failed:0});
    expect(await fs.readFile(file,'utf8')).toEqual(before);
    expect((await fs.stat(path.join(levelDir,'.ok'),{bigint:true})).ctimeNs).toEqual(marker.ctimeNs);
    expect((await run()).generationHits).toBe(1);
  });
  it.each(['source','archive','alias','receipt','replace'])('fails closed on %s changes after verification',async kind=>{
    await run();
    expect((await run()).generationHits).toBe(1);
    if(kind==='alias'){await fs.unlink(dest);await fs.link(src,dest);}
    if(kind==='replace'){await fs.unlink(dest);await fs.writeFile(dest,'first');}
    if(kind==='receipt')await fs.unlink(file);
    if(['source','archive'].includes(kind)){
      const target=kind==='source'?src:dest;
      await fs.writeFile(target,'other');
      await fs.utimes(target,100,100);
    }
    expect((await run()).failed).toEqual([src]);
    await missing(path.join(levelDir,'.ok'));
  });
  it('falls back on missing, damaged or stale proofs and accepts new arrivals',async()=>{
    await run();
    const p=path.join(cache,(await fs.readdir(cache))[0]);
    await fs.writeFile(p,'truncated');
    expect((await run()).generationHits).toBe(0);
    expect((await run()).generationHits).toBe(1);
    await fs.writeFile(src,'first');
    await fs.utimes(src,100,100);
    const late=path.join(dir,'b.jpg');
    await fs.writeFile(late,'later');
    expect(await run({files:[src,late]})).toMatchObject({generationHits:0,created:1,skipped:1});
    expect(await fs.readFile(path.join(levelDir,'b.jpg'),'utf8')).toBe('later');
  });
});

describe.runIf(process.platform==='darwin')('startup and group verification',()=>{
  it('reopens both files for hashing at group admission even with warm in-process hashes',async()=>{
    await run();
    const h=await fs.open(src,'r');
    const watch=vi.spyOn(Object.getPrototypeOf(h),'createReadStream');
    await h.close();
    try {
      const result=await run();
      expect(watch).not.toHaveBeenCalled();
      await result.verifyGroup([src]);
      expect(watch).toHaveBeenCalledTimes(2);
    } finally {watch.mockRestore();}
  });
  it.each(['edited','replaced'])('stops an %s archive between level check and group admission',async mode=>{
    await run();
    const startup=await run();
    if(mode==='replaced') await fs.rename(dest,dest+'.old');
    await fs.writeFile(dest,mode==='edited'?'other':'first');
    await expect(startup.verifyGroup([src])).rejects.toMatchObject({code:'ARCHIVE_HELD'});
    await missing(path.join(levelDir,'.ok'));
    expect(await fs.readFile(src,'utf8')).toBe('first');
  });
  it('prevents a new hard link on the working copy from enabling submission',async()=>{
    await run();
    await fs.link(src,src+'.alias');
    expect((await run()).failed).toEqual([src]);
  });
  it('stops the entire level before any group is submitted when one archive diverges',async()=>{
    const b=path.join(dir,'b.jpg');
    await fs.writeFile(b,'second');
    await run({files:[src,b]});
    await fs.writeFile(dest,'other');
    const provider=new Provider({client:{}});
    const submit=vi.spyOn(provider,'submit');
    await expect(triageDirectory({dir,provider,workers:4,contextPath:src,model:'gpt-6-luna'})).rejects.toMatchObject({code:'ARCHIVE_HELD'});
    expect(submit).not.toHaveBeenCalled();
    await missing(path.join(levelDir,'.ok'));
    await missing(path.join(dir,'_keep','b.jpg'));
  });
});

it.runIf(process.platform==='darwin')('never writes preparation keys through a symlink into the selection',async()=>{
  await run();
  const alias=path.join(home,'alias');
  await fs.symlink(dir,alias);
  const inside=path.join(alias,'forbidden');
  vi.stubEnv('PHOTO_SELECT_RESUME_DIR',inside);
  expect(()=>execFileSync(process.execPath,['scripts/prepare-archive-resume.mjs',levelDir],{stdio:'pipe'})).toThrow();
  await missing(inside);
});
