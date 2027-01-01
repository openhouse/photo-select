import fs from 'node:fs';
import path from 'node:path';
import { check, digest } from '../core/anthropic.js';
import { filenameMode } from '../core/pairLabels.js';
import { cacheId, exposure } from './cacheRecovery.js';
import { levelBilling } from './levelRecovery.js';
import { bindRetries, retryStatus } from './routine.js';
import { restoreFilename } from './filename.js';
import { unresolvedAttempts } from './ownership.js';
import { pilotCaps } from '../core/pairPolicy.js';
import { makeGroups, joinVotes, nextLevel, roles } from '../core/pairedPlan.js';
import { Journal, folder, put, readSafe } from './journal.js';
import { scanSummary } from './decodeScan.js';
import { checkInventory } from './inputs.js';
import { buildGroup, preview } from './plan.js';
import { sealLuna, loadAdopted } from './adopt.js';
import { adopt, claim, dispatch, Lane, reconcile } from './dispatch.js';

const bins = () => ({ both: 0, luna: 0, meta: 0, neither: 0 });
const stats = () => ({
  verified: 0,
  adopted: 0,
  attempted: 0,
  recovered: 0,
  pricedMicros: 0,
  cacheReads: 0,
  cacheMeasured: 0,
});
const levelName = (n) => 'level-' + String(n).padStart(3, '0');
const keyFor = (n, i) => n + '-' + i;

// Initial and intake manifests pin their own hashes. Reconstruct subsequent
// levels from the keep list with the format recorded by either reader.
function nextGroups(items, policy, level, j) {
  return makeGroups(items, policy, level).map((g, i) => ({
    ...g, ...filenameMode(j.get(keyFor(level, i)), level),
  }));
}

