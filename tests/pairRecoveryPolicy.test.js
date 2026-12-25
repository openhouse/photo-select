import { it, expect } from 'vitest';
import { ReaderHealth } from '../src/core/pairRecovery.js';
import { Lane } from '../src/pair/dispatch.js';

function healthy(inflight = 48) {
  const h = new ReaderHealth();
  h.verified(1000, inflight);
  h.verified(2000, inflight);
  return h;
}

it('isolates only a sparse failure with fresh proof and resets the success count', () => {
  const h = healthy();
  expect(h.isolate(3000, 'reader', {})).toBe(true);
  h.verified(4000, 12);
  h.verified(5000, 12);
  expect(h.isolate(6000, 'cold', {status:504})).toBe(false);
  expect(healthy().isolate(303000, 'reader', {})).toBe(false);
  expect(healthy().isolate(900, 'reader', {})).toBe(false);
  expect(new ReaderHealth().isolate(1000, 'reader', {})).toBe(false);
  const sparse = healthy();
  expect(sparse.isolate(3000,'cold',{})).toBe(true);
  expect(sparse.isolate(70000,'cold',{})).toBe(false);
});
it.each([['probe',{}], ['seed',{}], ['reader',{status:429}], ['cold',{throttle:true}],
  ['reader',{retryAfter:'60'}],['cold',{retryAfter:'0'}]])('never isolates %s with %j', (phase, error) => {
  expect(healthy().isolate(3000,phase,error)).toBe(false);
});
it('keeps a proven reader warm without manufacturing a cache measurement', async () => {
  const lane = new Lane('luna', 4), ctx = {}, wire = {cacheKey:'a'};
  lane.finish(ctx, await lane.enter(wire,ctx), {seedRatio:1});
  lane.finish(ctx, await lane.enter(wire,ctx), {cacheRatio:1});
  lane.finish(ctx, await lane.enter(wire,ctx), undefined, true, true);
  expect(lane.gate.active).toBe(0);
  expect(lane.gate.closed).toBe(false);
  expect(await lane.enter(wire,ctx)).toBe('reader');
  lane.finish(ctx,'reader',{cacheRatio:0.94});
  expect(lane.gate.closed).toBe(true);
  expect(ctx.stop).toBe('cache');
});
it('probes once after a pause, then climbs in bounded waves using recent real concurrency', () => {
  const h=healthy(200);
  h.probe();
  expect(h.limit).toBe(1);
  h.verified(60000,1);
  expect(h.limit).toBe(16);
  for(let i=0;i<7;i++) h.verified(70000+i,16);
  expect(h.limit).toBe(16);
  h.verified(80000,16);
  expect(h.limit).toBe(32);
  h.probe();
  h.verified(2000000,1);
  expect(h.limit).toBe(2);
  h.verified(2000001,1);
  h.verified(2000002,2);
  expect(h.limit).toBe(4);
});
it('halves recent concurrency after a pause and releases at the configured ceiling', () => {
  const h=healthy(12);
  h.probe();
  h.verified(5000,1,9);
  expect(h.limit).toBe(6);
  for(let i=0;i<6;i++)h.verified(6000+i,5,9);
  expect(h.limit).toBeUndefined();
});

it('keeps isolated retries separate from a later provider deadline even on replay', async () => {
  const { retryWindow } = await import('../src/core/pairRecovery.js');
  const failed = { event:'HTTP_504', isolated:true, retryAt:31000 };
  const lane = { routineFor:'a', attempts:[failed], left:1 };
  expect(retryWindow(lane, 2000)).toEqual({defer:31000});
  expect(retryWindow(lane, 31000)).toEqual({});
  expect(retryWindow({...lane,left:0}, 2000)).toEqual({});
  expect(retryWindow({attempts:[{event:'HTTP_429',retryAt:65000}]}, 2000)).toEqual({pause:65000});
  expect(retryWindow({attempts:[{event:'verified'}]},2000)).toEqual({});
});
