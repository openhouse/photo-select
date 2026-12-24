import {githubReplyIssues} from '../core/githubCuration.js';
import path from 'node:path';
import { readFile, writeFile, mkdir, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { sha256 } from '../core/knowledgeLive.js';
import { reconcileDecisionFilenames } from '../core/reconcileDecisionFilenames.js';
import { verifiedRead, canRecheckRewrite, queuedCachePolicy } from '../core/openaiProfiles.js';
import { partitionBatchItems } from '../core/batchAggregation.js';
import { isBillingLimitError } from '../core/providerErrors.js';

export async function existing(file) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

export async function replace(file, data) {
  const temp = file + '.' + randomUUID();
  await writeFile(temp, JSON.stringify(data), {mode:0o600, flag:'wx'});
  await rename(temp, file);
}

// The ordinary queue is randomized. Freeze it once so resuming a remote job
// reproduces its image groups even if other workers have already moved files.
export async function resumeOrder(level, queue, batchSize, flex) {
  const file = path.join(level, '.batch', 'queued-order-v1.json');
  await mkdir(path.dirname(file), { recursive:true });
  const saved = await existing(file);
  if (!saved) {
    await writeFile(file, JSON.stringify({batchSize, queue, flex, orderHash:flex && sha256(queue)}), {flag:'wx', mode:0o600});
    return queue;
  }
  if (saved.flex !== flex || (flex && saved.orderHash!==sha256(saved.queue))) throw Error('Changed Flex selection. Reconcile the original queue first.');
  const active = new Set(queue);
  const remaining = [];
  if (saved.batchSize !== batchSize) throw Error('Batch size changed. Reconcile the original queue first.');
  for (let i=0; i<saved.queue.length; i+=batchSize) {
    const group = saved.queue.slice(i,i+batchSize);
    if (!group.some(f=>active.has(f))) continue;
    if (!group.every(f=>active.delete(f))) throw Error('Partial Batch move. Reconcile the original group first.');
    remaining.push(...group);
  }
  if (active.size) throw Error('New files in an existing Batch plan. Reconcile the original queue first.');
  return remaining;
}

// Bind diagnostics to the actual submitted bytes, including on restart.
// Old q1 claims without a comparison retain their original wire digest.
function bindRequest(row, comparison) {
  if (comparison) {
    const body = row.responsesRequest.body;
    body.prompt_cache_options.comparison_response_id = comparison;
    row.jsonl = row.encode(body);
  }
  row.digest = sha256(row.jsonl);
  row.comparison = comparison;
}

export function verifyDecisions(handle, strict) {
  const expected = new Set(handle.used.map(file => path.basename(file)));
  const {reply} = reconcileDecisionFilenames(handle.completedResult.raw, [...expected]);
  const parsed=JSON.parse(reply);
  if(strict && githubReplyIssues(parsed,[...expected]).length)
    throw Object.assign(Error('Invalid minutes, closing question or file decisions.'),{code:'INVALID_DECISIONS'});
  const {decisions} = parsed;
  if (!Array.isArray(decisions) || decisions.some(d =>
    !['keep','aside'].includes(d?.decision) || !expected.delete(d.filename)) || expected.size) {
    throw Object.assign(Error('Batch decisions must cover the requested filenames exactly once.'),
      {code:'INVALID_DECISIONS'});
  }
}

// An exclusive claim precedes every billable create. Only a known remote ID
// permits a restart. A lost create acknowledgement is deliberately ambiguous.
export async function queuedResponses(items, { limits, submit, collect, ledger, seeded, policy = queuedCachePolicy }) {
  const shared=limits.shared;
  const groups = new Map(), recovery = new Map(), completed = new Map();
  const base = items[0].dirs.base;
  const guards = new Map();
  for (const item of items) {
    const key = item.promptCacheKey;
    if (key && !guards.has(key)) {
      const file = path.join(base, 'tickets', 'rewrite-v1-' + sha256(key) + '.json');
      const saved = await existing(file);
      if (saved !== undefined && (!saved?.rewrite || !saved.comparison || (saved.passed && !saved.check))) {
        throw Error('Incomplete cache recovery record. Reconcile ' + file);
      }
      guards.set(key, {file, saved});
    }
    const id = sha256([item.images, item.minutesMax === 0, item.images.length ? null : item.customId]);
    item.claim = path.join(base, 'tickets', 'q1-' + id + '.json');
    const prior = await existing(item.claim);
    if (prior) {
      bindRequest(item,prior.comparison);
      const roles = key ? ['seed','probe','recheck','reader'] : ['ordinary'];
      if (key && item.model === 'gpt-6.2-sol') roles.push('paired_probe');
      if (prior.digest !== item.digest || !prior.batchId || !roles.includes(prior.role)) {
        throw Error('Changed or uncertain Batch request. Reconcile ' + item.claim + ' before sending again.');
      }
      if (!recovery.has(prior.batchId)) recovery.set(prior.batchId, {role:prior.role, key, rows:[]});
      const job = recovery.get(prior.batchId);
      if (job.role !== prior.role || job.key !== key) throw Error('Conflicting Batch claims.');
      if (prior.role === 'paired_probe') item.pair = prior.pair;
      job.rows.push(item);
    } else {
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
  }

  async function stage(rows, role, batchId) {
    const recovering = Boolean(batchId);
    const first = rows[0], key = first.promptCacheKey;
    const guard = guards.get(key), previous = seeded.get(key);
    if (role === 'paired_probe') {
      const pair = sha256(rows.map(row=>row.digest).sort());
      if (rows.length !== 2 || !first.comparison ||
          rows.some(r=>r.comparison !== first.comparison || (recovering && r.pair !== pair))) {
        throw Error('Reconcile the complete Sol probe pair before continuing.');
      }
      for (const row of rows) row.pair = pair;
    }
    if (role === 'recheck') {
      if (!guard?.saved || rows.length !== 1 ||
          (guard.saved.check && guard.saved.check !== first.digest)) {
        throw Error('Reconcile the original cache recheck before sending again.');
      }
      if (!guard.saved.check) {
        // An exclusive binding survives even if create acknowledgement is lost.
        const binding = guard.file + '.check';
        const saved = await existing(binding);
        if (!saved) await writeFile(binding,JSON.stringify(first.digest),{flag:'wx',mode:0o600});
        else if (saved !== first.digest) throw Error('Reconcile the original cache recheck before sending again.');
        guard.saved.check = first.digest;
        await replace(guard.file,guard.saved);
      }
    }
    if (!batchId) {
      if(shared) await shared.reserve(rows);
      const claim = row => ({digest:row.digest,role,comparison:row.comparison,pair:row.pair});
      for (const row of rows) {
        await writeFile(row.claim, JSON.stringify(claim(row)), {flag:'wx',mode:0o600});
      }
      try {
        const handles = await submit(rows, async id => {
          for (const row of rows) await replace(row.claim, {...claim(row),batchId:id});
        });
        batchId = handles[0].batchId;
      } catch (err) {
        if (!shared && isBillingLimitError(err)) {
          for (const row of rows) if (!(await existing(row.claim)).batchId) await rm(row.claim);
        }
        throw err;
      }
    }
    if (process.env.PHOTO_SELECT_VERBOSE === '1') {
      console.log('OpenAI Batch ' + role + ' · ' + rows.length + ' request(s) · ' + batchId);
    }
    const handles = await collect(rows, batchId);
    if(shared) await shared.settle(rows,handles);
    let invalidReceipt;
    if (role === 'paired_probe') {
      const ids = handles.map(handle=>handle.cacheReceipt?.id);
      if (ids.length !== 2 || new Set(ids).size !== 2 ||
          ids.some(id=>typeof id !== 'string' || !id.trim() || id === first.comparison)) {
        invalidReceipt = Error('Expected two distinct Sol probe responses. Reconcile the saved Batch output.');
      }
    }
    let failure = invalidReceipt, rewrite = false, latest;
    for (const handle of handles) {
      const required = handle.requiredCachedTokens;
      const usage = handle.completedResult.usage;
      const receipt = {...handle.cacheReceipt, role, usage};
      const verified = !invalidReceipt && verifiedRead(usage, required, role === 'seed');
      const row = rows.find(item=>item.customId===handle.customId);
      const claim = await existing(row.claim);
      const repeated = recovering && claim.recorded;
      if (role === 'probe' && !verified && rows.length === 1) {
        // A finished seed may have moved already. Match the paid result as
        // well as the exact request before reusing its one rewrite allowance.
        rewrite = guard.saved
          ? recovering && guard.saved.rewrite === sha256([row.digest,receipt,required])
          : canRecheckRewrite(previous,receipt,required);
      }
      const outcome = invalidReceipt ? 'invalid_receipt' : !key ? 'ordinary' : rewrite ? 'rewrite' : !verified ? 'miss'
        : verifiedRead(usage,required) ? 'read' : 'seed_write';
      await ledger(base, { event:repeated ? 'reused' : 'completed', transport:shared?.transport ?? 'batch', batch_id:batchId,
        custom_id:handle.customId, cache_role:role, requiredCachedTokens:required, verified,
        cache_result:outcome, cache_diagnostic:receipt.diagnostic, ...(repeated ? {} : {usage}) });
      if (!repeated) await replace(row.claim,{...claim,recorded:true});
      if (key && !verified && !rewrite) {
        failure ??= Object.assign(Error('Batch ' + role + ' cached fewer than ' + required +
          ' verified prefix tokens. Further submissions held.'), {code:'PROMPT_CACHE_'+role.toUpperCase()+'_MISS'});
      }
      if (!latest || receipt.created >= latest.created) latest = receipt;
    }
    // Record every billed row in an accepted job before stopping on a miss.
    if (failure) {
      if(shared) await shared.hold(failure.code);
      throw failure;
    }
    for (const handle of handles) {
      try {
        verifyDecisions(handle,shared);
        completed.set(handle.customId,handle);
      } catch(err) {
        if(!shared || !(err instanceof SyntaxError) || rewrite) throw err;
        if(role==='repair') {
          throw Object.assign(Error('Invalid JSON after the single format retry.'),
            {code:'INVALID_JSON',repair_suggestion:{type:'repair_suggestion',patch:''}});
        }
        // Retry the frozen body once with its own durable identity and reservation.
        const original=rows.find(r=>r.customId===handle.customId);
        const customId='repair-'+original.customId;
        const jsonl=JSON.stringify({...JSON.parse(original.jsonl),custom_id:customId})+'\n';
        const row={...original,customId,jsonl,id:customId,safe:customId,digest:sha256(jsonl),
          claim:original.claim+'.repair'};
        const saved=await existing(row.claim);
        if(saved && (saved.digest!==row.digest || !saved.batchId || saved.role!=='repair'))
          throw Error('Reconcile the original format repair.');
        await stage([row],'repair',saved?.batchId);
        completed.set(original.customId,{...completed.get(customId),customId:original.customId});
        if(!saved) await ledger(base,{event:'retry_recovered',custom_id:original.customId});
      }
    }
    if (rewrite && !guard.saved) {
      guard.saved = {rewrite:sha256([first.digest,latest,handles[0].requiredCachedTokens]), comparison:latest.id};
      await writeFile(guard.file,JSON.stringify(guard.saved),{flag:'wx',mode:0o600});
      console.warn('OpenAI Batch rewrote the prefix. Results retained. Reuse unverified until the next single requested group passes.');
    }
    if (role === 'recheck' && !guard.saved.passed) {
      guard.saved.passed = true;
      await replace(guard.file,guard.saved);
    }
    if (key) seeded.set(key,{...latest, liveBase:recovering ? null : base});
  }

  // Recover known jobs before deciding whether a fresh comparison is possible.
  for (const [batchId,{rows,role}] of recovery) await stage(rows,role,batchId);
  for (const [key, rows] of groups) {
    if(shared) {
      const guard=guards.get(key);
      let previous=0;
      while(rows.length) {
        const prior=seeded.get(key);
        const pending=guard?.saved && !guard.saved.passed;
        const {role,width}=shared.next({remaining:rows.length,key,prior,guard:guard?.saved,previous});
        const next=rows.slice(0,width);
        for(const row of next) bindRequest(row,pending?guard.saved.comparison:prior?.id);
        const [partition]=partitionBatchItems(next,limits);
        await stage(partition,role);
        rows.splice(0,partition.length);
        previous=role==='seed'?0:partition.length;
      }
      continue;
    }
    if (!key) {
      for (const row of rows) bindRequest(row);
      for (const partition of partitionBatchItems(rows,limits)) await stage(partition,'ordinary');
      continue;
    }
    const guard = guards.get(key);
    const large = rows.some(row=>row.responsesRequest.budget.inputs.estimatedInputTokens > 272000);
    let width = 1;
    while (rows.length) {
      const prior = seeded.get(key);
      const pending = guard.saved && !guard.saved.passed;
      const age = Date.now()/1000 - prior?.created;
      const fresh = prior?.liveBase === base && typeof prior.id === 'string' && prior.id.trim()
        && Number.isSafeInteger(prior.created) && age >= 0 && age < 1800;
      const expired = policy.probeLimit === 2 ? !fresh : age >= 1800 && prior?.created != null;
      const role = pending ? 'recheck' : !prior && !guard.saved ? 'seed'
        : width === 1 || expired ? 'probe' : 'reader';
      const probingPair = role === 'probe' && policy.probeLimit === 2 && fresh;
      const next = rows.slice(0,role === 'reader' ? width : probingPair ? 2 : 1);
      const comparison = pending ? guard.saved.comparison : prior?.id;
      for (const row of next) bindRequest(row,comparison);
      const [partition] = partitionBatchItems(next,limits);
      rows.splice(0,partition.length);
      await stage(partition,probingPair && partition.length === 2 ? 'paired_probe' : role);
      width = role === 'seed' || (guard.saved && !guard.saved.passed) ? 1
        : policy.readerLimit ?? (large ? Math.min(policy.longContextReaderLimit, partition.length * 2) : limits.maxRequests);
    }
  }
  return items.map(item => completed.get(item.customId));
}
