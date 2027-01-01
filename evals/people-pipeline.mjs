// node evals/people-pipeline.mjs
// Run the real CLI and worker pool in isolated processes with no credentials.
// The loader replaces the provider, people HTTP, image/archive operations and
// minutes storage. Snapshot publication, validation and reopening use real disk.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp, mkdir, realpath, readFile, writeFile, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const driver = new URL('./people-pipeline-driver.mjs',import.meta.url).href;
const cli = fileURLToPath(new URL('../src/index.js',import.meta.url));
const temp = await realpath(await mkdtemp(path.join(os.tmpdir(),'people-pipeline-')));
const dir = path.join(temp,'images');
const loader = `export function resolve(specifier,context,next){
  const from=context.parentURL;
  if ((from?.endsWith('/src/index.js') && specifier==='./providers/index.js') ||
      (from?.endsWith('/src/orchestrator.js') &&
       ['./imageSelector.js','./archive/ensureArchiveLevel.js','node:fs/promises'].includes(specifier)))
    return {shortCircuit:true,url:${JSON.stringify(driver)}};
  return next(specifier,context);
}`;

async function launch(phase) {
  const args = ['--max-old-space-size=1536','--loader','data:text/javascript,'+encodeURIComponent(loader),
    '--import',driver,cli,'--dir',dir,'--workers','64','--batch-size','10','--verbose',
    '--provider','openai-batch','--model','gpt-6-luna','--reasoning-effort','max',
    '--curators','Panel','--prompt',path.join(temp,'prompt.hbs')];
  if (phase!=='restart') args.push('--no-recurse');
  const start=performance.now();
  const child = spawn(process.execPath,args,{cwd:temp,stdio:['ignore','pipe','pipe'],
    env:{NODE_NO_WARNINGS:'1',PHOTO_SELECT_PEOPLE_DIR:path.join(temp,'state'),
      PHOTO_FILTER_API_BASE:'http://synthetic.invalid',PHOTO_SELECT_DISABLE_PEOPLE:'0',
      PHOTO_SELECT_PIPELINE_PHASE:phase,PHOTO_SELECT_PIPELINE_TEMP:temp}});
  let tail='', stdout='';
  child.stdout.on('data',bytes=>{stdout=(stdout+bytes.toString()).slice(-4000);});
  child.stderr.on('data',bytes=>{tail=(tail+bytes.toString()).slice(-4000);});
  const timeout=setTimeout(()=>child.kill('SIGKILL'),360000);
  try {
    const code=await new Promise((resolve,reject)=>{
      child.once('error',reject);
      child.once('close',resolve);
    });
    assert.equal(code,phase==='outage'?1:0,phase+' CLI failed. '+stdout+tail);
    const report = await readFile(path.join(temp,phase+'.json'),'utf8').catch(()=>{
      throw Error('Missing '+phase+' CLI summary. '+stdout+tail);
    });
    const totals=JSON.parse(report);
    assert.equal(totals.network,0);
    if(phase==='outage'){
      assert.equal(totals.submitted,0);
      assert.equal(totals.filed,0);
      assert.equal(totals.attempts,2);
    } else {
      const photos=phase==='restart'?20:170000;
      assert.equal(totals.attempts,phase==='restart'?0:340);
      assert.equal(totals.submitted,photos);
      assert.equal(totals.filed,photos);
      assert.equal(totals.decisions,photos);
      assert.equal(totals.verified,photos);
      assert.equal(totals.groups,photos/10);
      assert.equal(totals.peakActive,Math.min(64,photos/10));
      assert.equal(totals.kept,20);
      assert.ok(stdout.includes('people-snapshot: '+(phase==='restart'?'reused':'verified')));
    }
    return {...totals,elapsedMs:Math.round(performance.now()-start)};
  } finally { clearTimeout(timeout); }
}

try {
  await mkdir(dir);
  await writeFile(path.join(temp,'prompt.hbs'),'{{curators}}\n{{#each images}}{{this}}\n{{/each}}');
  const outage=await launch('outage');
  const first=await launch('first');
  const restart=await launch('restart');
  console.log(JSON.stringify({scope:'synthetic CLI, no real archive, provider, HTTP, images or minutes storage',
    workers:64,outage,first,restart},null,2));
} finally {
  await rm(temp,{recursive:true,force:true});
}
