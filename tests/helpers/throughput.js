import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { makeGroups } from '../../src/core/pairedPlan.js';
import { planPair, loadPlan, buildGroup } from '../../src/pair/plan.js';
import { ALLOCATION_DEFAULTS } from '../../src/core/pairAllocation.js';
import { Lane } from '../../src/pair/dispatch.js';
import { folder, Journal } from '../../src/pair/journal.js';
import { runQueues } from '../../src/pair/queues.js';
import { reply } from './pairReply.js';

// The only transport is this local recorder. Group identities come from the plan,
// never from the order in which parallel calls happen to arrive.
export async function synthetic(run, { fresh = false } = {}) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'pair-rfc31-')));
  try {
    const dir = folder(base, 'input'), workspace = path.join(base, 'work');
    for (let i=0;i<21;i++) {
      const name = '20240102T010101Z-Café (' + i + ').jpg';
      const jpg=await sharp({create:{width:3,height:3,channels:3,background:{r:i*11,g:30,b:90}}}).jpeg().toBuffer();
      fs.writeFileSync(path.join(dir,name),jpg);
    }
    const text='A synthetic meeting about public space.', context=path.join(base,'book.md');
    fs.writeFileSync(context,text);
    await planPair({dir,workspace,basis:'fresh','no-people':true,context,curators:'A, B',
      'luna-account':'a','meta-account':'b','budget-usd':'10','request-limit':'32'},{});
    const {digest:id,plan}=loadPlan(workspace);
    const map=new Map(plan.inv.items.map(i=>[i.id,i]));
    for (const key of plan.groups[0].ids.slice(0,2)) map.get(key).people=['Guest Three'];
    const groups=makeGroups(plan.inv.items,plan.policy,1);
    if (!groups[0].roster.includes('Guest Three')) throw Error('Missing guest');
    for(const [i,g] of groups.entries()){
      Object.assign(g,i===1?{shortLabels:1}:fresh
        ? {canonicalFilenames:plan.groups[i].canonicalFilenames,filenameEdition:plan.groups[i].filenameEdition}
        : {canonicalFilenames:true});
      const pair=await buildGroup(g,map,text);
      g.hashes=[pair.luna.requestHash,pair.meta.requestHash];
    }
    const ctx={id,text,map,hardware:{'image-cache-dir':base+'/verified-cache'},hostPressure:()=>null,level:1,independent:true,keys:{luna:'fake-key-a',meta:'fake-key-b'}};
    await run(async (workers,features={},options={})=>{
      const work=fs.mkdtempSync(path.join(base,'case-'));
      const dir=folder(work,'level-001');
      folder(dir,'replies');
      const calls=[],joined=new Set(),controller=new AbortController();
      const {interrupt,repair,...overrides}=options;
      const policy={...plan.policy,sharedWorkers:workers,schedule:'auto',allocation:ALLOCATION_DEFAULTS,
        workers:{luna:workers,meta:workers}, ...features};
      const j=await Journal.open(work,id,true);
      const instance={...ctx,dir,j,signal:controller.signal,plan:{...plan,version:2,policy},responseIds:new Set(),recoverService:true,
        lanes:{luna:new Lane('luna',workers),meta:new Lane('meta',workers)},
        fetcher:async (url,init)=>{
          const role=url.includes('openai.com')?'luna':'meta';
          const body=JSON.parse(init.body),parts=(body.input?.at(-1)??body.messages[1]).content;
          const files=parts.filter(c=>c.text?.startsWith('{"filename"')).map(c=>JSON.parse(c.text).filename);
          const i=files[0]==='P01.jpg'?1:groups.findIndex(g=>map.get(g.ids[0]).filename===files[0]);
          const name=role+'-'+i;
          const previous=calls.some(x=>x.key===name);
          calls.push({key:previous?name+'-repair':name,method:init.method,url,body:Buffer.from(init.body)});
          if(interrupt && calls.length===1)controller.abort();
          if(!previous && name===repair)return reply(role==='luna',files,'{');
          return reply(role==='luna',files);
        },...overrides};
      const step=()=>runQueues(instance,groups,{keyFor:(l,i)=>l+'-'+i,join({j},key,g,i){
        const row=j.get(key);
        if(!row?.luna.receipt||!row.meta.receipt)return false;
        joined.add(i);return true;
      }});
      if(interrupt){
        const paused=await step();
        if(paused!=='paused'||(j.get('schedule').performance?.retained??0)!==0)throw Error('Did not discard queue');
        instance.signal=new AbortController().signal;
        instance.autoLevel=true;
        instance.responseIds=new Set();
        instance.lanes={luna:new Lane('luna',workers),meta:new Lane('meta',workers)};
        instance.j=await Journal.open(work,id,false);
      }
      const result=await step();
      if(result||joined.size!==3)throw Error('Missing synthetic pair '+result);
      return {calls,schedule:instance.j.get('schedule'),instance};
    });
  }finally{fs.rmSync(base,{recursive:true,force:true});}
}
