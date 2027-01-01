import { it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import {legacyGroups} from './helpers/legacyPair.js';
import { runQueues } from '../src/pair/queues.js';
import { ALLOCATION_DEFAULTS } from '../src/core/pairAllocation.js';
import { Lane } from '../src/pair/dispatch.js';
import { folder, Journal } from '../src/pair/journal.js';
import { planPair, loadPlan } from '../src/pair/plan.js';

vi.setConfig({ testTimeout: 30000 });
let base;
afterEach(() => {
  if (base) fs.rmSync(base, { recursive: true, force: true });
});
async function fixture({ long = false, budget = 4, sharedWorkers = 2, per = 1, photos = 34 } = {}) {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pair-queues-')));
  const dir = folder(base, 'input'),
    workspace = path.join(base, 'work');
  const img = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'blue' } })
    .jpeg()
    .toBuffer();
  for (let i = 0; i < photos; i++) fs.writeFileSync(path.join(dir, i + '.jpg'), img);
  const context = path.join(base, 'brief.md');
  const text = long ? 'A quiet meeting. '.repeat(300) : '';
  fs.writeFileSync(context, text);
  await planPair(
    {
      dir,
      workspace,
      basis: 'fresh',
      'no-people': true,
      curators: 'A, B',
      'luna-account': 'a',
      'meta-account': 'b',
      'budget-usd': String(budget),
      'request-limit': '32',
      ...(long && { context }),
    },
    {}
  );
  const { digest: id, plan } = loadPlan(workspace);
  plan.version = 2;
  Object.assign(plan.policy, {
    sharedWorkers,
    schedule: 'auto',
    allocation: ALLOCATION_DEFAULTS,
    workers: { luna: per, meta: per },
  });
  const level = folder(workspace, 'level-001');
  folder(level, 'replies');
  const calls = [],
    joined = new Set();
  const ctx = {
    level: 1,
    id,
    dir: level,
    j: await Journal.open(workspace, id),
    plan,
    text,
    keys: { luna: 'test-key-luna', meta: 'test-key-meta' },
    responseIds: new Set(),
    lanes: { luna: new Lane('luna', per), meta: new Lane('meta', per) },
    map: new Map(plan.inv.items.map((i) => [i.id, i])),
    hostPressure: () => null,
    fetcher: async (url, init) => {
      const role = url.includes('openai.com') ? 'luna' : 'meta';
      const body = JSON.parse(init.body);
      const files = (body.input?.at(-1) ?? body.messages[1]).content
        .filter((c) => c.text?.startsWith('{"filename"'))
        .map((c) => JSON.parse(c.text).filename);
      const index = calls.length;
      calls.push({ role, files });
      const output = JSON.stringify({
        minutes: [{ speaker: 'A', text: 'What comes next?' }],
        decisions: files.map((filename) => ({ filename, decision: 'keep', reason: 'Symmetry' })),
      });
      const envelope =
        role === 'luna'
          ? {
              id: 'resp_' + index,
              model: body.model,
              status: 'completed',
              service_tier: 'flex',
              output: [{ type: 'message', content: [{ type: 'output_text', text: output }] }],
              usage: {
                input_tokens: 5500,
                output_tokens: 109,
                input_tokens_details: {
                  cached_tokens: 0,
                  cache_write_tokens: long && calls.filter((a) => a.role === 'luna').length === 1 ? 5000 : 0,
                },
              },
            }
          : {
              id: 'meta_' + index,
              model: body.model,
              choices: [{ finish_reason: 'stop', message: { content: output } }],
              usage: {
                prompt_tokens: 5500,
                completion_tokens: 109,
                prompt_tokens_details: { cached_tokens: 0 },
              },
            };
      return (await ctx.intercept?.(role, envelope)) ?? Response.json(envelope);
    },
  };
  const run = () =>
    runQueues(ctx, plan.groups, {
      keyFor: (l, i) => l + '-' + i,
      join(ctx, key, g, i) {
        const row = ctx.j.get(key);
        if (!row?.luna.receipt || !row?.meta.receipt) return false;
        joined.add(i);
        return true;
      },
    });
  const count = (r) => calls.filter((c) => c.role === r).length;
  return { ctx, calls, joined, run, count };
}

