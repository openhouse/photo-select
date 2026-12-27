import { it, expect } from 'vitest';
import { readTerms } from '../src/core/pairPolicy.js';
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
it('shares up to 2,000 slots across both readers without lifting individual caps', () => {
  const terms = (luna, meta, shared) =>
    readTerms(
      {
        version: 2,
        accounts: counts('l', 'm'),
        budgetUsd: 10,
        requestLimit: 1000,
        workers: { luna, meta, shared },
        rounds: 1,
        pilot: { groups: 1, budgetUsd: 1, requestLimit: 4 },
        editorial: { minGain: 1, maxExtraUsd: 1, maxReviews: 5 },
      },
      'auto'
    );
  const large = terms(2000, 2000, 2000);
  expect(allocation(large, counts(5000, 5000))).toEqual(counts(1000, 1000));
  expect(allocation(large, counts(0, 5000))).toEqual(counts(0, 2000));
  expect(allocation(large, counts(5000, 0))).toEqual(counts(2000, 0));
  expect(allocation(large, counts(5000, 5000), 'luna', true)).toEqual(counts(500, 500));
  const pool = terms(256, 256, 256);
  expect(allocation(pool, counts(500, 500))).toEqual(counts(128, 128));
  expect(allocation(pool, counts(0, 500))).toEqual(counts(0, 256));
  expect(allocation(terms(192, 64, 192), counts(500, 500))).toEqual(counts(128, 64));
  for (const field of ['luna', 'meta', 'shared']) {
    const w = { luna: 2000, meta: 2000, shared: 2000, [field]: 2001 };
    expect(() => terms(w.luna, w.meta, w.shared)).toThrow();
  }
  expect(() => terms(64, 64, 129)).toThrow();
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
