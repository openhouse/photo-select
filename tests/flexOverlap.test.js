import {expect, it} from 'vitest';
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {measureFlex} from '../scripts/flex-performance.mjs';

async function report(pairs) {
  const root=await mkdtemp(path.join(os.tmpdir(),'flex-intervals-'));
  const level=path.join(root,'_level-001'), base=path.join(level,'.batch');
  try {
    const now=Date.parse('2026-01-01T00:01:00Z');
    const stamp=s=>new Date(now-60000+s*1000).toISOString();
    await mkdir(path.join(base,'tickets'),{recursive:true});
    const rows=[];
    for (const [i,[s,e]] of pairs.entries()) {
      const row={ts:stamp(e),event:'completed',status:'completed',service_tier:'flex',cache_role:'reader',
        custom_id:'item'+i,batch_id:'resp_'+i,window:64,in_flight:1};
      rows.push(JSON.stringify(row));
      await writeFile(path.join(base,'tickets',row.custom_id+'.ticket.json'),JSON.stringify({
        ...row,model:'gpt-6-luna',submitted_at:stamp(s),completed_at:stamp(e),used_images:[i+'.jpg']
      }));
    }
    await writeFile(path.join(base,'jobs.ndjson'),rows.join('\n'));
    return await measureFlex(level,{minutes:1,now});
  } finally {await rm(root,{force:true,recursive:true});}
}

it('computes overlap from completed ticket intervals, clips at window start and ignores order',async()=>{
  // 0-15, 18-20 and 26-31 covered. The interval from 2 to 5 is nested.
  const r=await report([[18,20],[5,15],[-4,5],[2,5],[26,31]]);
  expect(r.readers.peakInFlight).toBe(1);
  expect(r.completedIntervals).toEqual({peakOverlap:2,coveredSeconds:22,meanConcurrent:25/60,
    betweenRuns:2,medianGapSeconds:4.5,longestGapSeconds:6});
});
it('does not infer idle time from a window with no observed completions',async()=>{
  expect((await report([])).completedIntervals).toBeNull();
});
it('consecutive, touching intervals are one run with no overlap or idle time',async()=>{
  expect((await report([[10,20],[20,40],[40,50]])).completedIntervals).toEqual({
    peakOverlap:1,coveredSeconds:40,meanConcurrent:40/60,betweenRuns:0,medianGapSeconds:null,longestGapSeconds:null
  });
});