it.each(['luna', 'meta'])('lets %s finish while its peer holds one open request', async (fast) => {
  const { ctx, run, count, joined } = await fixture();
  let unblock;
  const wait = new Promise((r) => {
    unblock = r;
  });
  ctx.intercept = (role) => (role === fast ? null : wait);
  const work = run();
  try {
    await vi.waitFor(() => expect(count(fast)).toBe(4), { timeout: 10000, interval: 10 });
    expect(joined.size).toBe(0);
  } finally {
    unblock();
    await work;
  }
  expect(joined.size).toBe(4);
  expect(ctx.j.get('schedule').active).toEqual({ luna: 0, meta: 0 });
});
it('can always finish an already reserved counterpart, even at exactly zero free slots', async () => {
  const { ctx, run, calls, joined } = await fixture({ budget: 0.55, sharedWorkers: 1 });
  ctx.plan.policy.caps.total.requests = 10;
  expect(await run()).toBeUndefined();
  expect(joined.size).toBe(4);
  expect(calls.map((a) => a.role)).toEqual(['luna', 'meta', 'luna', 'meta', 'luna', 'meta', 'luna', 'meta']);
  expect(ctx.j.used.luna.requests + ctx.j.used.meta.requests).toBe(8);
});
it('isolates a throttle, keeps a liability, and resumes only missing work', async () => {
  const { ctx, count, run } = await fixture();
  ctx.intercept = (r) =>
    r === 'meta' ? Response.json({ error: { code: 'rate_limit_exceeded' } }, { status: 429 }) : null;
  expect(await run()).toBe('service');
  expect(count('luna')).toBe(4);
  expect(count('meta')).toBe(1);
  expect(ctx.j.get('schedule').pauses.meta).toBe('service');
  expect(ctx.j.get('schedule').etaSeconds).toBeNull();
  ctx.intercept = null;
  expect(await run()).toBe('held');
  expect(count('meta')).toBe(4);
  expect(count('luna')).toBe(4);
  ctx.replace = ctx.j.get('1-0').meta.attempts[0].hash;
  expect(await run()).toBeUndefined();
  expect(count('meta')).toBe(5);
  expect(count('luna')).toBe(4);
});
it('only reserves the authorized pilot subset and preserves the verified pilot at launch', async () => {
  const { ctx, joined, count, run } = await fixture();
  ctx.allowed = new Set([3, 1]);
  expect(await run()).toBeUndefined();
  expect(joined).toEqual(new Set([3, 1]));
  expect(ctx.j.get('1-0')).toBeUndefined();
  expect(count('luna')).toBe(2);
  ctx.allowed = null;
  expect(await run()).toBeUndefined();
  expect(count('luna')).toBe(4);
  expect(count('meta')).toBe(4);
});
it('holds a failed cache probe without blocking Meta', async () => {
  const { ctx, run, count } = await fixture({ long: true, per: 3, sharedWorkers: 4 });
  expect(await run()).toBe('cache');
  expect(count('luna')).toBe(2);
  expect(count('meta')).toBe(4);
  expect(ctx.j.get('schedule').pauses.luna).toBe('cache');
});
it('drains in flight work before stopping both readers when metering is unknown', async () => {
  const { ctx, run, calls } = await fixture();
  ctx.intercept = (role, envelope) => {
    if (role === 'luna') delete envelope.usage;
  };
  expect(await run()).toBe('meter');
  expect(calls.length).toBeLessThanOrEqual(2);
  expect(ctx.j.used.luna.micros).toBeGreaterThan(0);
});
it('holds before sending on stale ownership', async () => {
  const { ctx, run, calls } = await fixture();
  ctx.validateOwnership = async () => {
    throw Error('stale');
  };
  await expect(run()).rejects.toThrow(/stale/);
  expect(calls.length).toBe(0);
});
it('uses the last slot after a restart for funded Meta even when a fresh Luna pair cannot fit', async () => {
  const { ctx, run, joined, calls } = await fixture({ sharedWorkers: 1, budget: 0.55 });
  ctx.plan.policy.caps.total.requests = 4;
  const pause = new AbortController();
  ctx.signal = pause.signal;
  ctx.intercept = () => {
    pause.abort();
  };
  expect(await run()).toBe('paused');
  expect(calls.map((a) => a.role)).toEqual(['luna']);
  ctx.intercept = null;
  ctx.signal = null;
  expect(await run()).toBe('budget');
  expect(calls.map((a) => a.role)).toEqual(['luna', 'meta']);
  expect(joined.size).toBe(1);
});
it('shows measured rates under lending once enough work is verified', async () => {
  const { ctx, run } = await fixture();
  ctx.plan.policy.allocation = { ...ALLOCATION_DEFAULTS, minCompletions: 2 };
  let now = 0;
  ctx.now = () => now;
  ctx.intercept = () => {
    now += 30000;
  };
  await run();
  const schedule = ctx.j.get('schedule');
  expect(schedule.etaSeconds).toBe(0);
  expect(schedule.rates.meta).toBeCloseTo(4 / 240);
  expect(schedule.rates.luna).toBeCloseTo(4 / 240);
});
it('reserves policy disk space and stops admissions on storage pressure', async () => {
  const { ctx, run, calls } = await fixture();
  delete ctx.hostPressure;
  ctx.plan.policy.reserveBytes = Number.MAX_SAFE_INTEGER;
  expect(await run()).toBe('storage');
  expect(calls).toHaveLength(0);
});
it('repairs malformed JSON once under the original reservation and saves both attempts', async () => {
  const { ctx, run, count } = await fixture();
  ctx.intercept = (role, envelope) => {
    if (role === 'meta' && count(role) === 1) envelope.choices[0].message.content = '{';
  };
  expect(await run()).toBeUndefined();
  expect(count('meta')).toBe(5);
  expect(count('luna')).toBe(4);
  expect(ctx.j.get('1-0').meta.attempts.map((a) => a.event)).toEqual(['parse', 'retry_recovered']);
});
it('stops both readers on account failure and drains any open requests', async () => {
  const { ctx, run, calls } = await fixture();
  ctx.intercept = (r) => (r === 'luna' ? new Response('', { status: 401 }) : null);
  expect(await run()).toBe('service');
  expect(calls.length).toBeLessThanOrEqual(2);
  expect(ctx.j.get('schedule').etaSeconds).toBeNull();
});
it.each(['insufficient_quota', undefined])(
  'halts both readers on an unclassified or billing 429 %s',
  async (code) => {
    const { ctx, run, calls } = await fixture();
    ctx.intercept = (r) => (r === 'luna' ? Response.json({ error: { code } }, { status: 429 }) : null);
    expect(await run()).toBe('service');
    expect(calls.length).toBeLessThanOrEqual(2);
    expect(ctx.stop).toBe('service');
  }
);
it('pauses both providers on repeated response IDs', async () => {
  const { ctx, run, count } = await fixture({ sharedWorkers: 1 });
  ctx.intercept = (role, envelope) => {
    if (role === 'luna') envelope.id = 'resp_one';
  };
  expect(await run()).toBe('reconcile');
  expect(count('luna')).toBe(2);
  expect(count('meta')).toBe(1);
  expect(ctx.j.get('1-1').luna.held).toBe('duplicate');
});
it('backs off under host pressure then lends idle slots under the same shared ceiling', async () => {
  const { ctx, run, joined } = await fixture({ sharedWorkers: 4, per: 4 });
  let peak = 0,
    active = 0,
    target = 2;
  const waiting = [];
  let now = 0;
  ctx.now = () => now;
  ctx.hostPressure = () => (now === 0 ? 'memory' : null);
  ctx.intercept = async () => {
    active++;
    peak = Math.max(peak, active);
    if (!now) expect(active).toBeLessThanOrEqual(2);
    if (active < target) await new Promise((resolve) => waiting.push(resolve));
    else {
      target = target === 2 ? 3 : 1;
      for (const resolve of waiting.splice(0)) resolve();
    }
    now += 1000;
    active--;
  };
  expect(await run()).toBeUndefined();
  expect(peak).toBeGreaterThan(2);
  expect(peak).toBeLessThanOrEqual(4);
  expect(joined.size).toBe(4);
});