export async function status(doc, j) {
  const { plan, digest: id } = doc;
  j ??= await Journal.open(plan.root, id);
  const marker = j.get('status');
  if (!marker) return preview(plan, id);
  const { level, groups, photos } = marker;
  const detail = plan.version === 2;
  const scan = level === 1 && j.get('decode-scan') && scanSummary(j, photos);
  const eligible = photos - (scan?.heldPhotos ?? 0);
  const records = detail ? readSafe(path.join(plan.root, levelName(level), 'order.json')).groups : null;
  const sizes = records?.map(g => g.ids.length).concat(marker.intake?.sizes ?? []);
  const extra = () => ({
    localRecoveries: 0,
    verifiedPhotos: 0,
    adoptedPhotos: 0,
    active: 0,
    activePhotos: 0,
    held: 0,
    heldPhotos: 0,
  });
  let filedPhotos = 0;
  let filedGroups = 0;
  const votes = bins(),
    holds = [],
    readers = { luna: stats(), meta: stats() };
  if (detail) for (const r of roles) Object.assign(readers[r], extra());
  for (const [key, row] of j.rows) {
    if (!key.startsWith(level + '-')) continue;
    const size = detail ? sizes[Number(key.split('-')[1])] : 0;
    if (row.joined) {
      filedGroups++;
      filedPhotos += size;
      for (const b of Object.keys(votes)) votes[b] += row.joined.buckets[b].length;
    }
    for (const r of roles) {
      const s = row[r];
      if (!s) continue;
      const a = s.attempts.at(-1),
        view = readers[r];
      if (detail) {
        if (s.receipt) {
          view.verifiedPhotos += size;
          if (s.receipt.recovery) view.localRecoveries++;
          if (s.adopted) view.adoptedPhotos += size;
        } else if (s.held) {
          view.held++;
          view.heldPhotos += size;
        } else if (a && !a.event) {
          view.active++;
          view.activePhotos += size;
        }
      }
      if (s.receipt) view.verified++;
      if (s.adopted) view.adopted++;
      else
        for (const event of s.attempts) {
          view.attempted++;
          view.pricedMicros += event.micros ?? 0;
          if (event.event === 'retry_recovered') view.recovered++;
          if (event.cacheRatio != null) {
            view.cacheMeasured++;
            if (event.cacheRatio >= 0.95) view.cacheReads++;
          }
        }
      if (s.held || (a && !a.event))
        holds.push({
          role: r,
          attempt: a.hash,
          issue: s.held ?? 'in-flight-or-uncertain',
          ...(a?.reason && { reason: a.reason }),
          ...(s.suggestion ? { repair: s.suggestion } : {}),
        });
    }
  }
  const reservations = {};
  if (detail)
    for (const r of roles) {
      const v = readers[r];
      v.queued = groups - (scan?.heldGroups ?? 0) - v.verified - v.held - v.active;
      v.queuedPhotos = eligible - v.verifiedPhotos - v.heldPhotos - v.activePhotos;
      let billed = 0, unsentMicros = 0, unsentRequests = 0;
      for (const [k, row] of j.rows)
        if (/^\d+-\d+$/.test(k) && row[r] && !row[r].adopted) {
          unsentMicros += row[r].left * row[r].reserve;
          unsentRequests += row[r].left;
          for (const a of row[r].attempts) billed += a.micros ?? 0;
        }
      const ceiling = plan.policy.caps[r];
      reservations[r] = {
        billedMicros: billed,
        unsentMicros,
        unsentRequests,
        unpricedMicros: j.used[r].micros - billed - unsentMicros,
        pendingMicros: j.used[r].micros - billed,
        remainingMicros: ceiling.micros - j.used[r].micros,
        remainingRequests: ceiling.requests - j.used[r].requests,
      };
    }
  const automatic = plan.policy.levelRecovery || j.get('level-upgrade')?.levelRecovery;
  const unsettled = detail ? unresolvedAttempts(j) : [];
  const pending = unsettled.filter(x => x.issue !== 'in-flight-or-uncertain');
  const byReason = {};
  if (automatic) for (const hold of holds) {
    const key = hold.reason ?? hold.issue;
    byReason[key] = (byReason[key] ?? 0) + 1;
  }
  const settled = j.get('settlements')?.records ?? [];
  const billing = automatic && {
    pending: pending.length,
    reservedMicros: pending.reduce((n,a) => n + j.get(a.key)[a.role].reserve, 0),
    settledMicros: settled.reduce((n,x) => n+x.entry.micros, 0),
    status: pending.length ? (marker.state === 'complete' ? 'selection complete, billing pending' : 'billing pending') :
      unsettled.length ? 'in-flight or uncertain' : 'accounted',
  };
  return {
    ...(j.get('schedule')?.performance && {performance:j.get('schedule').performance}),
    ...((plan.policy.cacheRecovery || j.get('cache-upgrade')) && {
      cacheRecovery:marker.cacheRecovery ?? 'auto',cachePolicy:exposure(),
      cacheWindow:j.get(cacheId(level,'luna')) ?? null,
    }),
    ...(automatic && {levelRecovery:'auto', billing, heldReaders:byReason,
      ...(holds.length && {next:'Inspect the named attempts and their saved replies before requesting another reading.'}),
      workingRoot:j.get('launch')?.working?.path ??
      j.get('level-upgrade')?.working?.path}),
    ...(detail && {
      filedPhotos,
      retries: retryStatus(j),
      unsettled,
      ...scan,
      backlogPhotos: eligible - filedPhotos,
      schedule: j.get('schedule') ?? null,
      reservations,
      phase: j.get('launch') ? 'full' : 'pilot',
      trialGroups: plan.pilot.length,
      uncertainty: 'Rates are measured estimates. Unacknowledged intents may still be billable.',
    }),
    digest: id,
    ...marker,
    level,
    groups,
    photos,
    filedGroups,
    votes,
    readers,
    holds,
    cumulative: j.used,
    ceiling: plan.policy.caps,
    sunkLunaUsd: plan.sunk / 1e6,
    accounting:
      'Cumulative micro-USD includes unsettled attempts and unused reservations. Readers and votes refer to this level.',
  };
}

function join(ctx, key, group, index) {
  const row = ctx.j.get(key);
  if (!row?.luna.receipt || !row.meta.receipt) return false;
  const buckets = joinVotes(
    { items: group.ids.map((id) => ctx.map.get(id)) },
    row.luna.decisions,
    row.meta.decisions
  );
  const joined = {
    plan: ctx.id,
    level: ctx.level,
    index,
    buckets,
    luna: row.luna.receipt,
    meta: row.meta.receipt,
  };
  if (row.joined) check(digest(row.joined) === digest(joined), 'Conflicting group seal.');
  else ctx.j.set(key, { ...row, joined });
  put(path.join(ctx.dir, 'votes', index + '.json'), joined);
  return true;
}

