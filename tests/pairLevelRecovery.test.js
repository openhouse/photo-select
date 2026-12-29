// RFC 0029 design examples only. Simulate the policy after envelope checks.
// Deliberately no disk, network, runner imports or production repair path.
import { describe, expect, it } from 'vitest';
import { joinVotes, nextLevel, reserve } from '../src/core/pairedPlan.js';
import { Journal } from '../src/pair/journal.js';
import { unresolvedAttempts } from '../src/pair/ownership.js';

const group = { items: Array.from({ length: 10 }, (_, id) => ({ id, filename: 'shot-' + id + '.jpg' })) };
const rows = group.items.map(({ filename }) => ({ filename, decision: 'aside' }));
const mapped = { items: group.items.map(({ id }) => ({ id, filename: 'P' + String(id + 1).padStart(2, '0') + '.jpg' })) };
const aliases = rows.map((v, i) => ({ ...v, filename: mapped.items[i].filename }));

// Compare synthetic legacy candidates with a verified inventory snapshot.
function candidate(name, bad) {
  if (name.replace(/_[0-9]{11}_o(?=[._-])/, '') === bad && name !== bad) return true;
  const parts = (s) => /^(\d{8}T\d{6})(\d{6})(Z-.+)$/.exec(s);
  const a = parts(name), b = parts(bad);
  if (!a || !b || a[1] !== b[1] || a[3] !== b[3]) return false;
  const delta = [...a[2]].filter((d, i) => d !== b[2][i]).length;
  return delta > 0 && delta <= 3;
}

function recover(items, inventory, original, replacement) {
  const missing = (ballot) => items.filter(x => !ballot.some(v => v.filename === x.filename));
  const unexpected = (ballot) => ballot.filter(v => !items.some(x => x.filename === v.filename));
  const [target] = missing(original), [bad] = unexpected(original);
  if (!bad || !target || inventory.some(x => x.filename === bad.filename)) return null;
  const candidates = inventory.filter(x => candidate(x.filename, bad.filename));
  if (!candidates.some(x => x.id === target.id) || candidates.some(x => !x.hash || x.hash !== target.hash)
      || items.filter(x => candidate(x.filename, bad.filename)).length !== 1) return null;
  for (const ballot of [original, replacement]) {
    const [v] = unexpected(ballot);
    if (missing(ballot).length !== 1 || missing(ballot)[0] !== target || unexpected(ballot).length !== 1 ||
        v.filename !== bad.filename || v.decision !== bad.decision || ballot.indexOf(v) !== original.indexOf(bad)) return null;
    const fixed = ballot.map(row => row === v ? { ...row, filename: target.filename } : row);
    try { joinVotes({ items }, fixed, fixed); } catch { return null; }
    if (ballot === replacement) return fixed;
  }
}