// Run the same journal, transport and verification with a virtual cooldown clock.
function recover(ctx) {
  const waits = [];
  let now = Date.now();
  ctx.now = () => now;
  ctx.recoverService = true;
  ctx.setTimer = (wake, delay) => setTimeout(() => {
    waits.push(delay);
    now += delay;
    wake();
  }, 5);
  return waits;
}

it('wakes both drained readers on untouched groups, retaining both ambiguous charges and rechecking cache', async () => {
  const { ctx, run, calls, count, joined } = await fixture({long:true});
  const waits = recover(ctx);
  ctx.intercept = (role, answer) => {
    if (count(role) === 1) throw new TypeError('fetch failed');
    if (role === 'luna') {
      const usage = answer.usage.input_tokens_details;
      if (count(role) === 2) usage.cache_write_tokens = 5000;
      else usage.cached_tokens = 5000;
    }
  };
  expect(await run()).toBe('held');
  expect(waits.length).toBeGreaterThan(0);
  for (const r of ['luna','meta']) {
    expect(count(r)).toBe(4);
    expect(new Set(calls.filter(c => c.role === r).flatMap(c => c.files)).size).toBe(34);
    const rows = [...ctx.j.rows].filter(([k]) => /^1-/.test(k)).map(([,v]) => v[r]);
    const held = rows.filter(s => s.held);
    expect(held).toHaveLength(1);
    expect(held[0].held).toBe('uncertain');
    expect(ctx.j.used[r].micros).toBe(held[0].reserve + rows.reduce((n,s) => n + (s.attempts[0].micros ?? 0), 0));
    if (r === 'luna') expect(rows.filter(s=>s.receipt).map(s=>s.attempts[0].phase).sort()).toEqual(['probe','reader','seed']);
  }
  expect(joined.size).toBeGreaterThanOrEqual(2);
});

it('observes Retry-After, preserves popped but unsent reservations and lets the healthy reader finish', async () => {
  const { ctx, run, count, calls } = await fixture({ per: 3, sharedWorkers: 6 });
  const waits = recover(ctx);
  ctx.intercept = role => role === 'meta' && count(role) === 1
    ? Response.json({error:{code:'rate_limit_exceeded'}},{status:429, headers:{'Retry-After':'75'}}) : null;
  expect(await run()).toBe('held');
  expect(waits[0]).toBeGreaterThanOrEqual(75000);
  for (const role of ['luna','meta']) {
    expect(count(role)).toBe(4);
    expect(new Set(calls.filter(c => c.role === role).flatMap(c => c.files)).size).toBe(34);
  }
});

it('stops repeated failures after three spaced checks and never replays an ambiguous request', async () => {
  const { ctx, run, count } = await fixture();
  const waits = recover(ctx);
  ctx.intercept = r => r === 'meta' ? new Response('', {status:503}) : null;
  expect(await run()).toBe('service');
  expect(waits).toEqual([30000,60000,120000]);
  expect(count('meta')).toBe(4);
  expect(count('luna')).toBe(4);
  expect(ctx.j.get('schedule').recovery.meta.phase).toBe('stopped');
});

it('cancels the cooldown promptly on Control-C and dispatches nothing more', async () => {
  const { ctx, run, count } = await fixture();
  recover(ctx);
  const controller = new AbortController();
  ctx.signal = controller.signal;
  ctx.setTimer = () => setTimeout(()=>controller.abort(), 5);
  ctx.intercept = () => new Response('',{status:503});
  expect(await run()).toBe('paused');
  expect(count('luna')).toBe(1);
  expect(count('meta')).toBe(1);
});

it('keeps real cache misses closed even when service recovery is enabled', async () => {
  const { ctx, run, count } = await fixture({long:true});
  const waits = recover(ctx);
  expect(await run()).toBe('cache');
  expect(count('luna')).toBe(2);
  expect(waits).toEqual([]);
});

it('gives a pending cache check the next free preparation slot without raising the four-slot cap', async () => {
  const { localPreparations } = await import('../src/pair/groupCheck.js');
  const starts = [], releases = [];
  const local = localPreparations(async (_,g) => {
    starts.push(g);
    await new Promise(resolve => releases.push(resolve));
  });
  const jobs = Array.from({length:6},(_,i) => local({},i,i,i === 5));
  expect(starts).toEqual([0,1,2,3]);
  releases.shift()();
  await jobs[0];
  expect(starts).toEqual([0,1,2,3,5]);
  releases.splice(0).forEach(done => done());
  await jobs[1];
  releases.shift()();
  await Promise.all(jobs);
});

it('does not reset the failure limit on a seed when each cache probe fails', async () => {
  const { ctx, run, count } = await fixture({long:true, photos:94});
  const waits = recover(ctx);
  ctx.intercept = (role, answer) => {
    if (role !== 'luna') return;
    if (count(role) % 2 === 0) return new Response('', {status:503});
    answer.usage.input_tokens_details.cache_write_tokens = 5000;
  };
  expect(await run()).toBe('service');
  expect(count('luna')).toBe(8);
  expect(waits).toEqual([30000,60000,120000]);
});

