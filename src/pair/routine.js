// One durable allowance for a whole launch. Reserving the successor consumes
// the allowance in the same journal write that reserves its maximum charge.
import fs from 'node:fs';
import path from 'node:path';
import { check, digest } from '../core/anthropic.js';
import { reserve, roles } from '../core/pairedPlan.js';
import { PAIR_PROFILE } from '../core/pairWire.js';
import { ballotWire } from '../core/pairLabels.js';
import { eligibleLabel, corroborate, flexRefusal } from './levelRecovery.js';
import { localBallot, retryableBallot } from './localBallot.js';
import { readSafe } from './journal.js';

function effectiveRetryPolicy(j) {
  const prior = j.get('retry-policy');
  const overnight = j.get('overnight-upgrade');
  const independent = j.get('independent-upgrade');
  if (!overnight) {
    check(!independent, 'Missing predecessor retry grant.');
    return prior;
  }
  const next = overnight.retryPolicy;
  check(overnight.overnightRecovery === true && prior && next &&
    next.launch === prior.launch && next.plan === prior.plan &&
    next.limit === prior.limit * 2, 'Review the overnight retry grant.');
  if (!independent) return next;
  const current = independent.retryPolicy;
  const boost = j.get('boost-upgrade');
  check(independent.independentRecovery === true && boost?.boostRecovery === true &&
    independent.predecessor === digest(boost) && digest(boost.retryPolicy) === digest(next) &&
    current?.launch === next.launch && current.plan === next.plan &&
    current.limit === next.limit * 2, 'Review the independent reader retry grant.');
  return current;
}

export function retryStatus(j) {
  const limit = effectiveRetryPolicy(j)?.limit ?? 0;
  let used = 0;
  for (const [key, row] of j.rows) {
    if (!/^\d+-\d+$/.test(key)) continue;
    for (const r of roles)
      if (row[r]?.routineFor) {
        const s = row[r];
        check(
          !s.adopted &&
            s.routineFor === s.attempts[0]?.hash &&
            (s.attempts.length > 1 || (s.left === 1 && !s.receipt && !s.held) ||
              (s.lateRecovered && !s.left && !s.held && s.receipt?.hash === s.routineFor)),
          'Incomplete retry reservation.'
        );
        const extra = s.flexRetries ?? 0;
        check(Number.isSafeInteger(extra) && extra >= 0 && (!extra || (r === 'luna' &&
          s.attempts.length + s.left >= 2 + extra &&
          s.attempts.slice(0, 1 + extra).every(flexRefusal))), 'Invalid Flex reservations.');
        used += 1 + extra;
        if (s.reviewedReplacement) {
          const permission = j.get('ballot-upgrade')?.ballots?.find(e => e.k === key && e.r === r);
          check(!extra && permission?.action === 'replace' && permission.request === s.wire.requestHash &&
            s.replacementFor === permission.attempt && s.attempts[1]?.hash === permission.attempt &&
            ((s.attempts.length === 2 && s.left === 1 && !s.receipt && !s.held) ||
              (s.attempts.length === 3 && s.left === 0 && s.attempts[2].hash === permission.expected)),
            'Check the one-time reader reservation.');
          used++;
        }
      }
  }
  check(Number.isSafeInteger(limit) && limit >= used, 'Review the paired retry limit.');
  return { limit, used };
}

export function bindRetries(ctx, requested) {
  const { j, plan } = ctx;
  const launch = j.get('launch')?.digest;
  const prior = effectiveRetryPolicy(j);
  const budget = retryStatus(j);
  if (requested !== undefined || prior) {
    const limit = requested ?? budget.limit;
    check(
      launch && Number.isSafeInteger(limit) && limit > 0 && limit <= plan.policy.caps.total.requests,
      'Retry limit must fit the approved request ceiling.'
    );
    const policy = { plan: ctx.id, launch, limit };
    if (prior) check(digest(prior) === digest(policy), 'Cannot change a pinned retry limit.');
    else j.set('retry-policy', policy);
    budget.limit = limit;
  }
  return budget;
}

const filename = (ctx, hash) => path.join(ctx.dir, 'replies', hash + '.json');

export function checkPredecessor(ctx, s) {
  if (!s.routineFor || s.attempts.length !== (s.reviewedReplacement ? 2 : 1 + (s.flexRetries ?? 0))) return;
  for (const a of s.attempts) {
    const file = filename(ctx, a.hash);
    check(a.rawHash ? digest(readSafe(file)) === a.rawHash : !fs.lstatSync(file, { throwIfNoEntry: false }),
      'Changed or late response before retry. Reconcile before sending.');
  }
}