function finish(ctx, groups, items, previous, billing) {
  const settlements = new Map(billing?.settled ?? (ctx.j.get('settlements')?.records ?? [])
    .map(({ entry }) => [entry.attempt, entry.micros]));
  const keep = [],
    aside = [],
    votes = [],
    proofs = [];
  for (const [i, g] of groups.entries()) {
    const row = ctx.j.get(keyFor(ctx.level, i));
    check(row?.joined, 'Unresolved group.');
    const { both, luna, meta, neither } = row.joined.buckets;
    keep.push(...both, ...luna, ...meta);
    aside.push(...neither);
    votes.push(digest(row.joined));
    const s = row.luna,
      last = s.attempts.at(-1);
    proofs.push({
      ids: g.ids,
      requestHash: s.receipt.requestHash,
      rawPath: 'replies/' + last.hash + '.json',
      rawHash: last.rawHash,
      repair: last.repair || (!!s.routineFor && !s.lateRecovered),
      // Preserve existing sealed proofs. A new routine successor carries its
      // original debit too, including any independently confirmed charge.
      ...(billing ? { knownMicros: g.proof?.spentMicros ??
        s.attempts.reduce((n,a) => n + (a.micros ?? settlements.get(a.hash) ?? 0),0) } :
        { spentMicros: g.proof?.spentMicros ?? (s.routineFor
        ? s.attempts.reduce((cost, a) => cost + (a.micros ?? settlements.get(a.hash)), 0)
        : last.micros + (last.repair ? s.attempts.at(-2).micros : 0)) }),
    });
  }
  const all = new Set([...keep, ...aside]);
  check(
    keep.length + aside.length === items.length &&
      all.size === items.length &&
      items.every((x) => all.has(x.id)),
    'Joint votes do not partition the level.'
  );
  const luna = sealLuna({
    version: ctx.plan.version,
    billing,
    level: ctx.level,
    peopleEdition: ctx.plan.inv.peopleEdition,
    items,
    groups: proofs,
  });
  const seal = { ...(billing && { version:3, billing }), plan: ctx.id, previous, level: ctx.level, keep, aside, votes, luna: luna.digest };
  const hash = digest(seal);
  put(path.join(ctx.dir, 'luna.json'), luna);
  put(path.join(ctx.dir, 'seal.json'), { ...seal, digest: hash });
  return { keep, hash };
}

async function drain(promises) {
  const results = await Promise.allSettled(promises);
  const failure = results.find((r) => r.status === 'rejected');
  if (failure) throw failure.reason;
}

async function processGroup(ctx, g, i, key) {
  const wires = await buildGroup(g, ctx.map, ctx.text);
  if (g.hashes)
    check(
      roles.every((r, k) => wires[r].requestHash === g.hashes[k]),
      'Prepared request changed.'
    );
  if (g.proof && !ctx.j.get(key).luna.receipt) await adopt(ctx, key, g, wires.luna);
  await drain(roles.map((r) => dispatch(ctx, key, r, wires[r])));
  return join(ctx, key, g, i);
}

async function runGroups(ctx, groups) {
  let cursor = 0,
    filed = 0;
  const pending = [];
  for (const [i, g] of groups.entries()) {
    const key = keyFor(ctx.level, i);
    reconcile(ctx, key);
    if (join(ctx, key, g, i)) filed++;
    else pending.push(i);
  }
  async function worker() {
    try {
      while (!ctx.stop && !ctx.signal?.aborted && cursor < pending.length) {
        const i = pending[cursor],
          g = groups[i],
          key = keyFor(ctx.level, i);
        // Leave this slot for the worker that frees the next reservation.
        if (!claim(ctx, key, g)) break;
        cursor++;
        if (await processGroup(ctx, g, i, key)) {
          filed++;
          ctx.progress?.({
            level: ctx.level,
            filedGroups: filed,
            totalGroups: groups.length,
            committedMicros: ctx.j.used.luna.micros + ctx.j.used.meta.micros,
          });
        }
      }
    } catch (e) {
      ctx.stop = 'reconcile';
      throw e;
    }
  }
  const workers = Math.max(...Object.values(ctx.plan.policy.workers));
  await drain(Array.from({ length: Math.min(pending.length, workers) }, worker));
  if (ctx.signal?.aborted) return 'paused';
  if (ctx.stop) return ctx.stop;
  if (filed !== groups.length) return cursor < pending.length ? 'budget' : 'held';
}