it.each([422, 429, 401])('never auto-recovers unclassified HTTP %s or account errors', async status => {
  const { ctx, run, count } = await fixture();
  const waits = recover(ctx);
  ctx.intercept = r => r === 'meta' ? new Response('', {status}) : null;
  expect(await run()).toBe('service');
  expect(count('meta')).toBe(1);
  expect(waits).toEqual([]);
});

it('distinguishes a connect timeout from a certificate failure and an excessive service delay', async () => {
  const { transientFailure, cooldown } = await import('../src/core/pairRecovery.js');
  const failure = code => new TypeError('fetch failed', { cause: { code } });
  expect(transientFailure(failure('CERT_HAS_EXPIRED'))).toBe(false);
  expect(transientFailure(failure('UND_ERR_CONNECT_TIMEOUT'))).toBe(true);
  expect(cooldown(null,1000,'3601').phase).toBe('stopped');
});

it.each(['request','body','envelope'])('isolates an unreadable provider %s after dispatch without replay', async stage => {
  const {ctx,run,count,joined,calls} = await fixture();
  const waits = recover(ctx);
  ctx.intercept = role => {
    if (role !== 'meta' || count('meta') !== 1) return;
    if (stage === 'request') throw new TypeError('fetch failed', {cause:new Error('socket ended')});
    if (stage === 'body') return {status:200,ok:true,text:async()=>{throw new TypeError('terminated')}};
    return new Response('<private unreadable bytes>');
  };
  expect(await run()).toBe('held');
  expect(waits.length).toBeGreaterThan(0);
  expect(count('meta')).toBe(4);
  expect(joined.size).toBe(3);
  expect(new Set(calls.filter(c=>c.role==='meta').flatMap(c=>c.files)).size).toBe(34);
  const held=[...ctx.j.rows.values()].find(x=>x.meta?.held).meta;
  expect(held.held).toBe('uncertain');
  expect(held.attempts).toHaveLength(1);
  expect(held.attempts[0].transport).toBe(stage);
  expect(fs.readFileSync(ctx.j.file,'utf8')).not.toContain('private unreadable bytes');
});
it.each(['certificate','redirect','preflight'])('keeps %s errors out of service recovery',async cause=>{
  const {ctx,run,count}=await fixture();
  const waits=recover(ctx);
  if(cause==='preflight')ctx.keys.meta='';
  else ctx.intercept=r=>{
    if(r==='meta')throw new TypeError('fetch failed',{cause: cause==='certificate'?
      Object.assign(Error('expired'),{code:'CERT_HAS_EXPIRED'}):Error('unexpected redirect')});
  };
  expect(await run()).toBe('reconcile');
  expect(waits).toEqual([]);
  expect(count('meta')).toBe(cause==='preflight'?0:1);
  expect(ctx.j.get('schedule').draining).toBe('reconcile');
});

function routine(ctx, limit = 1) {
  ctx.routine = { limit, used: 0 };
  return recover(ctx);
}

it('recovers a previously held, intact vote without another request or rewriting its evidence', async () => {
  const { ctx, run, calls } = await fixture({photos:10});
  await legacyGroups(ctx.plan);
  ctx.intercept = (r, a) => {
    if (r === 'meta') {
      const message = a.choices[0].message, result = JSON.parse(message.content);
      result.decisions.push(result.decisions[0]);
      message.content = JSON.stringify(result);
    }
  };
  expect(await run()).toBe('held');
  const saved = ctx.j.get('1-0').meta.attempts;
  routine(ctx,0);
  expect(await run()).toBeUndefined();
  expect(ctx.j.get('1-0').meta.receipt.recovery).toMatch(/identical repeat/);
  expect(ctx.j.get('1-0').meta.attempts).toEqual(saved);
  expect(await run()).toBeUndefined();
  expect(calls).toHaveLength(2);
});

it('respects Retry-After on a final-group outage and retries only that reader, at most once', async () => {
  const {ctx,run,count,calls} = await fixture({photos:10});
  const waits = routine(ctx, 4);
  ctx.intercept = r => r === 'meta' ? new Response('', {status:504,headers:{'retry-after':'65'}}) : null;
  await run();
  expect(count('meta')).toBe(2);
  expect(waits[0]).toBeGreaterThanOrEqual(65000);
  expect(calls.filter(c => c.role === 'meta')[1]).toEqual(calls.find(c => c.role === 'meta'));
  expect(count('luna')).toBe(1);
  expect(ctx.j.get('1-0').meta.attempts).toHaveLength(2);
  expect(ctx.j.used.meta.micros).toBe(2*ctx.j.get('1-0').meta.reserve);
  await run();
  expect(count('meta')).toBe(2);
});

it('shares one extra attempt between competing invalid groups and never retries its parse failure', async () => {
  const {ctx,run,count} = await fixture({photos:30,sharedWorkers:6,per:3});
  routine(ctx);
  const seen = new Set();
  ctx.intercept = (r,a) => {
    if (r !== 'meta') return;
    const msg = a.choices[0].message;
    const val = JSON.parse(msg.content), file = val.decisions.pop().filename;
    msg.content = seen.has(file) ? '{' : JSON.stringify(val);
    seen.add(file);
  };
  expect(await run()).toBe('held');
  expect(count('meta')).toBe(4);
  expect(count('luna')).toBe(3);
  expect(ctx.routine.used).toBe(1);
  expect(ctx.j.used.meta.requests).toBe(4);
  await run();
  expect(count('meta')).toBe(4);
});

