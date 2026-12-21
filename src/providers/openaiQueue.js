import path from 'node:path';
import { readFile, writeFile, mkdir, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { sha256 } from '../core/knowledgeLive.js';
import { reconcileDecisionFilenames } from '../core/reconcileDecisionFilenames.js';
import { verifiedRead } from '../core/openaiProfiles.js';
import { partitionBatchItems } from '../core/batchAggregation.js';
import { isBillingLimitError } from '../core/providerErrors.js';

async function existing(file) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function replace(file, data) {
  const temp = file + '.' + randomUUID();
  await writeFile(temp, JSON.stringify(data), {mode:0o600, flag:'wx'});
  await rename(temp, file);
}

// The ordinary queue is randomized. Freeze it once so resuming a remote job
// reproduces its image groups even if other workers have already moved files.
export async function resumeOrder(level, queue, batchSize) {
  const file = path.join(level, '.batch', 'queued-order-v1.json');
  await mkdir(path.dirname(file), { recursive:true });
  const saved = await existing(file);
  if (!saved) {
    await writeFile(file, JSON.stringify({batchSize, queue}), {flag:'wx', mode:0o600});
    return queue;
  }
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

// An exclusive claim precedes every billable create. Only a known remote ID
// permits a restart. A lost create acknowledgement is deliberately ambiguous.
export async function queuedResponses(items, { limits, submit, collect, ledger, seeded }) {
  const groups = new Map(), recovery = new Map(), completed = new Map();
  const base = items[0].dirs.base;
  for (const item of items) {
    const key = item.promptCacheKey;
    const id = sha256([item.images, item.minutesMax === 0, item.images.length ? null : item.customId]);
    item.claim = path.join(base, 'tickets', 'q1-' + id + '.json');
    item.digest = sha256(item.jsonl);
    const prior = await existing(item.claim);
    if (prior) {
      if (prior.digest !== item.digest || !prior.batchId) {
        throw Error('Changed or uncertain Batch request. Reconcile ' + item.claim + ' before sending again.');
      }
      if (!recovery.has(prior.batchId)) recovery.set(prior.batchId, {role:prior.role, rows:[]});
      recovery.get(prior.batchId).rows.push(item);
    } else {
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
  }

  async function stage(rows, role, batchId) {
    const recovering = Boolean(batchId);
    if (!batchId) {
      for (const row of rows) {
        await writeFile(row.claim, JSON.stringify({digest:row.digest,role}), {flag:'wx',mode:0o600});
      }
      try {
        const handles = await submit(rows, async id => {
          for (const row of rows) await replace(row.claim, {digest:row.digest,role,batchId:id});
        });
        batchId = handles[0].batchId;
      } catch (err) {
        if (isBillingLimitError(err)) {
          for (const row of rows) if (!(await existing(row.claim)).batchId) await rm(row.claim);
        }
        throw err;
      }
    }
    if (process.env.PHOTO_SELECT_VERBOSE === '1') {
      console.log('OpenAI Batch ' + role + ' · ' + rows.length + ' request(s) · ' + batchId);
    }
    const handles = await collect(rows, batchId);
    for (const handle of handles) {
      const required = handle.requiredCachedTokens;
      const usage = handle.completedResult.usage;
      const verified = verifiedRead(usage, required, role === 'seed');
      const row = rows.find(item=>item.customId===handle.customId);
      const claim = await existing(row.claim);
      const repeated = recovering && claim.recorded;
      await ledger(base, { event:repeated ? 'reused' : 'completed', transport:'batch', batch_id:batchId,
        custom_id:handle.customId, cache_role:role, requiredCachedTokens:required, verified,
        ...(repeated ? {} : {usage}) });
      if (!repeated) await replace(row.claim,{...claim,recorded:true});
      if (role !== 'ordinary' && !verified) {
        throw Object.assign(Error('Batch ' + role + ' cached fewer than ' + required +
          ' verified prefix tokens. Further submissions held.'), {code:'PROMPT_CACHE_'+role.toUpperCase()+'_MISS'});
      }
      // Check the whitelist before a valid cache hit can release new paid work.
      const expected = new Set(handle.used.map(file => path.basename(file)));
      const {reply} = reconcileDecisionFilenames(handle.completedResult.raw, [...expected]);
      const {decisions} = JSON.parse(reply);
      if (!Array.isArray(decisions) || decisions.some(d =>
        !['keep','aside'].includes(d?.decision) || !expected.delete(d.filename)) || expected.size) {
        throw Object.assign(Error('Batch decisions must cover the requested filenames exactly once.'),
          {code:'INVALID_DECISIONS'});
      }
      completed.set(handle.customId, handle);
    }
  }

  // Old results can finish their own curation but never authorize new fanout.

  for (const [batchId,{rows,role}] of recovery) {
    await stage(rows,role,batchId);
    if (role !== 'ordinary') seeded.add(rows[0].promptCacheKey);
  }
  for (const [key, rows] of groups) {
    if (key) {
      if (!seeded.has(key)) {
        await stage([rows.shift()], 'seed');
        seeded.add(key);
      }
      if (rows.length) await stage([rows.shift()], 'probe');
    }
    for (const partition of partitionBatchItems(rows, limits)) {
      await stage(partition, key ? 'reader' : 'ordinary');
    }
  }
  return items.map(item => completed.get(item.customId));
}
