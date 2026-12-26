import { frontier, readerWidth, validateRoute, googleBatchWidth, googleReadProof } from '../core/frontier.js';
import { prepareStudy, bound } from '../core/studyAdapters.js';

import { budget, check, digest, progress } from '../core/anthropic.js';
import { widthFor } from '../core/cacheAdmission.js';
import { describe, expand, trials } from '../core/studyPlan.js';

import { getStudyTransport } from '../providers/index.js';
import { read, open, seal } from './store.js';
import { opaque, dispatch, recover, total, blocksStudy } from './ledger.js';

function studyGroups(c, store, o, settings, cohort) {
  if (!c.expanded) {
    check(!o.promotion, 'Wrong edition for promotion.');
    return c.groups;
  }
  if (!o.promotion) return c.groups.slice(0, 16);
  const decision = open(store.root, o.promotion);
  check(
    decision.type === 'promotion' &&
      decision.cohort === cohort &&
      store.db.promotions?.includes(o.promotion) &&
      settings.length &&
      settings.every((s) => decision.settings.includes(digest(s))),
    'Unapproved extension setting.',
  );
  return c.groups.slice(16);
}
const byTrial = (db, t) =>
  Object.values(db.attempts).find((a) => a.repairs === t.trial) ??
  Object.values(db.attempts).find((a) => a.trial === t.trial);
