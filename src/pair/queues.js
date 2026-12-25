import fs from 'node:fs';
import os from 'node:os';
import { check } from '../core/anthropic.js';
import { roles } from '../core/pairedPlan.js';
import { allocation, adapt } from '../core/pairAllocation.js';
import { cooldown } from '../core/pairRecovery.js';
import { Lane, adopt, claim, dispatch, reconcile, recoverHeld, targeted } from './dispatch.js';
import { recoverReader } from './routine.js';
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
  const replacements = each(() => []),
    funded = each(() => []),
    single = each(() => []),
    fresh = [];
  const joined = new Set();
  let eligible = 0,
    held = false;
  ctx.pauses = {};
  const recovery = {}, ramp = {};
  let changed = false;
  if (ctx.recoverService) ctx.onService = (r, retryAfter) => {
    if (ctx.pauses[r] && ctx.pauses[r] !== 'service') return;
    ctx.pauses[r] = 'service';
    recovery[r] = cooldown(recovery[r], now(), retryAfter);
    changed = true;
    return recovery[r].until;
  };
  // There may be no request left to wake the scheduler. Drain this lane
  // before replacing its cache window, even when the deadline passed.
  function nextCheck() {
    if (ctx.stop || ctx.signal?.aborted) return Infinity;
    return Math.min(...roles.map(r =>
      recovery[r]?.phase === 'cooldown' && ctx.pauses[r] === 'service' && !active[r] && backlog[r]
        ? recovery[r].until : Infinity));
  }
  async function file(i) {
    if (!joined.has(i) && join(ctx, key(i), groups[i], i)) {
      // Claim synchronously: both readers can acknowledge in one turn.
      joined.add(i);
      if (ctx.physical) await ctx.physical.fileGroup(i, j.get(key(i)).joined);
    }
  }
  // A pilot always keeps the original level indices. Never charge or reconcile
  // an out-of-scope record as a side effect of a subset run.
  for (const [i, g] of groups.entries()) {
    if (ctx.allowed && !ctx.allowed.has(i)) continue;
    eligible++;
    reconcile(ctx, key(i));
    if (ctx.recoveryAttempts?.size) recoverHeld(ctx, key(i), g);
    for (const r of roles) {
      recoverReader(ctx, key(i), g, r);
      const lane = j.get(key(i))?.[r];
      if (!lane?.routineFor || !lane.left) continue;
      const a = lane.attempts[0];
      const until = a.retryAt ?? (!a.rawHash ? a.time + 30000 : 0);
      if (until > now()) {
        ctx.pauses[r] = 'service';
        recovery[r] = { phase: 'cooldown', count: 1, until: Math.max(recovery[r]?.until ?? 0, until) };
      }
    }
    await file(i);
    if (joined.has(i)) continue;
    // The repair manifest pins both request hashes before this group is
    // eligible. Fund both readers together, even during one-sided catch-up.
    if (g.reviewCopy && !j.get(key(i))) claim(ctx, key(i), g);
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
      if (targeted(ctx, s)) {
        replacements[r].push(i);
      } else if (s.held) {
        if (!ctx.replace || s.attempts.at(-1)?.hash !== ctx.replace) {
          held = true;
          continue;
        }
        single[r].push(i);
      } else {
        check(s.left > 0, 'Missing paired reservation.');
        if (g.reviewCopy || ctx.recoveryAttempts?.has(s.replacementFor)) funded[r].unshift(i);
        else funded[r].push(i);
      }
      backlog[r]++;
    }
  }
  for (const list of [fresh, ...Object.values(replacements), ...Object.values(funded), ...Object.values(single)]) list.reverse();

  function take(r) {
    // Admit previously held readers before claiming new groups. Never
    // starve already funded work if the remaining cap cannot cover a retry.
    const prior = replacements[r].at(-1);
    if (prior !== undefined && claim(ctx, key(prior), groups[prior])) return replacements[r].pop();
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
  function prepare(i, urgent) {
    if (recent.has(i)) {
      const pair = recent.get(i);
      recent.delete(i);
      return pair;
    }
    if (!preparing.has(i)) {
      const g = groups[i];
      preparing.set(
        i,
        (ctx.perGroup ? local(ctx, g, i, urgent) : buildGroup(g, ctx.map, ctx.text))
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
    const urgent = recovery[r]?.phase === 'probe' ||
      (r === 'luna' && !cold && ctx.lanes.luna.gate.phase !== 'reader');
    const wires = await prepare(i, urgent);
    if (ctx.perGroup && (ctx.stop || ctx.signal?.aborted)) return;
    if (first && g.imageHold) {
      eligible--;
      backlog.meta--;
      backlog.luna--;
      ctx.progress?.({ level, imageHold: i + 1, heldPhotos: g.ids.length });
      return;
    }
    if (ctx.perGroup) check(wires && !g.pending && g.hashes && !g.imageHold, 'Incomplete group verification.');
    if (first && ctx.pauses[r]) {
      (g.proof ? single[r] : fresh).push(i);
      return;
    }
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
      // Luna's seed is not proof of reuse. Bound repeated probe failures
      // even if the intervening seeds succeed.
      if (!ctx.pauses[r] && ramp[r] && (s.attempts.at(-1).phase === 'cold' ||
          ctx.lanes[r].gate.phase === 'reader')) {
        if (recovery[r]) {
          delete recovery[r];
          changed = true;
        }
        if (++ramp[r] >= policy.workers[r]) delete ramp[r];
      }
      completed[r]++;
      verified[r]++;
      backlog[r]--;
    } else if (s.held) {
      if (recoverReader(ctx, id, g, r)) funded[r].push(i);
      else {
        held = true;
        backlog[r]--;
      }
    } else if (!ctx.stop && !ctx.signal?.aborted) {
      // The pause caught a worker before dispatch. Its existing reservation
      // must return to this lane without charging it again.
      check(ctx.pauses[r] && s.left > 0 && s.attempts.every(a => a.event), 'Lost queue ownership.');
      funded[r].push(i);
    }
    await file(i);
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
    if (!done && !changed && !ctx.stop && time - lastSnapshot < 5000) return;
    changed = false;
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
      recovery: { ...recovery },
      draining: ctx.stop ?? null,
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
    for (const r of roles) {
      const step = recovery[r];
      if (!step) continue;
      if (ctx.pauses[r] && ctx.pauses[r] !== 'service') {
        delete recovery[r];
        changed = true;
      } else if (step.phase === 'cooldown' && !active[r] && backlog[r] && time >= step.until) {
        ctx.lanes[r] = new Lane(r, policy.workers[r]);
        delete ctx.pauses[r];
        recovery[r] = { ...step, phase: 'probe' };
        ramp[r] = 1;
        changed = true;
      }
    }
    const demand = each((r) => (ctx.pauses[r] ? 0 : Math.min(backlog[r], ramp[r] ?? Infinity)));
    if (!cold && ctx.lanes.luna.gate.phase !== 'reader') demand.luna = Math.min(demand.luna, 1);
    const baseline = allocation(policy, demand, turn, !!stress);
    // A donor's in-flight work may outlive the slot transfer. Start the
    // candidate clock only when the previous allocation has drained.
    if (settling) {
      state = { ...state, time };
      completed = zero();
    }
    const prev = state;
    state = adapt(policy, stress || ramp.luna || ramp.meta ? null : state, { time, limits, completed, backlog: demand, baseline });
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
      if (ctx.inspectIntake) await ctx.inspectIntake();
      fill();
      publish();
    } catch (error) {
      failed(error);
    }
    const deadline = nextCheck();
    if (!running() && deadline === Infinity) break;
    await new Promise((resolve) => {
      let timer;
      wake = () => {
        clearTimeout(timer);
        ctx.signal?.removeEventListener('abort', wake);
        resolve();
      };
      if (deadline !== Infinity) {
        ctx.signal?.addEventListener('abort', wake, { once: true });
        timer = (ctx.setTimer ?? setTimeout)(wake, Math.max(0, deadline - now()));
      }
    });
  }
  if (failure) throw failure;
  publish(true);
  if (ctx.signal?.aborted) return 'paused';
  if (ctx.stop) return ctx.stop;
  const pause = Object.values(ctx.pauses)[0];
  if (pause) return pause;
  if (joined.size !== eligible) return fresh.length || roles.some((r) => single[r].length || replacements[r].length) ? 'budget' : 'held';
}
