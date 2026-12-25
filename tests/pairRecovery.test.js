import { it, expect } from 'vitest';
import { rebuildSettledPeers } from '../src/core/pairLegacy.js';
import { digest } from '../src/core/anthropic.js';
import { readTerms } from '../src/core/pairPolicy.js';

function sample() {
  const queue = [
    ['a', 'b'],
    ['c', 'd'],
    ['u', 'v'],
  ];
  const rows = [
    { names: ['e', 'f'], legacy: 'replace', reason: 'COVERED_ORIGINAL' },
    { names: ['w'], legacy: 'reuse', proof: { valid: true } },
    { names: ['u', 'v'], legacy: 'fresh' },
  ];
  const successors = [
    ['b', 'c'],
    ['d', 'a'],
    ['e', 'h'],
    ['i', 'j'],
  ];
  return { queue, rows, successors, maxOverlapPhotos: 1 };
}
it('rebuilds entire original queue groups, charges one owner and keeps unmatched peers in saved order', () => {
  const plan = sample();
  const { rows, overlapPhotos } = rebuildSettledPeers(plan);
  expect(overlapPhotos).toBe(1);
  expect(rows.map((r) => r.names)).toEqual([
    ['e', 'f'],
    ['w'],
    ['u', 'v'],
    ['a', 'b'],
    ['c', 'd'],
    ['h'],
    ['i', 'j'],
  ]);
  expect(
    rows
      .filter((r) => r.legacy === 'replace')
      .flatMap((r) => r.names)
      .sort()
  ).toEqual('abcdefhij'.split(''));
  expect(rows.filter((r) => r.proof)).toEqual([plan.rows[1]]);
});
it('refuses unknown or over-limit conflicts, split coverage and duplicate successors', () => {
  for (const change of [
    (x) => (x.maxOverlapPhotos = 0),
    (x) => (x.rows[0].legacy = 'reuse'),
    (x) => x.successors.push(['e']),
    (x) => x.successors[0].pop(),
    (x) => x.rows.push(x.rows[0]),
    (x) => x.rows.push({ names: ['a', 'b'], legacy: 'hold' }),
  ]) {
    const x = sample();
    change(x);
    expect(() => rebuildSettledPeers(x)).toThrow();
  }
});
it('requires exact settlement hashes and finite exception limits in an opt-in policy', () => {
  const policy = {
    version: 2,
    accounts: { luna: 'a', meta: 'b' },
    priorAccount: 'a',
    budgetUsd: 10,
    requestLimit: 10,
    workers: { luna: 1, meta: 1, shared: 2 },
    pilot: { groups: 1, budgetUsd: 1, requestLimit: 2 },
    rounds: 1,
    editorial: { minGain: 1, maxExtraUsd: 1, maxReviews: 1 },
  };
  const recovery = {
    directory: '/private/test',
    settlements: [digest('a')],
    maxOverlapPhotos: 1,
    maxUncertainRequests: 2,
  };
  expect(readTerms({ ...policy, recovery }, 'auto').recovery).toEqual(recovery);
  for (const bad of [
    { settlements: [] },
    { settlements: ['x'] },
    { directory: 'relative' },
    { maxUncertainRequests: -1 },
    { allowAll: true },
  ])
    expect(() => readTerms({ ...policy, recovery: { ...recovery, ...bad } }, 'auto')).toThrow();
});
