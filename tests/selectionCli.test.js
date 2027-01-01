import {it,expect,afterEach} from 'vitest';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const roots=[];
afterEach(async()=>Promise.all(roots.splice(0).map(d=>fs.rm(d,{recursive:true,force:true}))));
async function fixture(){
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'people-cli-')));
  roots.push(root);
  const dir=path.join(root,'images'), state=path.join(root,'people');
  await fs.mkdir(dir);
  for (let n=0;n<4;n++) await fs.writeFile(path.join(dir,n+'.jpg'),'photo '+n);
  // Exercise the CLI, real archive, renderer, scheduler and filing. Replace only model and HTTP.
  const loader=path.join(root,'loader.mjs'), driver=path.join(root,'driver.mjs');
  await fs.writeFile(loader,`export function resolve(s,c,next){
    if(s==='./providers/index.js'&&c.parentURL?.endsWith('/src/index.js'))return {shortCircuit:true,url:${JSON.stringify(pathToFileURL(driver).href)}};
    return next(s,c);
  }`);
  const chat=pathToFileURL(path.resolve('src/chatClient.js')).href;
  await fs.writeFile(driver,`import fs from 'node:fs/promises';
    import {getPeople} from '${chat}';
    globalThis.fetch=async (url,{body})=>{
      await fs.appendFile('wire','page\\n');
      if(process.env.MODE==='offline') throw Error('no service');
      const {filenames}=JSON.parse(body);
      return new Response(JSON.stringify({meta:{corpusSha256:'b'.repeat(64),schemaVersion:1,sourceCount:1,indexStatus:'verified',sourceFreshness:'unknown'},
        data:filenames.map(filename=>process.env.MODE==='missing'?{filename,status:'missing',resolvedFilename:null,people:[]}:
          {filename,resolvedFilename:filename,status:'exact',people:['Guest']})}));
    };
    export function getProvider(){return {
      async submit({photoPeople,curators}) {
        const actual=await getPeople(photoPeople[0].file);
        await fs.appendFile('sends',JSON.stringify({actual,photoPeople,curators})+'\\n');
        return {raw:JSON.stringify({minutes:[{speaker:'Guest',text:'What do we see?'}],
          decisions:photoPeople.map(({file},i)=>({filename:file,decision:i%2?'aside':'keep',reason:'Synthetic image.'}))})};
      },async collect(h){return h;}
    }}
  `);
  const lines=async f=>fs.readFile(path.join(root,f),'utf8').then(s=>s.trim().split('\n'),e=>{if(e.code==='ENOENT')return [];throw e});
  return {root,dir,state,lines,run:async(mode,...args)=>promisify(execFile)(process.execPath,[
    '--loader',loader,path.resolve('src/index.js'),'--dir',dir,'--workers','64','--provider','openai','--verbose',...args
  ],{cwd:root,timeout:12000,env:{PATH:process.env.PATH,PHOTO_SELECT_DISABLE_PEOPLE:'0',PHOTO_SELECT_PEOPLE_DIR:state,MODE:mode,
    OPENAI_API_KEY:'synthetic',PHOTO_FILTER_API_BASE:'http://127.0.0.1:1',NODE_NO_WARNINGS:'1'}})};
}