it('restores a funded cooldown across restart and checks for a late original right before retry', async () => {
  const {ctx, run, count} = await fixture({photos:10});
  const waits = routine(ctx);
  const stop = new AbortController();
  ctx.signal = stop.signal;
  ctx.intercept = r => r === 'meta' ? new Response('', {status:503,headers:{'Retry-After':'90'}}) : null;
  ctx.progress = () => { if (ctx.j.get('1-0').meta.routineFor) stop.abort(); };
  expect(await run()).toBe('paused');
  expect(waits).toEqual([]);
  const { retryStatus } = await import('../src/pair/routine.js');
  ctx.j = await Journal.open(ctx.plan.root,ctx.id);
  ctx.j.set('retry-policy',{limit:1});
  ctx.routine = retryStatus(ctx.j);
  expect(ctx.routine).toEqual({limit:1, used:1});
  ctx.signal = ctx.progress = null;
  const oldTimer = ctx.setTimer;
  ctx.setTimer = (wake, delay) => oldTimer(() => {
    const file = ctx.j.get('1-0').meta.routineFor;
    fs.writeFileSync(path.join(ctx.dir, 'replies',file+'.json'), '{}');
    wake();
  },delay);
  await expect(run()).rejects.toThrow(/late response/i);
  expect(waits[0]).toBeGreaterThanOrEqual(90000);
  expect(count('meta')).toBe(1);
});

it('leaves unknown failures, auth and exhausted caps on hold even with a retry grant', async () => {
  const { missingAttempt } = await import('../src/pair/routine.js');
  expect(missingAttempt({event:'uncertain'})).toBe(false);
  expect(missingAttempt({event:'HTTP_401',retryAt:10})).toBe(false);
  expect(missingAttempt({event:'HTTP_504',retryAt:null})).toBe(false);
  expect(missingAttempt({event:'HTTP_504'})).toBe(true);
  const {ctx, run, count} = await fixture({photos:10});
  routine(ctx);
  ctx.intercept = r => r === 'meta' ? new Response('',{status:502}) : null;
  // Reopen a historical server hold under a tighter available balance.
  ctx.routine.limit = 0;
  await run();
  ctx.routine.limit = 1;
  ctx.plan.policy.caps.meta.requests = ctx.j.used.meta.requests;
  expect(await run()).toBe('held');
  ctx.plan.policy.caps.meta.requests++;
  ctx.plan.policy.caps.total.micros = ctx.j.used.meta.micros + ctx.j.used.luna.micros;
  expect(await run()).toBe('held');
  expect(count('meta')).toBe(1);
  expect(ctx.routine.used).toBe(0);
});

it('rejects contradictory JSON keys even when a permissive decoder would keep a complete final value', async () => {
  const {ctx,run,count} = await fixture({photos:10});
  routine(ctx,2);
  ctx.intercept = (role, raw) => {
    if (role === 'meta') {
      const message = raw.choices[0].message;
      message.content = message.content.replace('"decision":"keep"', '"decisi\\u006fn":"aside","decision":"keep"');
    }
  };
  expect(await run()).toBe('held');
  expect(ctx.j.get('1-0').meta.receipt).toBeUndefined();
  expect(count('meta')).toBe(1);
  expect(ctx.routine.used).toBe(0);
});

it.each([true,false])('recovers interrupted intents, local reply present = %s', async saved => {
  const {ctx,run,count} = await fixture({photos:10});
  const waits = routine(ctx);
  const append = ctx.j.set.bind(ctx.j);
  ctx.j.set = (k,v) => {
    if (k === '1-0' && v.meta?.receipt) throw new Error('crash before receipt');
    append(k,v);
  };
  await expect(run()).rejects.toThrow(/crash before receipt/);
  ctx.j = await Journal.open(ctx.plan.root,ctx.id);
  const {hash} = ctx.j.get('1-0').meta.attempts[0];
  if (!saved) fs.unlinkSync(path.join(ctx.dir,'replies',hash+'.json'));
  ctx.responseIds = new Set();
  ctx.stop = undefined;
  expect(await run()).toBeUndefined();
  expect(count('meta')).toBe(saved ? 1 : 2);
  expect(count('luna')).toBe(1);
  expect(ctx.routine.used).toBe(saved ? 0 : 1);
  expect(waits).toEqual(saved ? [] : [30000]);
  expect(ctx.j.get('1-0').meta.receipt).toBeDefined();
});

// Wait for independent work before advancing the clock. A provider-wide pause
// must wake even if it prevented the next independent dispatch.
function idleClock(ctx, role, independentSent) {
  routine(ctx);
  const timer = ctx.setTimer;
  ctx.setTimer = (wake, delay) => {
    if (ctx.pauses[role] || independentSent()) return timer(wake, delay);
  };
}

it.each(['luna', 'meta'])('keeps a healthy %s reader moving past a single transport fault', async role => {
  const { ctx, run, calls, count, joined } = await fixture({ long: true, sharedWorkers: 1, photos: 70 });
  idleClock(ctx, role, () => count(role) >= 7);
  const times = [], gate = ctx.lanes[role].gate;
  ctx.intercept = (r, body) => {
    if (r === 'luna' && count(r) > 1) body.usage.input_tokens_details.cached_tokens = 5000;
    if (r !== role) return;
    times.push(ctx.now());
    if (count(r) === 5) return new Response('', { status: 504 });
  };
  const state = await run();
  const files = calls.filter(c => c.role === role).map(c => c.files);
  expect(times[5]).toBe(times[4]);
  expect(new Set(files.slice(0, 7).flat()).size).toBe(70);
  expect(files[7]).toEqual(files[4]);
  expect(times[7] - times[4]).toBeGreaterThanOrEqual(30000);
  expect(ctx.lanes[role].gate).toBe(gate);
  expect(gate.active).toBe(0);
  expect(gate.closed).toBe(false);
  expect(state).toBeUndefined();
  expect(joined.size).toBe(7);
  expect(ctx.routine.used).toBe(1);
  expect(ctx.j.used[role].requests).toBe(8);
  expect(count(role === 'luna' ? 'meta' : 'luna')).toBe(7);
});