function packet(root, p, t) {
  if (!p.probe) return open(root, p.groups.find((g) => g.id === t.group).packet);
  const prefix = p.nonce + ' ' + t.key + ' ' + ' blue'.repeat(p.lengths?.[t.key] ?? 543032);
  return {
    probe: true,
    files: [],
    curators: [],
    prefix,
    prompt: prefix,
    content: [{ type: 'input_text', text: 'Return OK. ' + t.group }],
  };
}
const integer = (x, max) => Number.isSafeInteger(x) && x >= 1 && x <= max;
const validName = (x) => typeof x === 'string' && /^[A-Za-z0-9_.@-]{1,100}$/.test(x) && !x.startsWith('sk-');
export function plan(store, c, cohort, o) {
  const { db, root, commit } = store;
  const { settings, probe, omissions } = expand(o.preset, o.matrix ? read(o.matrix) : null, o.geo);
  const allMatched = !!o['all-matched'],
    isolateHolds = !!o['isolate-holds'];
  check(
    !allMatched || (c.expanded && c.replay && c.groups.length === 50 && !probe && !o.promotion),
    'Full comparison requires the verified 50 groups without a promotion filter.',
  );
  check(
    !isolateHolds || (!probe && c.expanded && c.replay && frontier(settings[0]?.provider)),
    'Isolation requires a verified frontier study.',
  );
  const groups = allMatched
    ? c.groups
    : probe
      ? [1, 2, 3, 4].map((i) => ({ id: 'probe' + i }))
      : studyGroups(c, store, o, settings, cohort);
  const account = o.account || 'unassigned',
    workers = Number(o.workers || 4);
  check(integer(workers, 50) && validName(account), 'Invalid workers or account.');
  const cap = budget(o['budget-usd']),
    limit = Number(o['request-limit'] ?? db.limit ?? (probe ? 96 : groups.length * Math.max(1, settings.length)));
  check(integer(limit, 1000000), 'Invalid request limit.');
  check(!probe || (!o['allow-cold'] && workers >= 2), 'Cache probes require two workers and staged reads.');
  const nonce = probe ? opaque() : undefined;
  const all = settings.flatMap((s) => trials(nonce || cohort, s, groups));
  const pending = all.filter((t) => !byTrial(db, t));
  const googlePrefix = o['split-google-prefix'] ? 'split-v1' : undefined;
  check(!googlePrefix || settings[0]?.provider === 'google', 'Prefix splitting is Google-only.');
  const wires = {};
  for (const t of pending) {
    if (!probe && !c.replay) break;
    const s = settings.find((x) => digest(x) === t.key);

    wires[t.trial] = digest(prepareStudy(packet(root, { groups, nonce, probe }, t), s, googlePrefix));
  }
  const scope = { provider: settings[0]?.provider, allMatched, isolateHolds };
  const blocked =
    (settings.some((s) => frontier(s.provider)) && omissions.length
      ? 'Resolve omitted settings before sending.'
      : null) ||
    settings.find((s) => s.hold)?.hold ||
    (!probe && !c.replay
      ? 'Missing historical packets'
      : account === 'unassigned'
        ? 'Supply --account'
        : !settings.length
          ? 'No supported settings'
          : Object.values(db.attempts).some((a) => blocksStudy(a, scope))
            ? 'Reconcile prior receipts'
            : null);
  const provider = settings[0]?.provider;
  if (probe)
    check(
      settings.every((s) => s.provider === 'anthropic'),
      'Unsupported cache probe provider.',
    );
  const destination =
    settings[0]?.endpoint ||
    { anthropic: 'api.anthropic.com', openai: 'api.openai.com', xiaomi: 'api.xiaomimimo.com' }[provider];
  const p = {
    type: 'study',
    ...(googlePrefix ? { googlePrefix } : {}),
    ...(provider === 'google' && workers >= 2 && !o['allow-cold'] ? { googleBatch: 'paired-v1' } : {}),
    allMatched,
    isolateHolds,
    ...(o.promotion ? { promotion: o.promotion } : {}),
    provider,
    destination,
    cohort,
    account,
    workers,
    settings,
    groups,
    probe,
    nonce,
    omissions,
    wires,
    blocked,
    pending,
    omittedTrials: all.length - pending.length,
    cap,
    limit,
    countLimit: pending.length + (probe ? settings.length * 6 : settings.length),
    remaining: cap - total(db),
    cold: !!o['allow-cold'],
    created: Date.now(),
  };
  const id = seal(root, p);
  db.plans[id] = { stage: 'plan' };
  for (const s of settings) if (!probe) db.settings[digest(s)] = s;
  commit();
  return describe(id, p);
}
function authorize(p, id, o, count) {
  check(
    !p.blocked &&
      p.pending.length &&
      o.account === p.account &&
      validName(o.operator) &&
      o[count ? 'approve-count' : 'approve'] === id,
    'Review plan, operator, account and approval digest.',
  );
  check(
    count || !p.settings.some((s) => s.transport === 'batch') || o['allow-batch-retention'],
    'Batch retention requires explicit acceptance.',
  );
  return {
    operator: o.operator,
    account: p.account,
    digest: id,
    at: Date.now(),
    repair: !!o['allow-repair'],
    batchRetention: !!o['allow-batch-retention'],
  };
}
export async function count(store, id, p, o, env) {
  const { root, db, commit } = store;
  const approval = authorize(p, id, o, true);
  check(
    !p.counted &&
      db.plans[id]?.stage === 'plan' &&
      !db.counts[id] &&
      (p.provider !== 'anthropic' || !process.env.PHOTO_SELECT_DISABLE_ANTHROPIC),
    'Counting disabled, already attempted or invalid plan.',
  );
  if (frontier(p.provider)) for (const s of p.settings) validateRoute(s, p.destination);
  const reuse = o['reuse-counts'];
  let prior;
  if (reuse !== undefined) {
    check(p.provider === 'google' && db.plans[reuse]?.stage === 'counted', 'Expected a prior Google count.');
    prior = open(root, reuse);
    check(
      prior.counted &&
        prior.provider === p.provider &&
        prior.destination === p.destination &&
        prior.account === p.account &&
        prior.cohort === p.cohort &&
        db.counts[prior.parent]?.child === reuse &&
        p.pending.every(
          (t) =>
            prior.wires[t.trial] === p.wires[t.trial] &&
            Number.isSafeInteger(prior.estimates[t.trial]) &&
            prior.estimates[t.trial] > 0,
        ),
      'Stored count account, cohort or payload mismatch.',
    );
  }
  const api = prior ? null : await getStudyTransport(p.provider, env);
  const entry = (db.counts[id] = { approval, calls: 0 });
  commit();
  async function estimate(body) {
    check(entry.calls < p.countLimit, 'Counting allowance exhausted.');
    entry.calls++;
    commit();
    return api.count(body);
  }
  const next = {
    ...p,
    parent: id,
    counted: true,
    ...(prior ? { countedFrom: reuse } : {}),
    lengths: {},
    prefixes: {},
    estimates: {},
    wires: {},
    approval,
  };
  for (const s of p.settings) {
    const key = digest(s);
    for (const t of p.pending.filter((x) => x.key === key)) {
      let g = packet(root, next, t),
        body = prepareStudy(g, s, p.googlePrefix);
      check((p.probe && next.lengths[key]) || digest(body) === p.wires[t.trial], 'Wire changed before count.');
      if (g.prefix && !next.prefixes[key] && p.provider === 'anthropic') {
        for (let i = 0; i < 6; i++) {
          const size = await estimate({
            ...body,
            messages: [{ role: 'user', content: 'OK' }],
            system: [body.system[0]],
          });
          next.prefixes[key] = { size, prefix: digest(g.prefix) };
          if (!p.probe || Math.abs(size - 543032) <= 2) break;
          check(i < 5, 'Generated prefix could not reach target.');
          next.lengths[key] = (next.lengths[key] ?? 543032) + 543032 - size;
          g = packet(root, next, t);
          body = prepareStudy(g, s, p.googlePrefix);
        }
      }
      check(
        !next.prefixes[key] || next.prefixes[key].prefix === digest(g.prefix),
        'Prefix changed within setting.',
      );
      next.estimates[t.trial] = prior ? prior.estimates[t.trial] : await estimate(body);
      if (
        g.prefix &&
        !next.prefixes[key] &&
        (frontier(p.provider) || p.provider === 'xiaomi' || body.prompt_cache_key)
      ) {
        next.prefixes[key] = {
          size: Math.ceil(g.prefix.length / 4),
          prefix: digest(g.prefix),
          estimated: true,
        };
      }
      next.wires[t.trial] = digest(body);
    }
  }
  const child = seal(root, next);
  db.plans[child] = { stage: 'counted', parent: id };
  entry.child = child;
  commit();
  return { ...describe(child, next), counts: next.estimates, prefixes: next.prefixes };
}
export async function execute(store, id, p, o, env, resume) {
  const { db, root, commit } = store;
  check(p.counted && db.plans[id]?.stage === 'counted', 'An approved counted plan is required.');
  const collect = resume && !o.continue;
  let run = db.runs[id];
  if (!collect) {
    if (frontier(p.provider)) for (const s of p.settings) validateRoute(s, p.destination);
    const approval = authorize(p, id, o, false);
    check(p.provider && p.pending.length && (!run || !run.stop), 'Stopped plan. Collect existing jobs only.');
    check(
      Boolean(run) === resume && (!db.accounts?.[p.provider] || db.accounts[p.provider] === p.account),
      'Check account or use explicit resume.',
    );
    check(
      !db.cap || (p.cap === db.cap && p.limit === db.limit) || o['revise-limits'],
      'A revised cumulative allowance requires --revise-limits.',
    );
    db.cap = p.cap;
    db.limit = p.limit;
    (db.accounts ??= {})[p.provider] = p.account;
    if (!p.probe) db.reference ??= digest(p.settings[0]);
    run = db.runs[id] ??= { id, approvals: [] };
    run.approvals.push(approval);
    commit();
  }
  check(run && !(!collect && run.stop), 'Unknown or stopped run.');
  if (o.cancel) {
    run.stop = true;
    commit();
  }
  const api = await getStudyTransport(p.provider, env);
  const stop = () => {
    run.stop = true;
    commit();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    series: for (const s of p.settings) {
      const key = digest(s),
        groupTrials = p.pending.filter((t) => t.key === key);
      const current = (t) => byTrial(db, t);
      const previous = groupTrials.filter((t) => current(t)?.run === id && current(t).state !== 'ok');
      if (previous.length)
        await recover(
          store,
          api,
          previous.map((t) => ({ id: current(t).id, packet: packet(root, p, t) })),
          o.cancel,
        );
      if (collect || run.stop) continue;
      if (s.transport === 'batch' && previous.some((t) => current(t)?.state === 'accepted')) continue;
      if (o['allow-repair']) {
        for (const t of groupTrials) {
          const a = current(t);
          if (a?.state !== 'parse' || a.repairs || a.run !== id) continue;
          const g = packet(root, p, t),
            body = prepareStudy(g, s, p.googlePrefix);
          check(digest(body) === a.wire && a.wire === p.wires[t.trial], 'Repair input drift.');
          await dispatch(store, api, p, run, [
            { id: opaque(), s, body, packet: g, trial: digest([t.trial, 'repair']), repairs: t.trial },
          ]);
        }
      }
      const remaining = groupTrials.filter((t) => !current(t));
      const prior = () => groupTrials.map(current).filter(Boolean);
      while (remaining.length && !run.stop) {
        if (
          Object.values(db.attempts).some(
            (a) => a.run === id && ['accepted', 'intent', 'ambiguous', 'missing', 'unpriced'].includes(a.state),
          )
        )
          break;
        if (frontier(p.provider) && Object.values(db.attempts).some((a) => blocksStudy(a, p))) break series;
        const history = prior();
        if (history.some((a) => blocksStudy(a, p))) break;
        const proof = p.prefixes[key]?.size;
        let n = p.workers;
        if (frontier(p.provider) && !p.cold) {
          const paired = p.provider === 'google' && p.googleBatch === 'paired-v1' && proof;
          n = paired ? googleBatchWidth(history, p.isolateHolds) : readerWidth(history);
          if (!n) {
            (run.cacheHolds ??= {})[key] = 'Measured cache reuse below 95%';
            commit();
            break series;
          }
        } else if (proof && groupTrials.length >= 3 && !p.cold) {
          n = progress(
            history.map((a) => a.usage),
            proof,
          );
          if (history.length && Date.now() - history.at(-1).ended >= (p.provider === 'openai' ? 1800000 : 3600000))
            n = 0;
          if (!n) {
            (run.cacheHolds ??= {})[key] = 'Read proof failed or expired';
            commit();
            break;
          }
        }
        const width = widthFor(
          n,
          p.workers,
          Math.min(remaining.length, p.limit - Object.keys(db.attempts).length),
          p.cap - total(db),
          bound(s),
        );
        if (width < 1) {
          run.budgetHold = true;
          commit();
          break;
        }
        if (
          ((p.probe && remaining.length === 2) ||
            (p.googleBatch === 'paired-v1' && proof && remaining.length >= 2)) &&
          width < 2
        ) {
          run.budgetHold = true;
          commit();
          break;
        }
        const items = remaining.splice(0, width).map((t) => {
          const g = packet(root, p, t),
            body = prepareStudy(g, s, p.googlePrefix);
          check(digest(body) === p.wires[t.trial], 'Counted payload changed.');
          return {
            id: opaque(),
            trial: t.trial,
            s,
            body,
            packet: g,
            estimate: proof,
            count: p.estimates[t.trial],
            prefix: p.prefixes[key]?.prefix,
          };
        });
        await dispatch(store, api, p, run, items);
        if (p.googleBatch === 'paired-v1' && proof && googleReadProof(prior()) === 'miss') {
          (run.cacheHolds ??= {})[key] = 'Measured cache reuse below 95%';
        }
        for (const r of items) {
          const a = db.attempts[r.id];
          if (proof && p.provider !== 'google') a.coverage = a.usage?.cache_read_input_tokens / proof;
        }
        commit();
      }
    }
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
  const work = p.pending.map((t) => byTrial(db, t)).filter(Boolean);
  return {
    id,
    complete: work.filter((a) => a.state === 'ok').length,
    held: work.filter((a) => a.state !== 'ok').length,
    unsent: p.pending.length - work.length,
    cacheHolds: run.cacheHolds,
    budgetHold: run.budgetHold,
    stopped: run.stop,
    spentOrReservedUSD: total(db) / 1e10,
  };
}