it('reuses a selection across processes and later levels without a new people lookup',async()=>{
  const f=await fixture();
  await f.run('first','--no-recurse');
  expect(await f.lines('wire')).toHaveLength(1);
  const second=await f.run('offline');
  expect(await f.lines('wire')).toHaveLength(1);
  const calls=(await f.lines('sends')).map(x=>JSON.parse(x));
  expect(calls).toHaveLength(3);
  expect(calls[1].curators).toContain('Guest');
  expect(calls[1].actual).toEqual(['Guest']);
  expect(calls[2].curators).not.toContain('Guest');
  expect(second.stdout).toContain('people-snapshot: reused');
  expect(second.stderr).toContain('filed_per_hour=');
},28000);
it('holds missing rows before spending and never falls back to anonymous curation',async()=>{
  const f=await fixture();
  const result=await f.run('missing','--no-recurse').catch(e=>e);
  expect(await f.lines('sends')).toEqual([]);
  expect(result.code).toBe(1);
  expect((await fs.readdir(f.dir)).filter(n=>n.endsWith('.jpg'))).toHaveLength(4);
},15000);
it('leaves metadata off only on explicit opt-out, recording the choice across restart',async()=>{
  const f=await fixture();
  await f.run('first','--no-recurse','--disable-photo-filter');
  expect(await f.lines('wire')).toHaveLength(0);
  const result=await f.run('first').catch(e=>e);
  expect(result.code).toBe(1);
  expect(await f.lines('sends')).toHaveLength(1);
},28000);

it('writes group evidence and compares new tags without altering the pinned edition or resubmitting',async()=>{
  const f=await fixture();
  await f.run('first','--no-recurse');
  const pin=await fs.readFile(path.join(f.dir,'.photo-select-people-v1'),'utf8');
  const dir=path.join(f.state,(await fs.readdir(f.state))[0]);
  expect(await fs.readdir(path.join(dir,'groups'))).toHaveLength(1);
  const {reviewPeople}=await import('../scripts/review-people.mjs');
  const result=await reviewPeople({root:f.dir,store:f.state,fetchImpl:async(url,{body})=>{
    const {filenames}=JSON.parse(body);
    return Response.json({meta:{corpusSha256:'e'.repeat(64),schemaVersion:1,sourceCount:1},
      data:filenames.map(filename=>({filename,resolvedFilename:filename,status:'exact',people:filename==='0.jpg'?['Guest']:[]}))});
  }});
  expect(result).toMatchObject({changedPhotos:3,affectedGroups:1,changedRosters:1,recordedGroups:1,unobserved:0});
  expect(JSON.stringify(result)).not.toContain('Guest');
  expect(JSON.stringify(result)).not.toContain('.jpg');
  expect(await fs.readFile(path.join(dir,'current'),'utf8')).toBe(pin);
  expect(await fs.readFile(path.join(f.dir,'.photo-select-people-v1'),'utf8')).toBe(pin);
  expect(await f.lines('sends')).toHaveLength(1);
  expect((await fs.stat(result.report)).mode & 0o077).toBe(0);
},16000);
it('keeps the recorded roster on restart and can revoke a provisional label before first dispatch',async()=>{
  const f=await fixture();
  await fs.writeFile(path.join(f.root,'rules.json'),JSON.stringify({exclude:['Guest']}),{mode:0o600});
  await f.run('first','--no-recurse','--people-policy',path.join(f.root,'rules.json'));
  const [first]=(await f.lines('sends')).map(s=>JSON.parse(s));
  expect(first.actual).toEqual([]);
  expect(first.curators).not.toContain('Guest');
  const changed=await f.run('first').catch(e=>e);
  expect(changed.code).toBe(1);
  expect(await f.lines('sends')).toHaveLength(1);
},28000);