it('restores only the isolated deadline across restart and preserves the retry counter', async () => {
  const { ctx, run, count, calls } = await fixture({ sharedWorkers: 1, photos: 50 });
  idleClock(ctx, 'meta', () => count('meta') >= 5);
  const stop = new AbortController(), times = [];
  ctx.signal = stop.signal;
  ctx.j.set('retry-policy', { limit: 1 });
  ctx.intercept = role => {
    if (role !== 'meta') return;
    times.push(ctx.now());
    if (count(role) === 3) return new Response('', { status: 504 });
  };
  ctx.progress = () => { if (ctx.routine.used) stop.abort(); };
  expect(await run()).toBe('paused');
  expect(count('meta')).toBe(3);
  ctx.signal = ctx.progress = null;
  ctx.lanes = { luna: new Lane('luna', 1), meta: new Lane('meta', 1) };
  ctx.j = await Journal.open(ctx.plan.root, ctx.id);
  const { retryStatus } = await import('../src/pair/routine.js');
  ctx.routine = retryStatus(ctx.j);
  expect(await run()).toBeUndefined();
  const sent = calls.filter(c => c.role === 'meta');
  expect(times[3]).toBe(times[2]);
  expect(times[5] - times[2]).toBeGreaterThanOrEqual(30000);
  expect(sent[5]).toEqual(sent[2]);
  expect(count('luna')).toBe(5);
  expect(ctx.routine).toEqual({ limit: 1, used: 1 });
  expect(await run()).toBeUndefined();
  expect(calls).toHaveLength(11);
});

it('escalates a second transport failure to a provider pause and respects its longer deadline', async () => {
  const { ctx, run, count, joined } = await fixture({ photos: 60, sharedWorkers: 1 });
  idleClock(ctx, 'meta', () => count('meta') >= 6);
  ctx.routine.limit = 2;
  const times = [];
  ctx.intercept = role => {
    if (role !== 'meta') return;
    times.push(ctx.now());
    if (count(role) === 3) return new Response('', { status: 504 });
    if (count(role) === 4)
      return Response.json({ error: { code: 'rate_limit_exceeded' } },
        { status: 429, headers: { 'retry-after': '75' } });
  };
  expect(await run()).toBeUndefined();
  expect(times[3]).toBe(times[2]);
  expect(times[4] - times[3]).toBeGreaterThanOrEqual(75000);
  expect(count('luna')).toBe(6);
  expect(count('meta')).toBe(8);
  expect(joined.size).toBe(6);
});

it('keeps an isolated successor funded but unsent after a real Luna cache miss', async () => {
  const { ctx, run, count } = await fixture({ long: true, sharedWorkers: 1, photos: 70 });
  idleClock(ctx, 'luna', () => count('luna') >= 7);
  ctx.intercept = (role, body) => {
    if (role !== 'luna') return;
    const n = count(role);
    if (n > 1 && n < 5) body.usage.input_tokens_details.cached_tokens = 5000;
    if (n === 5) return new Response('', { status: 504 });
  };
  expect(await run()).toBe('cache');
  expect(count('luna')).toBe(6);
  expect(count('meta')).toBe(7);
  expect(ctx.lanes.luna.gate.closed).toBe(true);
  const pending = [...ctx.j.rows.values()].find(row => row.luna?.routineFor).luna;
  expect(pending.left).toBe(1);
  expect(pending.attempts).toHaveLength(1);
});

it('preserves a long provider stop across a manual restart without funding a successor', async () => {
  const {ctx,run,count} = await fixture({photos:30});
  const waits = routine(ctx);
  ctx.intercept = r => r === 'meta' && count(r) === 1
    ? new Response('', { status:503, headers:{'Retry-After':'7200'} }) : null;
  expect(await run()).toBe('service');
  ctx.j = await Journal.open(ctx.plan.root,ctx.id);
  expect(await run()).toBe('service');
  expect(waits).toEqual([]);
  expect(count('meta')).toBe(1);
  expect(ctx.routine.used).toBe(0);
  const start=ctx.now();
  ctx.now=()=>start + 7200001;
  expect(await run()).toBe('held');
  expect(count('meta')).toBe(3);
  expect(ctx.routine.used).toBe(0);
});

// Full automatic runs keep both readers independent without committing the
// entire project to the faster reader while the other is waiting on a seed.
it.each(['luna','meta'])('bounds %s reservations while its peer is stalled, then resumes both', async fast=>{
  const {ctx,count,run,joined} = await fixture({photos:80});
  recover(ctx);
  const slow = fast === 'meta' ? 'luna' : 'meta';
  let release;
  const gate = new Promise(resolve => {release=resolve;});
  ctx.intercept = r => r===slow ? gate : null;
  const work = run();
  try {
    await vi.waitFor(()=>expect(count(fast)).toBeGreaterThanOrEqual(4), {timeout:5000});
    await new Promise(resolve=>setTimeout(resolve,100));
    expect(count(slow)).toBe(1);
    expect(count(fast)).toBeLessThanOrEqual(5); // one active plus four waiting
    expect(ctx.j.get('1-5')).toBeUndefined();
  } finally {
    release();
    await work;
  }
  expect(joined.size).toBe(8);
  expect(count('meta')).toBe(8);
  expect(count('luna')).toBe(8);
  expect(ctx.j.get('schedule')).toMatchObject({advanceLimit:4,waiting:{luna:0,meta:0}});
});

it('prefers a verified peer to an older held peer and preserves previously funded work', async()=>{
  const {ctx,run,calls,joined}=await fixture({photos:30,sharedWorkers:1});
  const {claim}=await import('../src/pair/dispatch.js');
  const {buildGroup}=await import('../src/pair/plan.js');
  const {dispatch}=await import('../src/pair/dispatch.js');
  ctx.pauses={};
  ctx.intercept=()=>new Response('',{status:504});
  for(const [i,g] of ctx.plan.groups.entries()){
    expect(claim(ctx,'1-'+i,g)).toBe(true);
    const wires=await buildGroup(g,ctx.map,ctx.text);
    await dispatch(ctx,'1-'+i,'meta',wires.meta);
    ctx.intercept=null;
    ctx.pauses={};
    ctx.lanes.meta=new Lane('meta',1);
  }
  const metaFiles=calls.map(c=>c.files);
  recover(ctx);
  expect(await run()).toBe('held');
  expect(calls.filter(c=>c.role==='luna').map(c=>c.files)).toEqual([metaFiles[1],metaFiles[2],metaFiles[0]]);
  expect(joined.size).toBe(2);
  expect(ctx.j.get('1-0').meta.attempts).toHaveLength(1);
});

