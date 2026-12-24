import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chargeUSD } from '../src/core/openaiProfiles.js';
import { measureFlex } from '../scripts/flex-performance.mjs';

let root, level, ledger;
const now=Date.parse('2026-12-24T12:00:00Z');
const ts=s=>new Date(now-s*1000).toISOString();
const usage={input_tokens:1000,output_tokens:50,input_tokens_details:{cached_tokens:900,cache_write_tokens:0}};
const row=(i,s)=>({ts:ts(s),event:'completed',status:'completed',service_tier:'flex',cache_role:'reader',
  custom_id:'ps:private-'+i,batch_id:'resp_'+i,window:64,in_flight:32,usage});
beforeEach(async()=>{
  root=await mkdtemp(path.join(os.tmpdir(),'flex-metrics-'));
  level=path.join(root,'_level-001');
  ledger=path.join(level,'.batch/jobs.ndjson');
  await mkdir(path.join(level,'.batch/tickets'),{recursive:true});
  for(const name of ['_keep','_aside']) await mkdir(path.join(root,name));
  await writeFile(path.join(root,'_keep','private.jpg'),'');
  await writeFile(path.join(root,'_aside','second.jpg'),'');
});
afterEach(()=>rm(root,{recursive:true,force:true}));
async function ticket(r,files,extra={}) {
  const {usage,ts,event,...fields}=r;
  await writeFile(path.join(level,'.batch/tickets',r.custom_id.replace(':','_')+'.ticket.json'),
    JSON.stringify({...fields,model:'gpt-6-luna',submitted_at:new Date(Date.parse(ts)-30000).toISOString(),
      completed_at:ts,used_images:files,...extra}));
}
async function measure(...rows) {
  await writeFile(ledger,rows.map(r=>JSON.stringify(r)).join('\n')+'\n');
  const before=await readFile(ledger);
  const result=await measureFlex(level,{minutes:30,now});
  expect(await readFile(ledger)).toEqual(before);
  expect(JSON.stringify(result)).not.toMatch(/private|second\.jpg|resp_|\.jpg/);
  return result;
}
it('reports only rolling Flex in-window ticket completions and present dispositions',async()=>{
  const a=row(1,300), b=row(2,120);
  await ticket(a,['private.jpg']); await ticket(b,['second.jpg','pending.jpg']);
  const r=await measure(row(3,1900),{...row(4,20),window:undefined,in_flight:undefined},b,a);
  expect(r).toMatchObject({completedGroups:2,completedPhotos:3,filedPhotos:2,filedPerHour:4,unfiled:1,
    completeGroupsFiled:1,secondsSinceLast:120,maxGapSeconds:180,latencySeconds:{p50:30,p95:30},
    readers:{samples:2,meanTarget:64,meanInFlight:32,positiveCacheReads:2,cacheReadShare:0.9}});
  expect(r.pricedBaseUSD).toBeCloseTo(2*chargeUSD('gpt-6-luna',usage),8);
});
it('counts conflicts and errors, keeps cost separate from unique photos, and never fills unknowns with zero',async()=>{
  const a=row(1,45), b=row(2,40), c=row(3,30);
  await ticket(a,['private.jpg','second.jpg']); await ticket(b,['second.jpg']);
  await ticket(c,['third.jpg'],{batch_id:'resp_wrong'});
  await writeFile(path.join(root,'_aside','private.jpg'),'');
  const r=await measure(a,a,{...b,usage:undefined},c,row(4,12),{...row(5,11),event:'submit_error'});
  expect(r).toMatchObject({completedGroups:2,duplicateIds:1,duplicatePhotos:1,conflictingFiles:1,filedPhotos:1,
    ticketGaps:2,unpricedGroups:1,submitErrors:1,readers:{samples:2,positiveCacheReads:1}});
  expect(r.pricedBaseUSD).toBeCloseTo(chargeUSD('gpt-6-luna',usage),8);
});
it('makes incomplete rows visible and leaves unsampled rates null',async()=>{
  await writeFile(ledger,'{\n');
  expect(await measureFlex(level,{now})).toMatchObject({malformedRows:1,minutes:60,pricedBaseUSD:null,
    maxGapSeconds:null,secondsSinceLast:null,readers:{samples:0,meanInFlight:null}});
  await expect(measureFlex(level,{minutes:-1})).rejects.toThrow();
});
