import { it, expect, vi } from 'vitest';
import { ALLOCATION_DEFAULTS } from '../src/core/pairAllocation.js';
import { runQueues } from '../src/pair/queues.js';

// Keep the real queue, render semaphore, lending and recovery ramp. Only
// synthetic, already-funded groups enter this test. No network or real photos.
vi.mock('../src/pair/plan.js', () => ({
  buildGroup: async () => ({ luna: {}, meta: {} }),
}));
vi.mock('../src/pair/dispatch.js', () => ({
  reconcile() {},
  targeted: () => false,
  dispatch: (ctx, key, r) => ctx.simulate(key, r),
}));

it('can fill all 2,000 transport slots on the lagging reader without replay or a 2,001st send', async () => {
  const size = 2150;
  const j = new Map();
  const groups = Array.from({length:size}, (_, i) => {
    j.set(i, {luna:{receipt:{}, attempts:[]}, meta:{left:1, attempts:[]}});
    return {};
  });
  let peak = 0, release;
  const gate = new Promise(resolve=>{release=resolve;});
  const seen = new Set();
  const ctx = {
    level:2, recoverService:true, hostPressure:()=>null, j,
    plan:{policy:{sharedWorkers:2000, workers:{luna:2000,meta:2000}, schedule:'auto',allocation:ALLOCATION_DEFAULTS}},
    lanes:{luna:{gate:{phase:'reader'},sending:0},meta:{sending:0}},
    async simulate(key, r) {
      if (r !== 'meta' || seen.has(key)) throw Error('Duplicate work');
      seen.add(key);
      const lane = ctx.lanes.meta;
      peak = Math.max(peak, ++lane.sending);
      ctx.onSending(r);
      if (seen.size > 100) await gate;
      j.get(key).meta.receipt = {};
      ctx.onVerified(r, lane.sending--);
    },
  };
  const run = runQueues(ctx, groups, {keyFor:(_,i)=>i,join:(_,i)=>!!j.get(i).meta.receipt});
  try {
    await vi.waitFor(()=>expect(peak).toBe(2000), {timeout:5000});
    expect(seen.size).toBe(2100);
  } finally {
    release();
    await run;
  }
  expect(peak).toBe(2000);
  expect(seen.size).toBe(size);
  expect(j.get('schedule')).toMatchObject({sending:{luna:0,meta:0},backlog:{luna:0,meta:0}});
});
