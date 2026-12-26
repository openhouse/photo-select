import { roles } from './pairedPlan.js';

export const ALLOCATION_DEFAULTS = Object.freeze({ windowMs: 60000, minCompletions: 5, gain: 0.05, step: 1 });

const pair = (luna, meta) => ({ luna, meta });
const other = (r) => (r === 'luna' ? 'meta' : 'luna');
const same = (a, b) => roles.every((r) => a[r] === b[r]);

// Demand includes in-flight work. The caller never revokes an active slot.
export function allocation(policy, demand, turn = 'luna', pressure = false) {
  const { workers, sharedWorkers: slots, schedule } = policy;
  const limit = pressure ? Math.max(1, Math.floor(slots / 2)) : slots;
  const otherRole = other(turn);
  if (limit === 1) {
    const result = pair(0, 0);
    const r = demand[turn] ? turn : otherRole;
    if (demand[r]) result[r] = 1;
    return result;
  }
  const limits = pair(
    Math.min(Math.ceil(limit / 2), workers.luna),
    Math.min(Math.floor(limit / 2), workers.meta)
  );
  function fill() {
    for (const r of roles) {
      const room = limit - limits.luna - limits.meta;
      limits[r] += Math.min(room, workers[r] - limits[r], demand[r] - limits[r]);
    }
  }
  // Balance at the declared maxima before clipping for queue length.
  limits.luna += Math.min(workers.luna - limits.luna, limit - limits.luna - limits.meta);
  limits.meta += Math.min(workers.meta - limits.meta, limit - limits.luna - limits.meta);
  for (const r of roles) limits[r] = Math.min(demand[r], limits[r]);
  if (schedule !== 'fixed') fill();
  return limits;
}

const estimate = (counts, rates, limits) => Math.max(...roles.map((r) => counts[r] / rates[r][limits[r]]));
export function candidate(policy, rates, remaining) {
  let best = null;
  for (const [l, a] of Object.entries(rates.luna)) {
    for (const [m, b] of Object.entries(rates.meta)) {
      const luna = Number(l),
        meta = Number(m);
      if (
        ![luna, meta].every((n) => Number.isSafeInteger(n) && n > 0) ||
        ![a, b].every((n) => Number.isFinite(n) && n > 0) ||
        luna > policy.workers.luna ||
        meta > policy.workers.meta ||
        luna + meta > policy.sharedWorkers
      )
        continue;
      const limits = pair(luna, meta),
        etaSeconds = estimate(remaining, rates, limits);
      if (!best || etaSeconds < best.etaSeconds) best = { limits, etaSeconds };
    }
  }
  return best;
}

// Measurements are actual validated groups per wall second in a continuously
// saturated window. A trial changes a single permit on already paid-for work.
// Changing demand, a long stall, a missed window or sparse data resets to lending.
export function adapt(policy, state, { time, completed, limits, backlog, baseline }) {
  const { windowMs, minCompletions, gain, step } = policy.allocation;
  const reset = (reason) => ({ time, limits: baseline, baseline, rates: pair({}, {}), reason });
  if (policy.schedule !== 'auto' || !policy.adaptiveApproved) return reset('baseline');
  if (
    !state ||
    !same(state.limits, limits) ||
    !same(state.baseline, baseline) ||
    roles.some((r) => limits[r] < 1 || backlog[r] < limits[r])
  )
    return reset('learning');
  const elapsed = time - state.time;
  if (elapsed >= 2 * windowMs || elapsed < 0) return reset('stale');
  // Allow two complete windows plus admission jitter, then refresh the baseline.
  if (!same(limits, baseline) && time - state.baselineTime >= 3 * windowMs) return reset('stale');
  if (elapsed < windowMs) return state;
  if (roles.some((r) => completed[r] < minCompletions)) return reset('sparse');
  const perSecond = pair((completed.luna * 1000) / elapsed, (completed.meta * 1000) / elapsed);
  if (!state.last) return { ...state, time, last: perSecond };
  const gap = (rates) => backlog.luna / rates.luna - backlog.meta / rates.meta;
  if (same(limits, baseline) && gap(state.last) * gap(perSecond) < 0) return reset('contradictory');
  const rates = structuredClone(state.rates);
  for (const r of roles) rates[r][limits[r]] = Math.min(state.last[r], perSecond[r]);
  const best = candidate(policy, rates, backlog);
  const next = {
    time,
    baselineTime: same(limits, baseline) ? time : state.baselineTime,
    baseline,
    limits,
    rates,
  };
  if (best && best.etaSeconds <= estimate(backlog, rates, baseline) * (1 - gain)) {
    return { ...next, limits: best.limits, reason: 'measured-gain' };
  }
  if (!same(limits, baseline)) return reset('no-gain');
  const eta = roles.map((r) => backlog[r] / rates[r][limits[r]]);
  const slow = eta[0] > eta[1] ? 'luna' : 'meta',
    fast = other(slow);
  if (
    Math.min(...eta) > Math.max(...eta) * (1 - gain) ||
    limits[fast] <= 1 ||
    limits[slow] >= policy.workers[slow] ||
    backlog[slow] <= limits[slow]
  )
    return { ...next, reason: 'balanced' };
  return {
    ...next,
    limits: { [slow]: limits[slow] + step, [fast]: limits[fast] - step },
    reason: 'bounded-trial',
  };
}
