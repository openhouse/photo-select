import fs from 'node:fs';
import path from 'node:path';
import { check, digest } from '../core/anthropic.js';
import { makeGroups, joinVotes, nextLevel, roles } from '../core/pairedPlan.js';
import { Journal, folder, put, readSafe } from './journal.js';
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

export async function status(doc, j) {
  const { plan, digest: id } = doc;
  j ??= await Journal.open(plan.root, id);
  const marker = j.get('status');
  if (!marker) return preview(plan, id);
  const { level, groups, photos } = marker;
  let filedGroups = 0;
  const votes = bins(),
    holds = [],
    readers = { luna: stats(), meta: stats() };
  for (const [key, row] of j.rows) {
    if (!key.startsWith(level + '-')) continue;
    if (row.joined) {
      filedGroups++;
      for (const b of Object.keys(votes)) votes[b] += row.joined.buckets[b].length;
    }
    for (const r of roles) {
      const s = row[r];
      if (!s) continue;
      const a = s.attempts.at(-1),
        view = readers[r];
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
          ...(s.suggestion ? { repair: s.suggestion } : {}),
        });
    }
  }
  return {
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

function finish(ctx, groups, items, previous) {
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
      repair: last.repair,
      spentMicros: g.proof?.spentMicros ?? last.micros + (last.repair ? s.attempts.at(-2).micros : 0),
    });
  }
  const all = new Set([...keep, ...aside]);
  check(
    keep.length + aside.length === items.length &&
      all.size === items.length &&
      items.every((x) => all.has(x.id)),
    'Joint votes do not partition the level.'
  );
  const luna = sealLuna({ level: ctx.level, peopleEdition: ctx.plan.inv.peopleEdition, items, groups: proofs });
  const seal = { plan: ctx.id, previous, level: ctx.level, keep, aside, votes, luna: luna.digest };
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

export async function execute(doc, cmd, o, env) {
  const { plan, digest: id } = doc,
    { policy, root, inv } = plan;
  const j = await Journal.open(root, id);
  const prior = j.get('status');
  if (prior && cmd === 'run') check(false, 'Use pair resume for an existing run.');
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
  const ctx = {
    ...env,
    plan,
    id,
    j,
    keys,
    replace: o.replace,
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
  for (const r of roles) ctx.lanes[r] = new Lane(r, policy.workers[r]);
  let items = inv.items,
    previous = null;
  for (let round = 1; ; round++) {
    const level = inv.level + round - 1;
    ctx.level = level;
    ctx.dir = folder(root, levelName(level));
    folder(ctx.dir, 'replies');
    folder(ctx.dir, 'votes');
    const groups = round === 1 ? plan.groups : makeGroups(items, policy, level);
    const marker = { level, photos: items.length, groups: groups.length };
    const mark = (state) => j.set('status', { ...marker, state });
    put(path.join(ctx.dir, 'order.json'), {
      id,
      level,
      previous,
      groups: groups.map((g) => ({ ids: g.ids, roster: g.roster })),
    });
    if (!prior || level >= prior.level) mark('started');
    const pause = await runGroups(ctx, groups);
    if (pause) {
      mark(pause);
      break;
    }
    await checkInventory(inv);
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
