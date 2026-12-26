import { it, expect } from 'vitest';
import { makeGroups, joinVotes, nextLevel, reserve, CacheWindow } from '../src/core/pairedPlan.js';

const items = Array.from({ length: 21 }, (_, i) => ({
  id: String(i),
  filename: i + '.jpg',
  people: ['Guest'],
}));
const base = { curators: ['A'], seed: '1', recurse: true, rounds: 2 };
it('freezes one order, preserves a singleton, and isolates curator additions', () => {
  const groups = makeGroups(items, base, 1);
  expect(groups.map((g) => g.ids.length)).toEqual([10, 10, 1]);
  expect(groups[0].roster).toEqual(['A', 'Guest']);
  expect(groups[2].roster).toEqual(['A']);
  expect(groups).toEqual(makeGroups([...items].reverse(), base, 1));
  expect(groups).not.toEqual(makeGroups(items, base, 2));
  expect(() => makeGroups(items, base, 1, [{ ids: ['0', '1'] }])).toThrow();
});
it('joins by ID exactly once even when decisions arrive in reverse order', () => {
  const group = { items: items.slice(0, 4) };
  const vote = (keeps) =>
    group.items.map(({ filename }, i) => ({
      filename,
      decision: keeps.includes(i) ? 'keep' : 'aside',
      reason: 'test',
    }));
  const b = vote([0, 2]).reverse();
  expect(joinVotes(group, vote([0, 1]), b)).toEqual({ both: ['0'], luna: ['1'], meta: ['2'], neither: ['3'] });
  for (const bad of [[], [...b, b[0]], [b[0], ...b.slice(0, 3)], null])
    expect(() => joinVotes(group, bad, b)).toThrow();
});
it('uses incoming counts, bounds repeated unanimous levels and never descends from zero', () => {
  expect(nextLevel(base, 1, 0, 0)).toBe('complete');
  expect(nextLevel(base, 1, 9, 9)).toBe('complete');
  expect(nextLevel({ ...base, target: 5 }, 1, 9, 9)).toBe('next');
  expect(nextLevel({ ...base, target: 5 }, 1, 5, 3)).toBe('complete');
  expect(nextLevel(base, 1, 8, 0)).toBe('complete');
  expect(nextLevel(base, 2, 8, 3)).toBe('round-limit');
  expect(nextLevel({ ...base, recurse: false }, 1, 8, 3)).toBe('complete');
});
it('charges outstanding unknowns and both parse repairs before either role starts', () => {
  const cap = {
    luna: { micros: 25, requests: 4 },
    meta: { micros: 15, requests: 4 },
    total: { micros: 41, requests: 4 },
  };
  const used = { luna: { micros: 0, requests: 0 }, meta: { micros: 0, requests: 0 } };
  const prices = { luna: 10, meta: 7 };
  expect(reserve(used, cap, prices, true)).toEqual({
    luna: { micros: 20, requests: 2 },
    meta: { micros: 14, requests: 2 },
  });
  used.luna.micros = 8;
  expect(reserve(used, cap, prices, true)).toBeNull();
  used.luna.micros = 0;
  used.meta.requests = 1;
  expect(reserve(used, cap, prices, true)).toBeNull();
  expect(reserve(used, cap, { meta: 7 }, false)).toEqual({ meta: { micros: 7, requests: 1 } });
});
it('serializes a seed and probe then admits readers and stops on a cold hit', () => {
  const gate = new CacheWindow('luna', false, 4);
  const wire = { cacheKey: 'A' };
  expect(gate.enter(wire, 0)).toBe('seed');
  expect(gate.enter(wire, 1)).toBeNull();
  expect(gate.leave('seed', { seedRatio: 1, cacheRatio: 0 })).toBe(true);
  expect(gate.enter(wire, 2)).toBe('probe');
  expect(gate.leave('probe', { cacheRatio: 0.95 })).toBe(true);
  expect(gate.enter(wire, 3)).toBe('reader');
  expect(gate.enter(wire, 4)).toBe('reader');
  expect(gate.enter({ cacheKey: 'B' }, 5)).toBeNull();
  expect(gate.leave('reader', { cacheRatio: 0.7 })).toBe(false);
  expect(gate.enter(wire, 6)).toBeNull();
});
