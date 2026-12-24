// Aggregate-only diagnostic. A completion is not proof of a filed decision.
// The ledger samples concurrency at completion, not continuously. A token
// read alone cannot establish verified reuse. Older tickets lack a threshold.
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { completedIntervals } from '../src/core/completedIntervals.js';
import { safeId } from '../src/providers/openai-batch.js';
import { chargeUSD, openAIProfile, verifiedRead } from '../src/core/openaiProfiles.js';

export async function measureFlex(level, { minutes=60, now=Date.now() }={}) {
  if (!Number.isSafeInteger(minutes) || minutes<1) throw Error('Invalid minutes');
  const base=path.join(level,'.batch');
  const events=await readFile(path.join(base,'jobs.ndjson'),'utf8');
  const intervals=[], times=[], durations=[], models=new Set(), ids=new Set(), photos=new Set(), groups=[];
  const report={minutes,asOf:new Date(now).toISOString(),malformedRows:0,submitErrors:0,tierMismatches:0,
    duplicateIds:0,duplicatePhotos:0,ticketGaps:0,unpricedGroups:0,conflictingFiles:0};
  let verifiedReads=0, unknownReads=0;
  let usd=0, samples=0, target=0, active=0, peak=0, input=0, cached=0, positive=0, observed=0;
  for (const line of events.split('\n')) {
    if (!line.trim()) continue;
    let r;
    try { r=JSON.parse(line); } catch { report.malformedRows++; continue; }
    const ts=Date.parse(r?.ts);
    if (!Number.isFinite(ts)) { report.malformedRows++; continue; }
    if (ts<=now-minutes*60000 || ts>now) continue;
    if (r.event==='tier_mismatch') report.tierMismatches++;
    if (r.service_tier!=='flex') continue;
    if (r.event==='submit_error') report.submitErrors++;
    if (r.event!=='completed' || (r.window===undefined && r.in_flight===undefined)) continue;
    if (!Number.isSafeInteger(r.window) || r.window<1 || !Number.isSafeInteger(r.in_flight) || r.in_flight<1 ||
        !['reader','seed','probe'].includes(r.cache_role) || r.status!=='completed' ||
        !/^resp_[a-zA-Z0-9_-]+$/.test(r.batch_id) || !r.custom_id || typeof r.custom_id!=='string') {
      report.malformedRows++; continue;
    }
    if (ids.has(r.batch_id)) { report.duplicateIds++; continue; }
    ids.add(r.batch_id);
    let t;
    try { t=JSON.parse(await readFile(path.join(base,'tickets',safeId(r.custom_id)+'.ticket.json'),'utf8')); }
    catch { report.ticketGaps++; continue; }
    const start=Date.parse(t?.submitted_at), end=Date.parse(t?.completed_at);
    if (t?.custom_id!==r.custom_id || t.batch_id!==r.batch_id || t.status!=='completed' ||
        t.service_tier!=='flex' || t.cache_role!==r.cache_role || openAIProfile(t.model)?.transport!=='flex' ||
        !(start<=end && end<=ts) || !Array.isArray(t.used_images) || !t.used_images.length ||
        t.used_images.some(f=>typeof f!=='string' || !f || path.basename(f)!==f)) {
      report.ticketGaps++; continue;
    }
    models.add(t.model);
    times.push(ts);
    intervals.push([start,end]);
    durations.push((end-start)/1000);
    try { usd+=chargeUSD(t.model,r.usage); } catch { report.unpricedGroups++; }
    if (r.cache_role==='reader') {
      samples++; target+=r.window; active+=r.in_flight; peak=Math.max(peak,r.in_flight);
      const required=t.required_cached_tokens;
      if (!Number.isSafeInteger(required) || required<=0 || !r.usage) unknownReads++;
      else if (verifiedRead(r.usage,required)) verifiedReads++;
      const n=r.usage?.input_tokens, c=r.usage?.input_tokens_details?.cached_tokens;
      if (Number.isSafeInteger(n) && n>0 && Number.isSafeInteger(c) && c>=0 && c<=n) {
        input+=n; cached+=c; observed++; if (c>0) positive++;
      }
    }
    for (const f of t.used_images) {
      if (photos.has(f)) report.duplicatePhotos++;
      photos.add(f);
    }
    groups.push(t.used_images);
  }

  // Only examine directory entries, never photo bytes, transcripts or prompts.
  const filed=new Set();
  for (const name of ['_keep','_aside']) {
    const entries=await readdir(path.join(level,'..',name),{withFileTypes:true})
      .catch(e=>{if(e.code==='ENOENT') return []; throw e;});
    for (const entry of entries) {
      if (!entry.isFile() || !photos.has(entry.name)) continue;
      if (filed.delete(entry.name)) report.conflictingFiles++;
      else filed.add(entry.name);
    }
  }
  const missing=photos.size-filed.size-report.conflictingFiles;
  times.sort((a,b)=>a-b);
  durations.sort((a,b)=>a-b);
  let gap=null;
  for (let i=1;i<times.length;i++) gap=Math.max(gap,(times[i]-times[i-1])/1000);
  const priced=times.length-report.unpricedGroups;
  const issues=missing+report.submitErrors+report.tierMismatches+report.ticketGaps+report.unpricedGroups+
    report.duplicateIds+report.conflictingFiles+report.duplicatePhotos+report.malformedRows;
  return {...report,completedIntervals:completedIntervals(intervals,now-minutes*60000,now),models:[...models],completedGroups:groups.length,completedPhotos:photos.size,
    placementProxy:{photos:filed.size,perHour:filed.size*60/minutes,missing,
      completeGroups:groups.filter(g=>g.every(f=>filed.has(f))).length},
    pricedBaseUSD:priced ? usd : null,pricedGroups:priced,
    secondsSinceLast:times.length ? (now-times.at(-1))/1000 : null,maxGapSeconds:gap,
    latencySeconds:{p50:durations[Math.ceil(times.length*.50)-1]??null,p95:durations[Math.ceil(times.length*.95)-1]??null},
    readers:{samples,meanTarget:samples?target/samples:null,meanInFlight:samples?active/samples:null,
      verifiedReads,unknownReads,failedReads:samples-verifiedReads-unknownReads,
      peakInFlight:peak||null,observedCacheRows:observed,positiveCacheReads:positive,cacheReadShare:input?cached/input:null},
    guidance:issues ? 'Review errors or gaps before tuning.' :
      !samples ? 'Collect reader samples before tuning.' :
      verifiedReads!==samples ? 'Verify cache reuse before tuning.' :
      active<target*.8 ? 'Inspect preparation delays and provider pacing before raising the worker limit.' :
      'Compare matched windows, rate limits and cost before changing concurrency.',
    scope:'Only completed tickets contribute intervals. Gaps may include outstanding requests. Rolling Flex completion window. Placement reflects current direct folder membership of these completions. Later moves can lower this proxy for filing throughput. Costs cover priced tickets only. Reader samples are taken at completion.'};
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const [level,flag,minutes,...rest]=process.argv.slice(2);
  if (!level || (flag!==undefined && (flag!=='--minutes' || !minutes)) || rest.length) {
    console.error('Usage: node scripts/flex-performance.mjs LEVEL_DIR [--minutes 60]');
    process.exitCode=1;
  } else {
    try { console.log(JSON.stringify(await measureFlex(level,{minutes:Number(minutes??60)}),null,2)); }
    catch { console.error('Cannot measure Flex. Check level ledger, permissions and whole minutes.'); process.exitCode=1; }
  }
}
