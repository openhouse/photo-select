import { digest, check } from './anthropic.js';
import { finalizeCurators } from './finalizeCurators.js';
import { evaluateLevelOutcome } from './evaluateLevelOutcome.js';

export const roles = ['luna', 'meta'];

export function makeGroups(items, policy, level, adopted) {
  const byId = new Map(items.map((item) => [item.id, item]));
  check(byId.size === items.length, 'Repeated source ID.');
  const groups = [];
  if (adopted) {
    for (const row of adopted) groups.push(row.ids);
  } else {
    const order = items.map(({ id }) => [digest([policy.seed, level, id]), id]);
    order.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    for (let i = 0; i < order.length; i += 10) groups.push(order.slice(i, i + 10).map((r) => r[1]));
  }
  const seen = new Set();
  const result = groups.map((ids, i) => {
    check(ids.length === Math.min(10, items.length - i * 10) && ids.length > 0, 'Invalid group size.');
    const photos = ids.map((id) => {
      check(byId.has(id) && !seen.has(id), 'Missing or repeated photograph.');
      seen.add(id);
      return byId.get(id);
    });
    const { finalCurators: roster } = finalizeCurators(policy.curators, photos);
    return { ids, roster };
  });
  check(seen.size === items.length, 'Incomplete level coverage.');
  return result;
}

export function joinVotes({ items }, luna, meta) {
  const indexes = [luna, meta].map((rows) => {
    check(Array.isArray(rows) && rows.length === items.length, 'Incomplete reader.');
    const votes = new Map(rows.map((r) => [r.filename, r.decision]));
    check(
      votes.size === items.length && items.every((x) => ['keep', 'aside'].includes(votes.get(x.filename))),
      'Invalid decision coverage.'
    );
    return votes;
  });
  const bins = { both: [], luna: [], meta: [], neither: [] };
  for (const { filename, id } of items) {
    const [a, b] = indexes.map((v) => v.get(filename) === 'keep');
    bins[a ? (b ? 'both' : 'luna') : b ? 'meta' : 'neither'].push(id);
  }
  return bins;
}

export function nextLevel(policy, round, size, kept) {
  if (
    !size ||
    !policy.recurse ||
    evaluateLevelOutcome({
      complete: true,
      hasKeep: kept > 0,
      hasAside: kept < size,
      levelSize: size,
      targetLevelSize: policy.target,
    }).shouldStop
  )
    return 'complete';
  return round >= policy.rounds ? 'round-limit' : 'next';
}

export function reserve(used, caps, prices, repair) {
  const amount = {},
    requests = repair ? 2 : 1;
  let total = 0,
    count = 0;
  for (const r of roles) {
    const cost = r in prices ? prices[r] * requests : 0;
    check(Number.isSafeInteger(cost) && (!(r in prices) || cost > 0), 'Unknown price.');
    if (cost) amount[r] = { micros: cost, requests };
    const debt = used[r].micros + cost,
      n = used[r].requests + (cost ? requests : 0);
    if (debt > caps[r].micros || n > caps[r].requests) return null;
    total += debt;
    count += n;
  }
  return total <= caps.total.micros && count <= caps.total.requests ? amount : null;
}

// One queue per destination. A closed window is never reopened mid-run.
export class CacheWindow {
  active = 0;
  closed = false;
  constructor(role, allowCold, limit) {
    this.role = role;
    this.cold = allowCold;
    this.limit = limit;
  }
  enter({ cacheKey }, now) {
    if (this.closed || this.active >= this.limit) return null;
    if (!cacheKey || (this.role === 'meta' && this.cold)) {
      check(this.cold, 'Cold pricing needs approval.');
      this.active++;
      return 'cold';
    }
    if (this.key !== cacheKey || now - this.last >= 1800000 || now < this.last) {
      if (this.active) return null;
      this.key = cacheKey;
      this.phase = 'seed';
    }
    if (this.phase !== 'reader' && this.active) return null;
    this.active++;
    this.last = now;
    return this.phase;
  }
  leave(phase, result) {
    this.active--;
    if (phase === 'cold') return true;
    const ok =
      phase === 'seed' ? this.role === 'meta' || result?.seedRatio >= 0.95 : result?.cacheRatio >= 0.95;
    if (!ok) this.closed = true;
    else this.phase = phase === 'seed' ? 'probe' : 'reader';
    return ok;
  }
}
