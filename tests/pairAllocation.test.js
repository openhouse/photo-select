import { it, expect } from 'vitest';
import { allocation, candidate, adapt, ALLOCATION_DEFAULTS } from '../src/core/pairAllocation.js';

const counts = (luna, meta) => ({ luna, meta });
const policy = {
  sharedWorkers: 64,
  workers: counts(64, 64),
  schedule: 'auto',
  allocation: ALLOCATION_DEFAULTS,
};
const availability = counts(99, 99);
it('lends idle capacity and respects shared, provider and host limits', () => {
  expect(allocation(policy, availability)).toEqual(counts(32, 32));
  expect(allocation(policy, counts(0, 84))).toEqual(counts(0, 64));
  expect(allocation({ ...policy, schedule: 'fixed' }, counts(0, 84))).toEqual(counts(0, 32));
  expect(allocation({ ...policy, workers: counts(10, 60) }, availability)).toEqual(counts(10, 54));
  expect(allocation(policy, availability, 'luna', true)).toEqual(counts(16, 16));
  expect(allocation({ ...policy, sharedWorkers: 1 }, availability, 'meta')).toEqual(counts(0, 1));
  expect(allocation({ ...policy, sharedWorkers: 1 }, availability, 'luna')).toEqual(counts(1, 0));
});
it('compares only measured rates and respects saturation', () => {
  const rates = counts({ 1: 0.25, 2: 0.5, 3: 0.75, 4: 1 }, { 1: 1, 2: 2, 3: 3, 4: 4 });
  const config = { ...policy, sharedWorkers: 5 };
  expect(candidate(config, rates, counts(12, 12))).toEqual({ limits: counts(4, 1), etaSeconds: 12 });
  expect(candidate(config, counts({ ...rates.luna, 4: 0.25 }, rates.meta), counts(12, 12)).limits.luna).toBe(3);
  expect(candidate(config, counts({}, rates.meta), counts(12, 12))).toBeNull();
});
it('uses two measured windows, one real-work probe and the actual candidate rate before keeping an improvement', () => {
  const config = { ...policy, sharedWorkers: 4, adaptiveApproved: true };
  const baseline = counts(2, 2),
    backlog = counts(400, 400);
  const sample = (state, time, completed, limits = baseline, cfg = config) =>
    adapt(cfg, state, { time, completed, limits, backlog, baseline });
  const start = sample(null, 0, counts(0, 0));
  const w1 = sample(start, 60000, counts(12, 36));
  expect(w1.limits).toEqual(baseline);
  const probe = sample(w1, 120000, counts(12, 36));
  expect(probe.limits).toEqual(counts(3, 1));
  const w3 = sample(probe, 180007, counts(20, 20), probe.limits);
  const improved = sample(w3, 240024, counts(20, 20), probe.limits);
  expect(improved.limits).toEqual(probe.limits);
  expect(improved.reason).toBe('measured-gain');
  expect(sample(improved, 300024, counts(0, 1), probe.limits).limits).toEqual(baseline);
  expect(sample(w1, 120000, counts(12, 36), baseline, policy).limits).toEqual(baseline);
  const flat = sample(probe, 180000, counts(12, 20), probe.limits);
  expect(sample(flat, 240000, counts(12, 20), probe.limits).limits).toEqual(baseline);
  expect(sample(probe, 940000, counts(20, 20), probe.limits).limits).toEqual(baseline);
});
it('falls back to lending on contradictory windows and expires old baseline comparisons', () => {
  const config = { ...policy, sharedWorkers: 4, adaptiveApproved: true };
  const baseline = counts(2, 2),
    backlog = counts(400, 400);
  const sample = (state, time, completed, limits = baseline) =>
    adapt(config, state, { time, completed, limits, backlog, baseline });
  const start = sample(null, 0, counts(0, 0));
  const w1 = sample(start, 60000, counts(12, 36));
  expect(sample(w1, 120000, counts(36, 12)).reason).toBe('contradictory');
  const probe = sample(w1, 120000, counts(12, 36));
  const w3 = sample(probe, 180000, counts(20, 20), probe.limits);
  const better = sample(w3, 240000, counts(20, 20), probe.limits);
  expect(sample(better, 300000, counts(20, 20), better.limits).limits).toEqual(baseline);
});