export async function execute(doc, cmd, o, env, journal) {
  const { plan, digest: id } = doc,
    { policy, root, inv } = plan;
  const j = journal ?? (await Journal.open(root, id));
  const modern = plan.version === 2,
    pilot = cmd === 'pilot';
  const perGroup = j.get('verification')?.mode === 'per-group';
  if (perGroup) check(!pilot && modern && policy.pilotFirst && env.verification &&
    j.get('acceptance')?.acceptedPerGroup === env.verification, 'Missing per-group approval.');
  if (plan.policy.pilotFirst) {
    if (!pilot) check(env.verification && env.verification === j.get('verification')?.hash &&
      plan.groups.every(g => !g.candidate && (g.imageHold || (perGroup && g.pending) ? g.hashes === null : g.hashes?.length === 2)),
      'Full verification required.');
    else check(!j.get('verification') && !j.get('launch') &&
      plan.pilot.every(i => plan.groups[i]?.hashes?.length === 2 && !plan.groups[i].candidate),
      'Incomplete or superseded pilot.');
  }
  const prior = j.get('status');
  if (!modern && prior && cmd === 'run') check(false, 'Use pair resume for an existing run.');
  if (o.replace)
    check(
      (await status(doc, j)).holds.some((x) => x.attempt === o.replace),
      'Expected one outstanding attempt in this plan.'
    );
  const keys = { luna: env.key ?? process.env.OPENAI_API_KEY, meta: env.key ?? process.env.META_API_KEY };
  const required = plan.basis === 'adopt-luna' && (!policy.recurse || policy.rounds === 1) ? ['meta'] : roles;
  check(
    required.every((r) => keys[r]?.trim()),
    'Missing provider credential.'
  );
  const binding = digest([id, required.map((r) => [r, digest(keys[r])])]);
  if (j.get('account')) check(j.get('account').binding === binding, 'Provider credentials changed.');
  await checkInventory(inv);
  if (plan.basis === 'adopt-luna') {
    for (const [i, g] of plan.groups.entries()) {
      if (!j.get(keyFor(inv.level, i))?.luna.receipt) await loadAdopted(g.proof);
    }
  }
  if (!j.get('account')) j.set('account', { binding });
  const held = !pilot && plan.groups.some(g => g.imageHold);
  const ctx = {
    ...env,
    plan: pilot ? { ...plan, policy: { ...policy, caps: pilotCaps(policy) } } : plan,
    allowed: pilot ? new Set(plan.pilot) : held ?
      new Set([...plan.groups.keys()].filter(i => !plan.groups[i].imageHold)) : null,
    id,
    j,
    keys,
    replace: o.replace,
    deferMeta: o['defer-meta'] === true,
    independent: modern && !pilot && policy.schedule === 'auto' &&
      (policy.independentReaders === true || !j.get('speaker-upgrade')),
    recoveryAttempts: new Set(env.workingRoot && !pilot && !o.replace
      ? j.get('recovery-upgrade')?.attempts : []),
    autoCache: modern && !pilot && policy.cacheRecovery==='auto',
    manualCache: o['cache-recovery']==='manual',
    autoLevel: modern && !!(plan.policy.levelRecovery || j.get('level-upgrade')?.levelRecovery),
    recoverService: modern && !pilot && !o.replace,
    classic: o['throughput-policy']==='classic',
    hardware: o,
    lanes: {},
    responseIds: new Set(),
    text: plan.context ? fs.readFileSync(plan.context, 'utf8') : '',
    map: new Map(inv.items.map((x) => [x.id, x])),
  };
  check(digest(ctx.text) === plan.contextHash, 'Context changed.');
  // Prior accepted responses own their IDs irrespective of arrival order.
  // Index them before recovering raw replies published just before a crash.
  for (const row of j.rows.values())
    for (const role of roles) {
      for (const a of row[role]?.attempts ?? []) {
        if (!a.responseId || a.event === 'duplicate') continue;
        check(!ctx.responseIds.has(a.responseId), 'Repeated response identity.');
        ctx.responseIds.add(a.responseId);
      }
    }
  if (modern && !pilot) ctx.routine = bindRetries(ctx, o.retryLimit);
  for (const r of roles) ctx.lanes[r] = new Lane(r, policy.workers[r]);
  if (env.workingRoot) {
    check(modern && !pilot && policy.recurse,'Physical levels require a recursive paired launch.');
    const {withWorkingRoot} = await import('../finder/working.js');
    return withWorkingRoot(ctx, () => {
      const rev = j.get('filename-upgrade');
      if (rev) restoreFilename(doc, j, rev, true);
      return physicalRounds(ctx, doc, o, perGroup);
    });
  }
  let items = inv.items,
    previous = null;
  for (let round = 1; ; round++) {
    const level = inv.level + round - 1;
    ctx.level = level;
    ctx.perGroup = perGroup && round === 1;
    ctx.dir = folder(root, levelName(level));
    folder(ctx.dir, 'replies');
    folder(ctx.dir, 'votes');
    const groups = round === 1 ? plan.groups : nextGroups(items, policy, level, j);
    const marker = { level, photos: items.length, groups: groups.length };
    const mark = (state) => j.set('status', { ...marker, state,
      ...(ctx.autoCache && {cacheRecovery:ctx.manualCache?'manual':'auto'}) });
    put(path.join(ctx.dir, 'order.json'), {
      id,
      level,
      previous,
      groups: groups.map((g) => ({ ids: g.ids, roster: g.roster })),
    });
    if (!prior || level >= prior.level) mark('started');
    const pause = modern
      ? await (await import('./queues.js')).runQueues(ctx, groups, { join, keyFor })
      : await runGroups(ctx, groups);
    if (pause) {
      mark(pause);
      break;
    }
    await checkInventory(inv);
    if (pilot) {
      check(
        plan.pilot.every((i) => j.get(keyFor(level, i))?.joined),
        'Pilot has unverified groups.'
      );
      mark('pilot-complete');
      break;
    }
    // An interrupted later round must not strand us at a prior seal.
    if (modern && unresolvedAttempts(j).some(a => Number(a.key.split('-')[0]) <= level)) {
      mark('settlement-required');
      break;
    }
    if (modern) await ctx.validateOwnership();
    if (held || (ctx.perGroup && groups.some(g => g.imageHold))) {
      check(plan.groups.every((g, i) => g.imageHold ? !j.get(keyFor(level, i)) : j.get(keyFor(level, i))?.joined),
        'Unexpected gap in eligible groups.');
      mark('image-review-required');
      break;
    }
    const { hash, keep } = finish(ctx, groups, items, previous);
    const state = nextLevel(policy, round, items.length, keep.length);
    if (state !== 'next') {
      mark(state);
      break;
    }
    previous = hash;
    items = keep.map((k) => ctx.map.get(k));
  }
  return status(doc, j);
}