it('waits for Flex capacity then uses fresh groups after exhausting the retry allowance',async()=>{
  const {ctx,run,calls,count,joined}=await fixture({sharedWorkers:1});
  const waits=routine(ctx,100);
  ctx.routine.used=100;
  ctx.intercept=r=>r==='luna'&&count(r)===1 ?
    Response.json({error:{code:'flex_unavailable',message:'do not persist this text'}},
      {status:429,headers:{'retry-after-ms':'45123','Retry-After':'75'}}) : null;
  expect(await run()).toBe('held');
  expect(waits).toEqual([45123]);
  expect(ctx.routine.used).toBe(100);
  expect(count('luna')).toBe(4);
  expect(new Set(calls.filter(c=>c.role==='luna').flatMap(c=>c.files)).size).toBe(34);
  expect(joined.size).toBe(3);
  const lane=ctx.j.get('1-0').luna;
  expect(lane.attempts[0]).toMatchObject({event:'HTTP_429',reason:'flex_unavailable'});
  expect(JSON.stringify(lane)).not.toContain('do not persist this text');
});

it('keeps a confirmed Flex refusal bounded by the existing grant and both caps',async()=>{
  const {ctx,run,count,joined}=await fixture({photos:10});
  const waits=routine(ctx);
  ctx.intercept=r=>r==='luna'&&count(r)===1 ?
    Response.json({error:{code:'flex_unavailable'}},{status:429}) : null;
  expect(await run()).toBeUndefined();
  expect(waits[0]).toBeGreaterThanOrEqual(30000);
  expect(waits[0]).toBeLessThanOrEqual(37500);
  expect([joined.size,count('luna'),count('meta'),ctx.routine.used]).toEqual([1,2,1,1]);
  expect(ctx.j.used.luna.requests).toBe(2);
});

it.each([['meta','flex_unavailable',{},'unknown_429'],['luna','flex_unavailable',{'x-should-retry':'false'},'retry_veto'],
  ['luna','credit_balance_exhausted',{},'billing'],['luna','unknown-secret',{},'unknown_429']])(
  'keeps %s %s %o closed without saving opaque provider fields',async(role,code,headers,reason)=>{
    const {ctx,run,count}=await fixture();
    const waits=routine(ctx);
    ctx.intercept=r=>r===role?Response.json({error:{code}},{status:429,headers}):null;
    expect(await run()).toBe('service');
    expect(count(role)).toBe(1);
    expect(ctx.routine.used).toBe(0);
    expect(waits).toEqual([]);
    const a=ctx.j.get('1-0')[role].attempts[0];
    expect(a.reason).toBe(reason);
    expect(JSON.stringify(a)).not.toContain('unknown-secret');
  });

it('resumes above the advance limit using paid peers first, then admits fresh pairs',async()=>{
  const {ctx,run,count,calls,joined}=await fixture({per:2,sharedWorkers:2,photos:80,budget:8});
  const {claim,dispatch}=await import('../src/pair/dispatch.js');
  const {buildGroup}=await import('../src/pair/plan.js');
  ctx.pauses={};
  for(const [i,g] of ctx.plan.groups.slice(0,6).entries()){
    expect(claim(ctx,'1-'+i,g)).toBe(true);
    const wires=await buildGroup(g,ctx.map,ctx.text);
    await dispatch(ctx,'1-'+i,'meta',wires.meta);
  }
  const already=calls.flatMap(c=>c.files);
  // Late intake already has its hashes. Use per-group preparation on resume.
  for(const g of ctx.plan.groups)g.late=true;
  ctx.perGroup=true;
  ctx.j=await Journal.open(ctx.plan.root,ctx.id);
  recover(ctx);
  let release;
  const gate = new Promise(resolve=>{release=resolve;});
  ctx.intercept=r=>r==='luna'?gate:null;
  const work=run();
  try {
    await vi.waitFor(()=>expect(count('luna')).toBeGreaterThan(0),{timeout:5000});
    expect(count('meta')).toBe(6);
    expect(ctx.j.get('1-6')).toBeUndefined();
  } finally {
    release();
    await work;
  }
  expect(joined.size).toBe(8);
  expect([count('luna'),count('meta')]).toEqual([8,8]);
  expect(calls.slice(6).filter(c=>c.role==='meta').flatMap(c=>c.files).some(f=>already.includes(f))).toBe(false);
});

it('leaves a hold on a final capacity rejection with no further work to probe',async()=>{
  const {ctx,run,count}=await fixture({photos:10});
  const waits=routine(ctx,100);
  ctx.routine.used=100;
  ctx.intercept=r=>r==='luna'?Response.json({error:{code:'flex_unavailable'}},{status:429}):null;
  expect(await run()).toBe('held');
  expect(waits).toEqual([]);
  expect(count('luna')).toBe(1);
});

it('starts a 2,000-slot run with one real request per reader and reports actual sends',async()=>{
  const {ctx,run,count,joined}=await fixture({sharedWorkers:2000,per:2000,photos:80,budget:8});
  recover(ctx);
  let release;
  const gate = new Promise(resolve=>{release=resolve;});
  ctx.intercept=()=>gate;
  const work=run();
  try {
    await vi.waitFor(()=>expect([count('luna'),count('meta')]).toEqual([1,1]),{timeout:3000,interval:10});
    await new Promise(resolve=>setTimeout(resolve,100));
    expect([count('luna'),count('meta')]).toEqual([1,1]);
    expect(ctx.j.get('schedule')).toMatchObject({sharedWorkers:2000,sending:{luna:1,meta:1}});
  } finally {
    release();
    await work;
  }
  expect(joined.size).toBe(8);
  expect(ctx.j.get('schedule')).toMatchObject({advanceLimit:2000,sending:{luna:0,meta:0}});
});