describe('RFC 0029 synthetic contract', () => {
  it('wakes the last eligible reader after restart and rechecks saved evidence before sending', () => {
    const queued = { role: 'meta', due: 50, remaining: 1, allowed: true };
    function tick(state, now) {
      if (state.valid) return 'file';
      if (!state.allowed || state.remaining <= 0 || state.accountPaused) return 'hold';
      if (state.due > now) return ['wake', state.due];
      return ['reserve', state.role];
    }
    const restart = JSON.parse(JSON.stringify(queued));
    expect(tick(restart, 49)).toEqual(['wake', 50]);
    expect(tick(restart, 50)).toEqual(['reserve', 'meta']);
    expect(tick({ ...restart, valid: true, remaining: 0 }, 50)).toBe('file');
    for (const change of [{ accountPaused: true }, { allowed: false }, { remaining: 0 }])
      expect(tick({ ...restart, ...change }, 50)).toBe('hold');
  });

  it('keeps identity through reordering and rejects a missing, repeated or foreign alias', () => {
    const picked = aliases.map((v, i) => i === 2 ? { ...v, decision: 'keep' } : v).reverse();
    expect(joinVotes(mapped, picked, aliases).luna).toEqual([2]);
    for (const bad of [aliases.slice(1), [aliases[1], ...aliases.slice(1)], [rows[0], ...aliases.slice(1)]])
      expect(() => joinVotes(mapped, bad, aliases)).toThrow();
  });

  it.each([
    ['view_12345678901_o-2.jpg', 'view-2.jpg'],
    ['20250101T133000123456Z-X.jpg', '20250101T133000123000Z-X.jpg'],
  ])('requires corroboration and uses the whole designated ballot for %s', (filename, bad) => {
    const target = { id: 0, filename, hash: 'digest-a' };
    const items = [target, ...group.items.slice(1)];
    const original = [{ filename: bad, decision: 'keep' }, ...rows.slice(1)];
    const replacement = original.map(v => ({ ...v, decision: 'keep' }));
    const copy = { ...target, id: 90, filename: filename.replace('123', '987') };
    const fixed = recover(items, items, original, replacement);
    const other = [{ ...rows[0], filename }, ...rows.slice(1)];
    expect(joinVotes({ items }, fixed, other).luna).toHaveLength(10);
    expect(replacement[0].filename).toBe(bad);
    expect(recover(items, items, original, [{ ...original[0], decision: 'aside' }, ...rows.slice(1)])).toBeNull();
    expect(recover(items, items, original, replacement.slice(0, 9))).toBeNull();
    expect(recover(items, [...items, { id: 91, filename: bad }], original, replacement)).toBeNull();
    if (bad === 'view-2.jpg') {
      expect(recover(items, [...items, copy], original, replacement)).toEqual(fixed);
      expect(recover(items, [...items, { ...copy, hash: 'digest-b' }], original, replacement)).toBeNull();
    }
  });

  it('refuses nearby shots and arbitrary fuzzy matches', () => {
    for (const wrong of ['133001123456Z-X', '133000000000Z-X', '133000123456Z-Y'])
      expect(candidate('20250101T133000123456Z-X.jpg', '20250101T' + wrong + '.jpg')).toBe(false);
    expect(candidate('view_123_o.jpg', 'view.jpg')).toBe(false);
  });

  it('retains the unknown predecessor in the installed journal after a successful replacement', () => {
    const journal = new Journal();
    const first = { event: 'uncertain', hash: 'first' };
    const verified = { event: 'verified', hash: 'next', micros: 4 };
    const row = { luna: { reserve: 10, left: 0, attempts: [first, verified] } };
    journal.apply('1-1', row, 'tip');
    journal.apply('1-1', row, 'tip');
    expect(journal.used.luna).toEqual({ micros: 14, requests: 2 });
    expect(unresolvedAttempts(journal)).toMatchObject([{ attempt: 'first', role: 'luna' }]);
  });

  it('carries each outstanding bound once and checks both request and price limits', () => {
    const pending = Array.from({ length: 1199 }, (_, id) => ({ id, bound: 10, successor: true, active: false }));
    function admission(receipts, cap, calls, lane = cap) {
      const unique = new Map();
      for (const entry of receipts) {
        const prior = unique.get(entry.id);
        if (prior && (prior.bound !== entry.bound || prior.active !== entry.active ||
            prior.successor !== entry.successor || (prior.settled != null && entry.settled != null &&
              prior.settled !== entry.settled))) return null;
        if (!prior || entry.settled != null) unique.set(entry.id, entry);
      }
      const ledger = [...unique.values()];
      if (ledger.some(x => x.active || !x.successor || !(x.bound > 0) || x.settled > x.bound)) return null;
      const luna = { micros: ledger.reduce((n, x) => n + x.bound, 0), requests: ledger.length };
      const total = { micros: cap, requests: calls };
      return reserve({ luna, meta: { micros: 20, requests: 1 } },
        { luna: { ...total, micros: lane }, meta: total, total }, { luna: 5 }, true);
    }
    expect(admission([...pending, ...pending], 12020, 1202)).toEqual({ luna: { micros: 10, requests: 2 } });
    expect(admission(pending, 12019, 1202)).toBeNull();
    expect(admission(pending, 12020, 1201)).toBeNull();
    expect(admission(pending, 12020, 1202, 11999)).toBeNull();
    for (const change of [{ active: true }, { successor: false }, { bound: null }])
      expect(admission([{ ...pending[0], ...change }], 12020, 1202)).toBeNull();
    const priced = { ...pending[0], settled: 9 };
    expect(admission([priced, ...pending, priced], 12019, 1202)).toBeNull();
    expect(admission([priced, ...pending, priced], 12020, 1202)).toBeTruthy();
    expect(admission([priced, ...pending, { ...priced, settled: 8 }], 12020, 1202)).toBeNull();
  });

  it('permits a mixed cut after both ballots and file checks clear, even with open billing', () => {
    const policy = { recurse: true, rounds: 5 };
    const step = (kept, holds = 0, loose = 0) => holds || loose ? 'wait' : nextLevel(policy, 1, 10, kept);
    expect([step(4, 1), step(4, 0, 1), step(4), step(10), step(0)])
      .toEqual(['wait', 'wait', 'next', 'complete', 'complete']);
  });
});
