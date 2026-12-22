import {afterEach, beforeEach, it, expect} from 'vitest';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath,pathToFileURL} from 'node:url';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';

const script=fileURLToPath(new URL('../photo-select-here.sh',import.meta.url));
let root;
beforeEach(async()=>{root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ps-model-')));});
afterEach(async()=>{await fs.rm(root,{recursive:true,force:true});});
it('passes the configured version to nvm before loading native image bindings',async()=>{
  await fs.writeFile(path.join(root,'nvm.sh'),'nvm(){ echo "$2" > "$NVM_DIR/pin"; }\n');
  await promisify(execFile)('bash',[script,'--help'],{cwd:root,env:{...process.env,NVM_DIR:root}});
  expect((await fs.readFile(path.join(root,'pin'),'utf8')).trim()).toBe((await fs.readFile('.nvmrc','utf8')).trim());
});

it.each([false,true])('uses the installed launcher, preserves the panel and handles a changed context on resume (capped=%s)',async capped=>{
  const source=path.join(root,'sample space');
  const context=path.join(root,'context.txt');
  await fs.mkdir(source);
  const jpg=await sharp({create:{width:32,height:32,channels:3,background:'#884422'}}).jpeg().toBuffer();
  for(let i=0;i<31;i++) await fs.writeFile(path.join(source,i+'.jpg'),jpg);
  const brief='Photographic context for a fictional exhibition. '.repeat(500);
  await fs.writeFile(context,brief);
  const names='A, B, C, D, E, F, G, H, I';
  const preload=path.join(root,'offline.mjs');
  const sdk=pathToFileURL(path.resolve('node_modules/openai/index.mjs')).href;
  await fs.writeFile(preload,`
    import OpenAI from '${sdk}';
    import fs from 'node:fs/promises';
    const log = process.env.CAPTURE;
    OpenAI.prototype.makeRequest = () => {throw Error('Network forbidden');};
    OpenAI.Files.prototype.create = async ({file}) => {
      let data=''; for await(const chunk of file) data+=chunk;
      const id='file-'+Date.now();
      await fs.writeFile(log+id,data); return {id};
    };
    OpenAI.Batches.prototype.create = async ({input_file_id:id}) => {
      await fs.appendFile(log,id+'\\n'); return {id,status:'validating'};
    };
    OpenAI.Batches.prototype.retrieve = async id=>{
      if(process.env.STOP==='1')throw Error('Interrupted while polling');
      return {id,status:'completed',output_file_id:id};
    };
    OpenAI.Files.prototype.content = async id=>({text:async()=>
      (await fs.readFile(log+id,'utf8')).trim().split('\\n').map(line=>{
        const {body,custom_id}=JSON.parse(line);
        const filenames=body.input[1].content.filter(c=>c.text?.startsWith('{')).map(c=>JSON.parse(c.text).filename);
        const output={minutes:Array.from({length:16},()=>({speaker:'A',text:'Which picture follows?'})),
          decisions:filenames.map(filename=>({filename,decision:'aside',reason:'Test'}))};
        return JSON.stringify({custom_id,response:{status_code:200,body:{id:'resp_'+custom_id,created_at:Math.floor(Date.now()/1000),service_tier:'default',model:body.model,status:'completed',
          usage:{input_tokens:6500,output_tokens:30,input_tokens_details:{cached_tokens:5100,cache_write_tokens:0}},output_text:JSON.stringify(output)}}});
      }).join('\\n')});
  `);
  const env={PATH:path.dirname(process.execPath)+':'+process.env.PATH,HOME:root,NVM_DIR:root,OPENAI_API_KEY:'synthetic',
    DOTENV_CONFIG_PATH:path.join(root,'none'),NODE_OPTIONS:'--import='+pathToFileURL(preload).href,PHOTO_SELECT_DISABLE_PEOPLE:'1',
    CAPTURE:path.join(root,'jobs'),PHOTO_SELECT_BATCH_AGGREGATION_MS:'60'};
  const launch=async (STOP,limit=capped)=>promisify(execFile)('bash',[script,...(limit?['--openai-budget-usd','55']:[]),'--dir',source,'--provider','openai-batch','--model','gpt-6.3-astra',
    '--reasoning-effort','xhigh','--workers','20','--verbose','--curators',names,'--context',context],
    {env:{...env,STOP},cwd:root,timeout:15000}).then(r=>({...r,code:0}),err=>err);
  const first=await launch('1');
  expect(first.stderr).toContain('Interrupted while polling');
  if(capped) expect((await launch('0',false)).stderr).toMatch(/original OpenAI budget/);
  await fs.writeFile(context,brief+'correction');
  const second=await launch('0');
  expect(second.stderr).toContain('Changed or uncertain Batch request');
  await fs.writeFile(context,brief);
  const last=await launch('0');
  expect(last.code,last.stdout+last.stderr).toBe(0);
  const ids=(await fs.readFile(env.CAPTURE,'utf8')).trim().split('\n');
  expect(ids).toHaveLength(3);
  const rows=await Promise.all(ids.map(async id=>(await fs.readFile(env.CAPTURE+id,'utf8')).trim().split('\n').map(JSON.parse)));
  expect(rows.map(x=>x.length)).toEqual([1,1,2]);
  for(const {body} of rows.flat()){
    const prompt=body.input[0].content.map(c=>c.text).join('');
    expect(prompt).toContain(brief); expect(prompt).toContain(names);
    expect(body.reasoning.effort).toBe('xhigh');
  }
  for(const folder of ['_level-001','_aside']) expect((await fs.readdir(path.join(source,folder))).filter(f=>f.endsWith('.jpg'))).toHaveLength(31);
},45000);