it('keeps a first 402 from fanning out across a 2,000-slot pool',async()=>{
  const {ctx,run,count}=await fixture({sharedWorkers:2000,per:2000,photos:80,budget:8});
  recover(ctx);
  ctx.intercept=async role=>{
    await new Promise(resolve=>setTimeout(resolve,50));
    if(role==='meta')return new Response('',{status:402});
  };
  expect(await run()).toBe('service');
  expect(count('meta')).toBe(1);
  expect(ctx.j.get('schedule').active).toEqual({luna:0,meta:0});
});

it.each(['luna','meta'])('lets %s finish the whole level without reserving the idle reader', async fast => {
  const {ctx, run, count, joined} = await fixture({ photos:74, budget:12 });
  ctx.independent = ctx.recoverService = true;
  const slow = fast === 'luna' ? 'meta' : 'luna';
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  ctx.intercept = role => role === slow ? wait : null;
  const work = run();
  try {
    await vi.waitFor(() => expect(count(fast)).toBe(8), { timeout:5000, interval:10 });
    expect(joined.size).toBe(0);
    expect(count(slow)).toBe(1);
    expect(ctx.j.used[slow].requests).toBe(2);
    const delayed = [...ctx.j.rows.values()].filter(x => x[slow]?.deferred);
    expect(delayed.length).toBe(7);
    for (const row of delayed)
      expect(row[slow]).toMatchObject({left:0,attempts:[],wire:{role:slow,requestHash:expect.any(String)}});
  } finally {
    release();
    await work;
  }
  expect(joined.size).toBe(8);
  expect(count(slow)).toBe(8);
  expect(ctx.j.get('schedule')).toMatchObject({independentReaders:true,advanceLimit:null,waiting:{luna:0,meta:0}});
});

it.each(['luna','meta'])('saves exact peer bytes and resumes only %s when its cap allows', async slow => {
  const {ctx,run,joined,count} = await fixture();
  ctx.independent = true;
  const fast = slow === 'luna' ? 'meta' : 'luna';
  const cap = ctx.plan.policy.caps[slow], original = cap.requests;
  cap.requests = 1;
  expect(await run()).toBe('budget');
  expect(ctx.j.used[slow]).toEqual({micros:0,requests:0});
  expect(count(fast)).toBe(4);
  expect(joined.size).toBe(0);
  const hashes = ctx.plan.groups.map((_,i) => ctx.j.get('1-'+i)[slow].wire.requestHash);
  cap.requests = original;
  expect(await run()).toBeUndefined();
  expect(joined.size).toBe(4);
  expect(count(fast)).toBe(4);
  expect(count(slow)).toBe(4);
  expect(ctx.plan.groups.map((_,i) => ctx.j.get('1-'+i)[slow].wire.requestHash)).toEqual(hashes);
});

it('finishes an old funded pair at the cap after switching to independent readers', async () => {
  const {ctx,run,count,joined} = await fixture({sharedWorkers:1});
  const stop = new AbortController();
  ctx.signal = stop.signal;
  ctx.intercept = () => { stop.abort(); };
  expect(await run()).toBe('paused');
  const before = ctx.j.used.meta.requests;
  expect(before).toBe(2);
  ctx.independent = true;
  ctx.plan.policy.caps.total.requests = before + ctx.j.used.luna.requests;
  ctx.signal = null;
  ctx.intercept = null;
  expect(await run()).toBe('budget');
  expect(count('luna')).toBe(1);
  expect(count('meta')).toBe(1);
  expect(joined.size).toBe(1);
});

it('refuses a changed deferred Luna input before a second provider can be charged', async () => {
  const {ctx,run,count} = await fixture({photos:10});
  ctx.independent = true;
  const cap = ctx.plan.policy.caps.luna, original = cap.requests;
  cap.requests = 1;
  expect(await run()).toBe('budget');
  const row = structuredClone(ctx.j.get('1-0'));
  row.luna.wire.requestHash = 'a'.repeat(64);
  ctx.j.set('1-0',row);
  cap.requests = original;
  await expect(run()).rejects.toThrow(/different retry bytes|deferred request/);
  expect(count('luna')).toBe(0);
  expect(count('meta')).toBe(1);
});

it('counts retries across both upgrades and rejects a reset or a changed predecessor', async () => {
  const {digest} = await import('../src/core/anthropic.js');
  const {bindRetries} = await import('../src/pair/routine.js');
  const j = new Map();
  j.rows = j;
  const base = {plan:'p',launch:'l',limit:1000};
  const overnight = {overnightRecovery:true,retryPolicy:{...base,limit:2000}};
  const boost = {...overnight,boostRecovery:true};
  const grant = {...boost,independentRecovery:true,predecessor:digest(boost),retryPolicy:{...base,limit:4000}};
  j.set('launch',{digest:'l'});
  j.set('retry-policy',base);
  j.set('overnight-upgrade',overnight);
  j.set('boost-upgrade',boost);
  j.set('independent-upgrade',grant);
  j.set('2-0',{luna:{routineFor:'original',attempts:[{hash:'original'}],left:1}});
  const ctx = {id:'p',j,plan:{policy:{caps:{total:{requests:140000}}}}};
  expect(bindRetries(ctx,4000)).toEqual({limit:4000,used:1});
  expect(()=>bindRetries(ctx,2000)).toThrow();
  j.set('boost-upgrade',{...boost,workers:99});
  expect(()=>bindRetries(ctx,4000)).toThrow();
});
