import fs from 'node:fs';
import os from 'node:os';
import { getHeapStatistics } from 'node:v8';
import { check } from '../core/anthropic.js';
import { roles } from '../core/pairedPlan.js';
import { allocation, adapt } from '../core/pairAllocation.js';
import { cooldown, ReaderHealth, retryWindow } from '../core/pairRecovery.js';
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
  const { rss, heapUsed } = process.memoryUsage();
  if (rss > os.totalmem() * 0.7 || heapUsed > getHeapStatistics().heap_size_limit * 0.75) return 'memory';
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
  // A fresh admission also promises work to the other reader. Count that
  // promise during per-group preparation, before the atomic double claim.
  const wide = policy.sharedWorkers > 256;
  // A full pool can run ahead. Avoid reserving a second large pool of
  // unsent requests against the same budget just because slots are free.
  const advanceLimit = ctx.recoverService && policy.schedule === 'auto'
    ? Math.min(2 * policy.sharedWorkers, Math.max(512, policy.sharedWorkers)) : null;
  const staged = zero();
  const waiting = r => funded[r].length + staged[r];
  const canAdvance = r => advanceLimit === null || waiting(peer(r)) < advanceLimit;
  const joined = new Set();
  let eligible = 0,
    held = false;
  ctx.pauses = {};
  const recovery = {}, health = each(() => new ReaderHealth());
  const delayed = each(() => new Map());
  let changed = false;
  const started = new Set();
  ctx.onSending = wide ? r => {
    if (!started.has(r)) {
      started.add(r);
      changed = true;
    }
    // A transport now owns its slot. Another local preparation can start.
    wake?.();
  } : undefined;
  if (ctx.recoverService) {
    // Expand each large lane independently on verified ballots. Warmup,
    // failures and queued work never count as successful reads.
    if (wide) for (const r of roles) health[r].probe();
    ctx.onVerified = (r, inflight) => {
      const h = health[r], prior = h.limit;
      h.verified(now(), inflight, policy.workers[r]);
      if (h.limit !== prior) {
        delete recovery[r];
        changed = true;
      }
    };
    ctx.onService = (r, error, phase) => {
      if (ctx.pauses[r] && ctx.pauses[r] !== 'service') return;
      const time = now();
      changed = true;
      if (!ctx.pauses[r] && health[r].isolate(time, phase, error))
        return { isolated: true, until: time + 30000 };
      ctx.pauses[r] = 'service';
      recovery[r] = cooldown(recovery[r], time, error.retryAfter, error.retryAfterMs,
        error.reason === 'flex_unavailable' ? Math.random() : undefined);
      return recovery[r];
    };
  }
  // Only the failed group needs a timer after an isolated fault. The
  // provider-wide timer still requires a drained lane and a fresh probe.
  function nextCheck() {
    if (ctx.stop || ctx.signal?.aborted) return Infinity;
    let deadline = Infinity;
    for (const r of roles) {
      if (!ctx.pauses[r]) {
        for (const due of delayed[r].values()) deadline = Math.min(deadline, due);
      } else if (recovery[r]?.phase === 'cooldown' && !active[r] && backlog[r])
        deadline = Math.min(deadline, recovery[r].until);
    }
    return deadline;
  }
  function retryDeadline(i, r) {
    const { defer, pause, stop } = retryWindow(j.get(key(i))?.[r], now());
    if (stop) {
      ctx.pauses[r] = 'service';
      recovery[r] = { phase: 'stopped', count: 1, until: null,
        blockedUntil: Math.max(stop, recovery[r]?.blockedUntil ?? 0) };
    }
    if (defer) delayed[r].set(i, defer);
    if (pause && !ctx.pauses[r]) {
      ctx.pauses[r] = 'service';
      recovery[r] = { phase: 'cooldown', count: 1, until: pause };
    } else if (pause && recovery[r]?.phase === 'cooldown') {
      recovery[r].until = Math.max(recovery[r].until, pause);
    }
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
      retryDeadline(i, r);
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
        if (delayed[r].has(i)) {
          backlog[r]++;
          continue;
        }
        if (g.reviewCopy || ctx.recoveryAttempts?.has(s.replacementFor)) funded[r].unshift(i);
        else funded[r].push(i);
      }
      backlog[r]++;
    }
  }
  // A restored deadline gates only future admissions. If no work could be
  // funded for this reader, report the outstanding hold instead of an outage.
  for (const r of roles) if (!backlog[r] && recovery[r]?.phase === 'cooldown') {
    delete ctx.pauses[r];
    delete recovery[r];
  }
  for (const list of [fresh, ...Object.values(replacements), ...Object.values(funded), ...Object.values(single)]) list.reverse();

  // Stable partition of restored reservations. Prefer groups that can
  // reach Finder now. A saved vote on either side is never submitted again.
  if (advanceLimit !== null) for (const r of roles) {
    const ready = i => Number(!!j.get(key(i))[peer(r)]?.receipt);
    funded[r].sort((a, b) => ready(a) - ready(b));
  }

  function enqueuePeer(r, i) {
    if (advanceLimit === null) funded[peer(r)].push(i);
    else funded[peer(r)].unshift(i);
  }

  function take(r) {
    // Admit previously held readers before claiming new groups. Never
    // starve already funded work if the remaining cap cannot cover a retry.
    const prior = replacements[r].at(-1);
    if (prior !== undefined && claim(ctx, key(prior), groups[prior])) return replacements[r].pop();
    if (funded[r].length) return funded[r].pop();
    // A single-role claim is always cheaper than a new pair. If we cannot
    // admit it, the peer can still finish any previously funded work.
    const list = single[r].length ? single[r] : fresh;
    if (list === fresh && !canAdvance(r)) return;
    const i = list.at(-1);
    // Give one worker sole ownership of preparation. Fund neither reader until both hashes are durable.
    if (ctx.perGroup && i !== undefined && !j.get(key(i)))
      return fits(groups[i], policy, policy.caps, j.used) ? list.pop() : undefined;
    if (i === undefined || !claim(ctx, key(i), groups[i])) return;
    list.pop();
    if (list === fresh) enqueuePeer(r, i);
    return i;
  }

  let cold = false;
  const preparing = new Map(), recent = new Map();
  const local = localPreparations(ctx.perGroup ? undefined : (_, g) => buildGroup(g, ctx.map, ctx.text));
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
        local(ctx, g, i, urgent)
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
    const companion = first && !g.proof;
    if (companion) staged[peer(r)]++;
    let wires;
    try {
      wires = await prepare(i, urgent);
    } finally {
      if (companion) staged[peer(r)]--;
    }
    if (ctx.stop || ctx.signal?.aborted) return;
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
        enqueuePeer(r, i);
        wake?.();
      }
    }
    if (g.proof && !j.get(id).luna.receipt) await adopt(ctx, id, g, wires.luna);
    const wire = wires[r];
    wires = null; // The other request need not stay in this frame during a long read.
    await dispatch(ctx, id, r, wire);
    const s = j.get(id)[r];
    if (s.receipt) {
      completed[r]++;
      verified[r]++;
      backlog[r]--;
    } else if (s.held) {
      if (recoverReader(ctx, id, g, r)) {
        retryDeadline(i, r);
        if (!delayed[r].has(i)) funded[r].push(i);
      }
      else if (j.get(id)[r].receipt) {
        verified[r]++;
        completed[r]++;
        backlog[r]--;
      } else {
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
      sharedWorkers: policy.sharedWorkers,
      sending: each(r => ctx.lanes[r].sending),
      limits,
      backlog: { ...backlog },
      rates,
      rateBasis,
      etaSeconds,
      pauses: { ...ctx.pauses },
      recovery: { ...recovery },
      recoveryLimit: each(r => health[r].limit ?? null),
      deferred: each(r => delayed[r].size),
      ...(ctx.autoLevel && { nextWake: Number.isFinite(nextCheck()) ? nextCheck() : null }),
      advanceLimit,
      waiting: each(waiting),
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
      for (const [i, due] of delayed[r]) if (due <= time) {
        delayed[r].delete(i);
        funded[r].push(i);
      }
      const step = recovery[r];
      if (!step) continue;
      if (ctx.pauses[r] && ctx.pauses[r] !== 'service') {
        delete recovery[r];
        changed = true;
      } else if (step.phase === 'cooldown' && !active[r] && !backlog[r] &&
                 ctx.routine?.limit && ctx.routine.used === ctx.routine.limit) {
        // Exhausted the shared allowance. The attempt still records its deadline.
        delete ctx.pauses[r];
        delete recovery[r];
        changed = true;
      } else if (step.phase === 'cooldown' && !active[r] && backlog[r] && time >= step.until) {
        ctx.lanes[r] = new Lane(r, policy.workers[r]);
        delete ctx.pauses[r];
        recovery[r] = { ...step, phase: 'probe' };
        health[r].probe();
        changed = true;
      }
    }
    const demand = each((r) => (ctx.pauses[r] ? 0 : Math.min(backlog[r] - delayed[r].size, health[r].limit ?? Infinity)));
    // Lend capacity to the reader that can close existing pairs. A cap on
    // first claims must never block a funded peer, a single or a replacement.
    for (const r of roles) if (!canAdvance(r)) {
      const existing = active[r] + replacements[r].length + funded[r].length + single[r].length;
      demand[r] = Math.min(demand[r], existing);
    }
    if (!cold && ctx.lanes.luna.gate.phase !== 'reader') demand.luna = Math.min(demand.luna, 1);
    const baseline = allocation(policy, demand, turn, !!stress);
    // A donor's in-flight work may outlive the slot transfer. Start the
    // candidate clock only when the previous allocation has drained.
    if (settling) {
      state = { ...state, time };
      completed = zero();
    }
    const prev = state;
    state = adapt(policy, stress || health.luna.limit || health.meta.limit ? null : state, { time, limits, completed, backlog: demand, baseline });
    if (prev?.time !== state.time) completed = zero();
    limits = state.limits;
    // Under memory pressure let existing calls drain. Keep one slot for
    // progress if the runtime retains its previous resident high-water mark.
    const shared = wide && stress === 'memory' ? 1 : stress ? Math.max(1, Math.floor(policy.sharedWorkers / 2)) : policy.sharedWorkers;
    while (running() < shared) {
      const r = turn;
      let next,
        blocked = false;
      for (const role of [r, peer(r)]) {
        if (active[role] >= limits[role]) continue;
        // Bound undispatched work independently of HTTP concurrency.
        if (wide && active[role] - ctx.lanes[role].sending >= 4) continue;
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
  // Other lanes may have released reservations or left a late saved reply.
  // Revisit only blocked groups. Loop again only if a new slot was funded.
  async function recoverTail() {
    if (!held || !ctx.autoLevel || ctx.stop || ctx.signal?.aborted || ctx.replace) return false;
    let queued = false;
    held = false;
    for (const [i, g] of groups.entries()) {
      if (joined.has(i) || (ctx.allowed && !ctx.allowed.has(i))) continue;
      const id = key(i);
      if (!roles.some(r => j.get(id)?.[r]?.held)) continue;
      reconcile(ctx, id);
      for (const r of roles) {
        if (!j.get(id)[r].held) continue;
        if (recoverReader(ctx, id, g, r)) {
          backlog[r]++;
          retryDeadline(i, r);
          if (!delayed[r].has(i)) funded[r].push(i);
          queued = true;
        } else if (j.get(id)[r].held) held = true;
      }
      await file(i);
    }
    return queued;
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
    if (!running() && deadline === Infinity) {
      if (await recoverTail()) continue;
      break;
    }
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
