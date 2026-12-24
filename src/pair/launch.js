// A plan is local evidence. Taking ownership, testing a bounded subset, accepting
// observed results, and sending the remaining work are four separate actions.
import fs from 'node:fs';
import path from 'node:path';
import { check, digest } from '../core/anthropic.js';
import { roles } from '../core/pairedPlan.js';
import { checkReview, fits } from '../core/pairPolicy.js';
import { Journal, readSafe, exclusive } from './journal.js';
import { checkInventory } from './inputs.js';
import { checkOwner, claimOwner, releaseOwner, settleOwner, unresolvedAttempts } from './ownership.js';
import { checkPlan, handoff, loadPlan, preview } from './plan.js';
import { execute } from './runner.js';
import { readWire } from './wire.js';

const terms = ['accept-private-inputs', 'accept-retention', 'allow-cold', 'allow-repair'];
const hold = (next, extra = {}) => ({ ...extra, state: 'HOLD', next });
const shell = (x) => "'" + x.replaceAll("'", "'\\''") + "'";

function credentials(doc, env) {
  const keys = { luna: env.key ?? process.env.OPENAI_API_KEY, meta: env.key ?? process.env.META_API_KEY };
  check(
    roles.every((r) => keys[r]?.trim()),
    'Set both credentials privately. No account was contacted.'
  );
  return digest([doc.digest, roles.map((r) => [r, digest(keys[r])])]);
}

function freeSpace(plan) {
  const s = fs.statfsSync(plan.root, { bigint: true });
  check(s.bavail * s.bsize >= BigInt(plan.policy.reserveBytes), 'Free disk space below the approved floor.');
}

function validRates(plan) {
  for (const r of roles) {
    const p = plan.policy.profile[r];
    check(Date.now() <= Date.parse(p.tariffDate) + 90 * 86400000, 'Review expired pricing.');
  }
}

async function checkSources(doc) {
  const { plan } = doc;
  checkPlan(plan);
  await checkInventory(plan.inv);
  if (plan.basis === 'catch-up') {
    const { verifyLegacy } = await import('./legacy.js');
    await verifyLegacy(plan.inv, plan.report);
  }
}

function readPilot(doc, j, bind) {
  const { plan: p } = doc,
    dir = path.join(p.root, 'level-001');
  let verifiedProbe = false;
  const seen = new Set(),
    outcomes = [],
    calls = { luna: 0, meta: 0 },
    cost = { luna: 0, meta: 0 };
  for (const i of p.pilot) {
    const row = j.get('1-' + i);
    check(row?.joined, 'Reconcile and finish every pilot group.');
    const g = p.groups[i],
      vote = readSafe(path.join(dir, 'votes', i + '.json'));
    check(
      vote.plan === doc.digest && vote.index === i && digest(vote) === digest(row.joined),
      'Pilot vote changed.'
    );
    for (const [index, r] of roles.entries()) {
      const s = row[r],
        a = s.attempts.at(-1);
      check(
        s.receipt &&
          s.receipt.hash === a.hash &&
          digest(s.receipt) === digest(vote[r]) &&
          s.receipt.requestHash === g.hashes[index] &&
          s.wire.requestHash === g.hashes[index],
        'Unverified pilot identity.'
      );
      for (const t of s.attempts) {
        if (!t.rawHash)
          check(!fs.existsSync(path.join(dir, 'replies', t.hash + '.json')), 'Reconcile the late pilot reply.');
        if (t.rawHash) {
          const raw = readSafe(path.join(dir, 'replies', t.hash + '.json'));
          check(digest(raw) === t.rawHash, 'Pilot evidence changed.');
          if (!s.adopted) {
            check(
              t.phase === 'cold' || (t.phase === 'seed' ? t.seedRatio : t.cacheRatio) >= 0.95,
              'Pilot failed cache admission.'
            );
            if (r === 'luna' && t.phase === 'probe') verifiedProbe = true;
            cost[r] += t.micros;
          }
          if (t === a) {
            check(!seen.has(t.responseId) && digest([r, raw.id]) === t.responseId, 'Pilot identity conflict.');
            seen.add(t.responseId);
            const observed = readWire(s.wire, raw);
            check(
              digest(observed.decisions) === digest(s.decisions) && observed.costMicros === t.micros,
              'Pilot votes or cost changed.'
            );
          }
        }
      }
      if (s.adopted) continue;
      calls[r]++;
    }
    outcomes.push(digest(row));
  }
  check(
    calls.meta > 0 && (calls.luna > 0 || (p.groups.every((g) => g.proof) && !p.policy.recurse)),
    'A fresh live test for both required routes is missing.'
  );
  check(
    !p.cached || calls.luna < 2 || verifiedProbe,
    'Perform the seed and a verified probe in the same pilot session.'
  );
  const reviewDigest = digest(['review-v2', doc.digest, bind, outcomes, j.used, j.get('settlements') ?? null]);
  const remaining = {};
  for (const r of roles) {
    const count = p.groups.length - (r === 'luna' ? p.groups.filter((g) => g.proof).length : 0) - calls[r];
    remaining[r] = {
      requests: count,
      estimatedUsd: calls[r] ? Number(((count * cost[r]) / calls[r] / 1e6).toFixed(6)) : null,
      repairBoundUsd: (count * 2 * p.policy.profile[r].reserveMicros) / 1e6,
    };
  }
  return { reviewDigest, observed: calls, remaining };
}