// Keep the v1/v2 logical-only path intact. A physical launch has one actual
// directory per round and reuses indexed votes without replaying either lane.
async function physicalRounds(ctx, doc, o, perGroup) {
  const { workingLevel } = await import('../finder/working.js');
  const { scanIntake } = await import('../finder/intake.js');
  const { runQueues } = await import('./queues.js');
  const { plan, j, id } = ctx,
    { inv, root, policy } = plan;
  let source = ctx.workingRoot,
    base = inv.items,
    previous = null,
    previousKeeps;
  ctx.originals = ctx.map;
  for (let level = inv.level; ; level++) {
    ctx.level = level;
    ctx.dir = folder(root, levelName(level));
    folder(ctx.dir, 'replies');
    folder(ctx.dir, 'votes');
    const first = level === inv.level;
    ctx.perGroup = perGroup && first;
    const original = first ? plan.groups : nextGroups(base, policy, level, j);
    put(path.join(ctx.dir, 'order.json'), {
      id,
      level,
      previous,
      groups: original.map(({ ids, roster }) => ({ ids, roster })),
    });
    const closed = fs.existsSync(path.join(ctx.dir, 'seal.json'));
    const scan = (opts) => scanIntake({ ctx: { ...ctx, map: ctx.originals }, source, items: base, ...opts });
    // The next directory's whole input is secured before its first request.
    const known = await scan({ discover: false });
    ctx.physical = await workingLevel(ctx, source, base, known, previousKeeps, closed);
    let extra = known;
    if (!closed) {
      ctx.physical.guard();
      extra = await scan({ approve: o['approve-intake'], peopleFile: o['intake-people-file'] });
      for (const x of extra.items) if (!ctx.physical.map.has(x.id)) ctx.physical.map.set(x.id, x);
    }
    for (const x of extra.items) ctx.originals.set(x.id, x);
    ctx.map = ctx.physical.map;
    ctx.pendingIntake = extra.pending;
    const groups = original.concat(extra.groups),
      items = base.concat(extra.items).map((x) => ctx.map.get(x.id));
    ctx.allowed = new Set([...groups.keys()].filter((i) => !groups[i].imageHold));
    const sizes = extra.groups.map((g) => g.ids.length);
    const mark = (state) =>
      j.set('status', {
        level,
        state,
        photos: items.length,
        groups: groups.length,
        ...(ctx.autoLevel && {levelRecovery:'auto'}),
        ...(ctx.autoCache && {cacheRecovery:ctx.manualCache?'manual':'auto'}),
        intake: {
          sizes,
          pending: extra.pending.length,
          hold: extra.hold,
          missingPeople: extra.missingPeople,
          damaged: extra.damaged,
          copying: extra.copying,
        },
      });
    if (closed) {
      for (const [i, g] of groups.entries()) {
        reconcile(ctx, keyFor(level, i));
        const row = j.get(keyFor(level, i));
        check(row?.joined && join(ctx, keyFor(level, i), g, i), 'Changed sealed decision.');
        await ctx.physical.fileGroup(i, row.joined);
      }
    } else {
      mark('started');
      let nextScan = Date.now() + 60000;
      ctx.inspectIntake = async (force = false) => {
        if (!force && (Date.now() < nextScan || ctx.stop || ctx.signal?.aborted)) return;
        ctx.physical.guard();
        const before = extra.pending.length;
        extra = await scan({});
        ctx.pendingIntake = extra.pending;
        nextScan = Date.now() + 60000;
        if (extra.pending.length !== before) mark('started');
      };
      const pause = await runQueues(ctx, groups, { join, keyFor });
      await ctx.inspectIntake(true);
      if (pause) {
        mark(pause);
        break;
      }
      if (extra.pending.length) {
        mark('intake-review-required');
        break;
      }
      if (!ctx.autoLevel && unresolvedAttempts(j).length) {
        mark('settlement-required');
        break;
      }
      if (groups.some((g) => g.imageHold)) {
        mark('image-review-required');
        break;
      }
      await checkInventory(inv);
      await ctx.validateOwnership();
    }
    const billing = ctx.autoLevel && levelBilling(ctx, groups, closed);
    if (closed && ctx.autoLevel && !billing)
      check(!readSafe(path.join(ctx.dir, 'seal.json')).billing, 'Unverified sealed level billing.');
    if (ctx.autoLevel && !billing && !closed) {
      mark('settlement-required');
      break;
    }
    previousKeeps = ctx.physical.finish(extra.pending);
    const { hash, keep } = finish(ctx, groups, items, previous, billing);
    check(keep.length === previousKeeps.size, 'Incomplete physical keep set.');
    // Physical migrations retain their existing stop rule. Fresh plans also
    // honor explicit v2 targets and the approved maximum number of rounds.
    const outcome = policy.levelRecovery
      ? nextLevel(policy, level - inv.level + 1, items.length, keep.length)
      : (!keep.length || keep.length === items.length) ? 'complete' : 'next';
    if (outcome !== 'next') {
      mark(outcome);
      break;
    }
    previous = hash;
    base = keep.map((k) => ctx.map.get(k));
    source = ctx.physical.keep;
  }
  return status(doc, j);
}