it('rejects disabling when a project marker disappears but verified evidence survives',async()=>{
  const f=await fixture();
  await f.run('first','--no-recurse');
  await fs.unlink(path.join(f.dir,'.photo-select-people-v1'));
  const result=await f.run('first','--disable-photo-filter').catch(e=>e);
  expect(result.code).toBe(1);
  expect(await f.lines('sends')).toHaveLength(1);
},28000);
it('serializes even explicitly disabled sessions, and refuses incompatible flags',async()=>{
  const f=await fixture();
  const {withSelectionPeople}=await import('../src/selectionPeople.js');
  const options={root:f.dir,disabled:true,store:f.state};
  await expect(withSelectionPeople({...options,force:true},async()=>1)).rejects.toThrow(/disabled/i);
  await withSelectionPeople(options,async()=>{
    await expect(withSelectionPeople(options,async()=>1)).rejects.toThrow(/already/);
  });
});
it('repeated preparations leave a single private group record, even after replays',async()=>{
  const f=await fixture();
  await f.run('first','--no-recurse');
  const {withSelectionPeople,currentPeopleSession}=await import('../src/selectionPeople.js');
  await withSelectionPeople({root:f.dir,store:f.state},async()=>{
    const s=currentPeopleSession();
    const first=(await f.lines('sends')).map(x=>JSON.parse(x))[0];
    const snap=await s.prepare([],{});
    expect(snap.count).toBe(4);
    const evidence={level:1,photos:first.photoPeople,roster:['Guest'],base:[],prompt:'other observation'};
    await s.record(evidence);
    await s.record(evidence);
    expect(await fs.readdir(path.join(s.dir,'groups'))).toHaveLength(2);
  });
},16000);
it('checks previously kept files before submitting anything when adopting an old selection',async()=>{
  const f=await fixture();
  await fs.mkdir(path.join(f.dir,'_keep'));
  await fs.writeFile(path.join(f.dir,'_keep','orphan.jpg'),'previously filed');
  const code=await f.run('first').then(()=>0,e=>e.code);
  expect(code).toBe(1);
  expect(await f.lines('sends')).toEqual([]);
},15000);

it.each(['current','pending'])('recovers a %s edition offline after marker loss without permitting forced replacement',async state=>{
  const f=await fixture();
  await f.run('first','--no-recurse');
  const marker=path.join(f.dir,'.photo-select-people-v1');
  const original=await fs.readFile(marker,'utf8');
  const evidence=path.join(f.state,(await fs.readdir(f.state))[0]);
  await fs.unlink(marker);
  const pointer=path.join(evidence,'current');
  if(state==='pending') await fs.rename(pointer,path.join(evidence,'pending'));
  const {withSelectionPeople}=await import('../src/selectionPeople.js');
  const options={root:f.dir,store:f.state,force:true};
  await expect(withSelectionPeople(options,async()=>{})).rejects.toMatchObject({code:'PEOPLE_SNAPSHOT_HELD'});
  expect(await fs.readFile(path.join(evidence,state),'utf8')).toBe(original);
  await f.run('offline');
  expect(await f.lines('wire')).toHaveLength(1);
  expect(await fs.readFile(pointer,'utf8')).toBe(original);
  expect(await fs.readFile(marker,'utf8')).toBe(original);
},28000);

it('cannot turn on metadata after losing a disabled selection marker',async()=>{
  const f=await fixture();
  await f.run('first','--no-recurse','--disable-photo-filter');
  const marker=path.join(f.dir,'.photo-select-people-v1');
  await fs.unlink(marker);
  const result=await f.run('first').then(()=>0,e=>e.code);
  expect(result).toBe(1);
  expect(await f.lines('wire')).toEqual([]);
  expect(await f.lines('sends')).toHaveLength(1);
  await f.run('first','--disable-photo-filter');
  expect(await fs.readFile(marker,'utf8')).toBe('disabled');
  expect(await f.lines('wire')).toEqual([]);
},32000);

it('holds surviving group preparations when both people pins and the edition are missing',async()=>{
  const f=await fixture();
  await f.run('first','--no-recurse');
  const marker=path.join(f.dir,'.photo-select-people-v1');
  const original=await fs.readFile(marker,'utf8');
  const dir=path.join(f.state,(await fs.readdir(f.state))[0]);
  await fs.unlink(marker);
  await fs.unlink(path.join(dir,'current'));
  await fs.unlink(path.join(dir,original+'.json'));
  const result=await f.run('first').then(()=>0,e=>e.code);
  expect(result).toBe(1);
  expect(await f.lines('wire')).toHaveLength(1);
  expect(await f.lines('sends')).toHaveLength(1);
  expect(await fs.readdir(path.join(dir,'groups'))).toHaveLength(1);
  await expect(fs.stat(marker)).rejects.toMatchObject({code:'ENOENT'});
},28000);
