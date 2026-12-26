import { it, expect } from 'vitest';
import { ReaderHealth, classify429, cooldown } from '../src/core/pairRecovery.js';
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

it('accepts only an explicit Flex capacity code on the Flex route', () => {
  const e = { error: { code: 'flex_unavailable' } };
  expect(classify429(e, true)).toBe('flex_unavailable');
  expect(classify429(e, false)).toBe('unknown_429');
  expect(classify429({error:{type:'flex_unavailable'}}, true)).toBe('unknown_429');
  expect(classify429({error:{code:'private text'}}, true)).toBe('unknown_429');
  expect(classify429(null, true)).toBe('unknown_429');
  expect(classify429({code:'flex_unavailable'}, true)).toBe('unknown_429');
  expect(classify429({error:{code:'flex_unavailable',type:42}}, true)).toBe('unknown_429');
  expect(classify429({error:{type:'rate_limit_error'}}, false)).toBe('rate_limit');
});

it('honors veto and billing signals before permitting a cooldown', () => {
  const code = 'flex_unavailable';
  expect(classify429({error:{code}}, true, 'FALSE')).toBe('retry_veto');
  expect(classify429({error:{code}}, true, 'true, false')).toBe('retry_veto');
  expect(classify429({error:{code:'rate_limited'}}, false, 'false')).toBe('retry_veto');
  expect(classify429({error:{code,type:'insufficient_quota'}}, true)).toBe('billing');
  expect(classify429({error:{code,type:'credit_balance_exhausted'}}, true)).toBe('billing');
  expect(classify429({error:{code,message:'Billing hard limit reached'}}, true)).toBe('billing');
});

it('prefers valid millisecond delays, falling back to seconds or an HTTP date', () => {
  const now = Date.UTC(2026, 0, 1);
  expect(cooldown(null, now, '75', '45123').until).toBe(now + 45123);
  expect(cooldown(null, now, '75', '30123.5').until).toBe(now + 30124);
  expect(cooldown(null, now, '75', '-10').until).toBe(now + 75000);
  expect(cooldown(null, now, 'Thu, 01 Jan 2026 00:01:00 GMT', 'bad').until).toBe(now + 60000);
  expect(cooldown(null, now, '75', '0').until).toBe(now + 30000);
  expect(cooldown(null, now, '75', '3600001')).toEqual({
    phase:'stopped', count:1, until:null, blockedUntil:now + 3600001,
  });
});

it('adds bounded jitter only when a Flex delay is absent or malformed', () => {
  expect(cooldown(null, 1000, null, null, 0.5).until).toBe(34750);
  expect(cooldown({phase:'probe',count:1}, 1000, 'bad', 'bad', 1).until).toBe(76000);
  expect(cooldown(null, 1000, '30', null, 1).until).toBe(31000);
  expect(cooldown(null, 1000).until).toBe(31000);
  expect(cooldown({phase:'cooldown',count:1,until:90000}, 1000, '12', '45000', 0).until).toBe(90000);
});
