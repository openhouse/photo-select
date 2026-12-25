import fs from 'node:fs';
import os from 'node:os';
import { check } from '../core/anthropic.js';
import { roles } from '../core/pairedPlan.js';
import { allocation, adapt } from '../core/pairAllocation.js';
import { adopt, claim, dispatch, reconcile } from './dispatch.js';
import { fits } from '../core/pairPolicy.js';
import { localPreparations } from './groupCheck.js';
import { buildGroup } from './plan.js';

const peer = (r) => (r === 'luna' ? 'meta' : 'luna');
const each = (fn) => Object.fromEntries(roles.map((r) => [r, fn(r)]));
const zero = () => each(() => 0);

function pressure(root, reserveBytes = 64 * 1024 ** 2) {
  const disk = fs.statfsSync(root);
  if (disk.bavail * disk.bsize < reserveBytes) return 'storage';
  if (process.memoryUsage().rss > os.totalmem() * 0.7) return 'memory';
  if (os.loadavg()[0] > os.availableParallelism() * 1.5) return 'cpu';
  return null;
}

// No worker owns a group while waiting on another provider. The journal
// owns both reservations. Queues contain indices, never prepared requests.
export async function runQueues(ctx, groups, { join, keyFor }) {
  const {
    j,
    level,
    plan: { policy },
  } = ctx;
  const now = ctx.now ?? Date.now;
  const key = (i) => keyFor(level, i);
  const active = zero(),
    backlog = zero(),
    verified = zero();
  const funded = each(() => []),
    single = each(() => []),
    fresh = [];
  const joined = new Set();
  let eligible = 0,
    held = false;
  ctx.pauses = {};
  function file(i) {
    if (!joined.has(i) && join(ctx, key(i), groups[i], i)) joined.add(i);
  }
  // A pilot always keeps the original level indices. Never charge or reconcile
  // an out-of-scope record as a side effect of a subset run.
  for (const [i, g] of groups.entries()) {
    if (ctx.allowed && !ctx.allowed.has(i)) continue;
    eligible++;
    reconcile(ctx, key(i));
    file(i);
    if (joined.has(i)) continue;
    const row = j.get(key(i));
    if (!row) {
      if (g.proof) single.meta.push(i);
      else {
        fresh.push(i);
        backlog.luna++;
      }
      backlog.meta++;
      continue;
    }
    for (const r of roles) {
      const s = row[r];
      if (s.receipt || s.adopted) continue;
      if (s.held) {
        if (!ctx.replace || s.attempts.at(-1)?.hash !== ctx.replace) {
          held = true;
          continue;
        }
        single[r].push(i);
      } else {
        check(s.left > 0, 'Missing paired reservation.');
        funded[r].push(i);
      }
      backlog[r]++;
    }
  }
  for (const list of [fresh, ...Object.values(funded), ...Object.values(single)]) list.reverse();

  function take(r) {
    if (funded[r].length) return funded[r].pop();
    // A single-role claim is always cheaper than a new pair. If we cannot
    // admit it, the peer can still finish any previously funded work.
    const list = single[r].length ? single[r] : fresh;
    const i = list.at(-1);
    // Give one worker sole ownership of preparation. Fund neither reader until both hashes are durable.
    if (ctx.perGroup && i !== undefined && !j.get(key(i)))
      return fits(groups[i], policy, policy.caps, j.used) ? list.pop() : undefined;
    if (i === undefined || !claim(ctx, key(i), groups[i])) return;
    list.pop();
    if (list === fresh) funded[peer(r)].push(i);
    return i;
  }

  let cold = false;
  const preparing = new Map(), recent = new Map(), local = localPreparations();
  function prepare(i) {
    if (recent.has(i)) {
      const pair = recent.get(i);
      recent.delete(i);
      return pair;
    }
    if (!preparing.has(i)) {
      const g = groups[i];
      preparing.set(
        i,
        (ctx.perGroup ? local(ctx, g, i) : buildGroup(g, ctx.map, ctx.text))
          .then((wires) => {
            if (!wires) return null;
            if (g.hashes)
              check(
                roles.every((r, k) => wires[r].requestHash === g.hashes[k]),
                'Prepared request changed.'
              );
            cold = !wires.luna.cacheKey;
            return wires;
          })
          .finally(() => preparing.delete(i))
      );
    }
    return preparing.get(i);
  }
  const startTime = now();
  let completed = zero();
  async function work(i, r) {
    const g = groups[i],
      id = key(i);
    const first = ctx.perGroup && !j.get(id);
    const wires = await prepare(i);
    if (ctx.perGroup && (ctx.stop || ctx.signal?.aborted)) return;
    if (first && g.imageHold) {
      eligible--;
      backlog.meta--;
      backlog.luna--;
      ctx.progress?.({ level, imageHold: i + 1, heldPhotos: g.ids.length });
      return;
    }
    if (ctx.perGroup) check(wires && !g.pending && g.hashes && !g.imageHold, 'Incomplete group verification.');
    if (first) {
      if (!claim(ctx, id, g)) {
        (g.proof ? single.meta : fresh).push(i);
        return;
      }
      if (!g.proof) {
        // A lagging peer can rebuild against the saved hashes after bounded eviction.
        if (recent.size >= 6) recent.delete(recent.keys().next().value);
        recent.set(i, wires);
        funded[peer(r)].push(i);
        wake?.();
      }
    }
    if (g.proof && !j.get(id).luna.receipt) await adopt(ctx, id, g, wires.luna);
    await dispatch(ctx, id, r, wires[r]);
    const s = j.get(id)[r];
    if (s.receipt) {
      completed[r]++;
      verified[r]++;
      backlog[r]--;
    } else if (s.held) {
      held = true;
      backlog[r]--;
    }
    file(i);
    ctx.progress?.({
      level,
      role: r,
      filedGroups: joined.size,
      totalGroups: eligible,
      committedMicros: j.used.luna.micros + j.used.meta.micros,
      backlog: { ...backlog },
    });
  }

  let turn = 'luna',
    failure,
    wake,
    limits = zero(),
    state,
    settling = false,
    lastSnapshot = -Infinity;
  let lastPressure = -Infinity,
    stress = null;
  const running = () => active.luna + active.meta;
  function failed(error) {
    failure ??= error;
    ctx.stop = 'reconcile';
  }
  function start(i, r) {
    turn = peer(r);
    active[r]++;
    work(i, r)
      .catch(failed)
      .finally(() => {
        active[r]--;
        wake();
      });
  }
  function publish(done = false) {
    const time = now();
    if (!done && time - lastSnapshot < 5000) return;
    lastSnapshot = time;
    // Keep the level average as an ETA fallback only. Adaptive comparisons
    // use evidence at the candidate concurrency, never this mixed rate.
    const elapsed = time - startTime;
    const { minCompletions, windowMs } = policy.allocation;
    const measured = each((r) => state?.rates[r][limits[r]] ?? null);
    const rates = each(
      (r) =>
        measured[r] ??
        (elapsed >= windowMs && verified[r] >= minCompletions ? (1000 * verified[r]) / elapsed : null)
    );
    const rateBasis = each((r) =>
      measured[r] ? 'measured-limits' : rates[r] ? 'observed-run' : 'insufficient'
    );
    const blocked =
      held ||
      ctx.stop ||
      ctx.signal?.aborted ||
      Object.keys(ctx.pauses).length > 0 ||
      (done && joined.size !== eligible);
    const etaSeconds =
      blocked || roles.some((r) => backlog[r] && !rates[r])
        ? null
        : Math.ceil(Math.max(...roles.map((r) => (backlog[r] ? backlog[r] / rates[r] : 0))));
    j.set('schedule', {
      time,
      level,
      mode: policy.schedule,
      reason: stress ?? (settling ? 'settling' : (state?.reason ?? 'idle')),
      active: { ...active },
      limits,
      backlog: { ...backlog },
      rates,
      rateBasis,
      etaSeconds,
      pauses: { ...ctx.pauses },
    });
  }

  function fill() {
    if (ctx.stop || ctx.signal?.aborted) return;
    const time = now();
    if (time - lastPressure >= 1000) {
      lastPressure = time;
      stress = (ctx.hostPressure ?? pressure)(ctx.plan.root, policy.reserveBytes);
      if (stress === 'storage') {
        ctx.stop = stress;
        return;
      }
    }
    const demand = each((r) => (ctx.pauses[r] ? 0 : backlog[r]));
    if (!cold && ctx.lanes.luna.gate.phase !== 'reader') demand.luna = Math.min(demand.luna, 1);
    const baseline = allocation(policy, demand, turn, !!stress);
    // A donor's in-flight work may outlive the slot transfer. Start the
    // candidate clock only when the previous allocation has drained.
    if (settling) {
      state = { ...state, time };
      completed = zero();
    }
    const prev = state;
    state = adapt(policy, stress ? null : state, { time, limits, completed, backlog: demand, baseline });
    if (prev?.time !== state.time) completed = zero();
    limits = state.limits;
    const shared = stress ? Math.max(1, Math.floor(policy.sharedWorkers / 2)) : policy.sharedWorkers;
    while (running() < shared) {
      const r = turn;
      let next,
        blocked = false;
      for (const role of [r, peer(r)]) {
        if (active[role] >= limits[role]) continue;
        next = take(role);
        if (next !== undefined) {
          start(next, role);
          break;
        }
        // Re-lend an unfundable slot. On restart the only usable slot may
        // belong to the opposite, already-funded reader.
        blocked = true;
        demand[role] = active[role];
      }
      if (blocked) limits = allocation(policy, demand, turn, !!stress);
      else if (next === undefined) break;
    }
    settling = roles.some((r) => active[r] !== limits[r]);
  }
  // A single completion notification avoids accumulating Promise.race handlers
  // on one slow request as thousands of faster requests settle.
  for (;;) {
    try {
      fill();
      publish();
    } catch (error) {
      failed(error);
    }
    if (!running()) break;
    await new Promise((resolve) => {
      wake = resolve;
    });
  }
  if (failure) throw failure;
  publish(true);
  if (ctx.signal?.aborted) return 'paused';
  if (ctx.stop) return ctx.stop;
  const pause = Object.values(ctx.pauses)[0];
  if (pause) return pause;
  if (joined.size !== eligible) return fresh.length || roles.some((r) => single[r].length) ? 'budget' : 'held';
}