function canContinue(doc, j, review) {
  const remaining = { ...review.remaining };
  const { caps: limits } = doc.plan.policy;
  let pending = 0,
    committed = 0,
    cold = 0,
    headroom = 0;
  const short = 'Insufficient request allowance to complete Level 1 and reserve the last repair.';
  let warning = false;
  for (const r of roles) {
    const { requests: n, repairBoundUsd } = remaining[r],
      cost = Math.round(repairBoundUsd * 1e6);
    const allowance = limits[r].requests - j.used[r].requests;
    const amount = limits[r].micros - j.used[r].micros;
    pending += n;
    if (n > 0) headroom++;
    committed += j.used[r].requests;
    cold += cost + j.used[r].micros;
    if (n + (n > 0 ? 1 : 0) > allowance) return short;
    if (cost > amount || 2 * n > allowance) warning = true;
  }
  if (committed + pending + headroom > limits.total.requests) return short;
  review.warning =
    warning || cold > limits.total.micros || committed + 2 * pending > limits.total.requests
      ? 'Caps may pause Level 1 if cache misses or repairs consume the remaining allowance. Later levels share the same caps.'
      : 'First level fits at pinned rates including parse repairs. Future levels depend on retention and remaining limits.';
  const { plan: p } = doc,
    done = new Set(p.pilot),
    { caps } = p.policy;
  const newOnly = new Set();
  for (const [i, g] of p.groups.entries()) {
    if (done.has(i)) continue;
    newOnly.add(!!g.proof);
  }
  for (const proof of newOnly)
    if (!fits({ proof }, p.policy, caps, j.used))
      return 'Insufficient remaining capacity even for one more group including repair.';
}

function receipt(doc, j, bind, review) {
  const accepted = j.get('acceptance');
  if (!accepted) return null;
  const proof = checkReview(accepted.review, review.reviewDigest, doc.plan.policy.editorial);
  const launchDigest = digest(['go-v2', doc.digest, bind, review.reviewDigest, proof]);
  check(launchDigest === accepted.launchDigest, 'Acceptance no longer matches this plan.');
  return launchDigest;
}

function boundApproval(o, cmd) {
  check(
    terms.every((k) => o[k]) && (cmd === 'pilot' || o['confirm-editorial-review']),
    'Review private transfers, retention, rates, repairs and editorial evidence.'
  );
  check(!o.replace || /^[0-9a-f]{64}$/.test(o.replace), 'Use the exact held attempt from status.');
}