export function repeatFlex(s, r) {
  return !s.reviewedReplacement && r === 'luna' && s.held === 'HTTP_429' && s.attempts.length > 0 &&
    s.attempts.every(flexRefusal) && (s.attempts.length === 1
      ? !s.routineFor && !s.replacementFor
      : s.routineFor === s.attempts[0].hash && s.replacementFor === s.attempts.at(-2).hash &&
        s.attempts.length === 2 + (s.flexRetries ?? 0));
}

// Old 408 and server error records contain a definite status. Older untyped
// socket failures can include TLS or local faults and stay on hold.
export function missingAttempt(a) {
  if (!a || a.rawHash || a.responseId || a.micros != null) return false;
  const server = /^HTTP_(408|5\d\d)$/.test(a.event);
  if (a.retryAt === undefined) return server;
  return (
    (server || a.event === 'uncertain' || a.event === 'HTTP_429') &&
    Number.isSafeInteger(a.retryAt) &&
    a.retryAt >= 0
  );
}

// Called after the whole lane's evidence has been checked. Returns true
// only when an additional slot was actually reserved for this exact reader.
export function recoverReader(ctx, key, g, r) {
  const { j, routine } = ctx;
  const row = j.get(key),
    s = row?.[r];
  if (!routine || !s?.held || s.adopted || row.joined || ctx.replace) return false;
  const a = s.attempts.at(-1),
    w = s.wire;
  if (!a || ctx.recoveryAttempts?.has(a.hash)) return false;
  const invalid = s.held === 'invalid' && a.rawHash && a.micros > 0;
  const flex = repeatFlex(s, r);
  if (!flex && !invalid && !missingAttempt(a)) return false;
  check(
    !s.left &&
      !s.receipt &&
      !s.decisions &&
      s.held === a.event &&
      w.role === r &&
      !w.nativeReceipt &&
      s.reserve === PAIR_PROFILE[r].reserveMicros &&
      w.reserveMicros === s.reserve &&
      digest(w.files.map(digest)) === digest(g.ids) &&
      digest(w.filenameHashes) === digest(g.ids) &&
      digest(w.roster) === digest(g.roster) &&
      (!g.hashes || g.hashes[roles.indexOf(r)] === w.requestHash) &&
      a.hash === digest([ctx.id, key, r, w.requestHash, s.attempts.length - 1]),
    'Unbound held request.'
  );

  if (invalid) {
    const raw = readSafe(filename(ctx, a.hash));
    check(digest(raw) === a.rawHash && a.responseId === digest([r, raw.id]), 'Changed response evidence.');
    const answer = localBallot(ctx, w, raw) ?? corroborate(ctx, key, r, s);
    if (answer) {
      check(answer.costMicros === a.micros, 'Changed original charge.');
      const { held, ...rest } = s;
      const receipt = {
        hash: a.hash,
        rawHash: a.rawHash,
        requestHash: w.requestHash,
        recovery: answer.warning,
        local: true,
      };
      if (answer.correction) Object.assign(receipt, { correction:answer.correction, proof:answer.proof });
      if (answer.restoredFilename) receipt.restored = true;
      j.set(key, { ...row, [r]: { ...rest, receipt, decisions: answer.decisions } });
      return false;
    }
    if (!retryableBallot(ballotWire(w), raw) && !eligibleLabel(ctx,w,raw)) return false;
  }
  if (
    s.reviewedReplacement ||
    ctx.stop ||
    ctx.signal?.aborted ||
    routine.used >= routine.limit ||
    (!flex && (s.attempts.length !== 1 || s.replacementFor || s.routineFor)) ||
    a.repair
  )
    return false;
  if (!reserve(j.used, ctx.plan.policy.caps, { [r]: s.reserve }, false)) return false;
  const successor = {
    wire: w,
    reserve: s.reserve,
    left: 1,
    attempts: s.attempts,
    routineFor: s.routineFor ?? a.hash,
    ...(flex && s.attempts.length > 1 && { flexRetries: s.attempts.length - 1 }),
    replacementFor: a.hash,
  };
  checkPredecessor(ctx, successor);
  j.set(key, { ...row, [r]: successor });
  routine.used++;
  return true;
}