async function operate(doc, j, cmd, o, env) {
  const { plan: p, digest: id } = doc;
  if (cmd === 'release') {
    check(o.approve === id, 'Release requires the original plan digest.');
    check(
      o['acknowledge-prior-spend'] || roles.every((r) => j.used[r].requests === 0),
      'Paid work may repeat after release. Acknowledge prior spend.'
    );
    return releaseOwner(doc, j, o.settlement);
  }
  await checkSources(doc);
  if (cmd === 'takeover') {
    check(o.approve === id, 'Review the takeover digest.');
    check(
      !p.report?.replacementGroups || o['accept-replacements'],
      'Review and explicitly authorize the listed replacement groups.'
    );
    const result = claimOwner(doc);
    if (!j.get('owner'))
      j.set('owner', { id, generation: p.generation, replacements: p.report?.replacementGroups ?? 0 });
    return result;
  }
  const validateOwnership = () => {
    checkOwner(p.inv.dir, doc);
    freeSpace(p);
    validRates(p);
  };
  validateOwnership();
  check(j.get('owner')?.generation === p.generation, 'Finish taking exclusive ownership.');
  if (cmd === 'settle') {
    check(o.approve === id && o.settlement, 'Settlement requires the plan digest and private evidence.');
    return settleOwner(doc, j, o.settlement);
  }
  const locked = { ...env, validateOwnership };
  const account = credentials(doc, env);
  if (j.get('account')) check(j.get('account').binding === account, 'Provider credentials changed.');
  const binding = digest([account, env.fetcher ? 'simulated' : 'live']);
  const pilotDigest = digest(['pilot-v2', id, p.pilot, p.policy.pilot, binding]);
  if (j.get('pilot')) check(j.get('pilot').digest === pilotDigest, 'Pilot or transport changed.');
  const launch = j.get('launch');
  if (launch) {
    if (cmd === 'ready') return hold('Full run already started. Inspect status and resume only if necessary.');
    check(
      cmd === 'resume' && o.approve === launch.digest && launch.digest === j.get('acceptance')?.launchDigest,
      'Use resume with the approved launch digest.'
    );
    boundApproval(o, cmd);
    return execute(doc, cmd, o, locked, j);
  }
  const planInfo = { ...preview(p, id), pilotDigest, cumulative: j.used };
  if (j.get('status')?.state !== 'pilot-complete') {
    if (cmd === 'ready') {
      const prior = j.get('status');
      const stalled = prior && !['paused', 'started'].includes(prior.state);
      return {
        ...planInfo,
        state: stalled ? 'HOLD' : 'PILOT_ONLY',
        next: stalled
          ? 'Inspect status and reconcile pilot holds.'
          : 'Approve only the specified pilot subset and ceilings.',
      };
    }
    check(cmd === 'pilot' && o.approve === pilotDigest, 'A separately authorized, bounded pilot is required.');
    boundApproval(o, cmd);
    if (!j.get('pilot')) j.set('pilot', { digest: pilotDigest });
    return execute(doc, cmd, o, locked, j);
  }
  check(
    !unresolvedAttempts(j).length,
    'Settle all unconfirmed pilot charges with pair settle before approval.'
  );
  const review = readPilot(doc, j, binding);
  const blocked = canContinue(doc, j, review);
  if (blocked && cmd === 'ready') return hold(blocked, { ...planInfo, ...review });
  check(!blocked, blocked);
  if (cmd === 'approve') {
    boundApproval(o, cmd);
    check(
      !j.get('acceptance') && o.approve === review.reviewDigest && o.review,
      'Use the pilot review digest and a private review file.'
    );
    const record = readSafe(o.review);
    const proof = checkReview(record, review.reviewDigest, p.policy.editorial);
    const launchDigest = digest(['go-v2', id, binding, review.reviewDigest, proof]);
    j.set('acceptance', { review: record, launchDigest });
    return { state: 'accepted', launchDigest };
  }
  const launchDigest = receipt(doc, j, binding, review);
  if (cmd === 'ready') {
    if (!launchDigest)
      return {
        ...planInfo,
        ...review,
        ...hold('Review the pilot, cost and blind editorial evidence before approval.'),
      };
    const command =
      './photo-select-here.sh pair run --workspace ' +
      shell(p.root) +
      ' --approve ' +
      launchDigest +
      ' --accept-private-inputs --accept-retention --allow-cold --allow-repair --confirm-editorial-review';
    return {
      ...planInfo,
      ...review,
      state: 'READY',
      launchDigest,
      command,
      next: 'Start the reviewed run once. Use resume after an interruption.',
    };
  }
  check(
    cmd === 'run' && launchDigest && o.approve === launchDigest,
    'Full run requires a current approved launch digest.'
  );
  boundApproval(o, cmd);
  j.set('launch', { digest: launchDigest });
  return execute(doc, cmd, o, locked, j);
}

export async function v2Command(doc, cmd, o, env) {
  const { root, inv } = doc.plan;
  try {
    return await exclusive(root, () =>
      handoff(
        inv,
        async () => {
          check(loadPlan(root).digest === doc.digest, 'Plan changed before lock.');
          const journal = await Journal.open(root, doc.digest);
          return operate(doc, journal, cmd, o, env);
        },
        doc,
        cmd === 'takeover' || cmd === 'release'
      )
    );
  } catch (e) {
    if (cmd === 'ready')
      return hold(
        e.safe || e.code === 'PAIR_INPUT_HELD'
          ? e.message
          : 'Verify the source, private evidence, handoff and journal.'
      );
    throw e;
  }
}
