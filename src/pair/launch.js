// A plan is local evidence. Taking ownership, testing a bounded subset, accepting
// observed results, and sending the remaining work are four separate actions.
import fs from 'node:fs';
import path from 'node:path';
import { check, digest } from '../core/anthropic.js';
import { roles } from '../core/pairedPlan.js';
import { checkReview, fits, MAX_PAIR_WORKERS } from '../core/pairPolicy.js';
import { Journal, put, readSafe, exclusive } from './journal.js';
import { checkInventory } from './inputs.js';
import { checkOwner, claimOwner, releaseOwner, settleOwner, unresolvedAttempts } from './ownership.js';
import { checkPlan, handoff, loadPlan, preview, buildGroup, verifyLuna, runtimeDigest, implementation, positive } from './plan.js';
import { execute } from './runner.js';
import { restoreChecks } from './groupCheck.js';
import { restoreFilename } from './filename.js';
import { restoreReviewCopy } from './reviewCopy.js';
import { scanBinding, scanGroups, scanSummary } from './decodeScan.js';
import {
  checkUpgrade, previousRuntime, speakerRepairs, serviceUpgrade, installServiceUpgrade,
  workingBinding, workingUpgrade, installWorkingUpgrade, recoveryUpgrade, installRecoveryUpgrade,
} from './speakerUpgrade.js';
import { readReceipt } from '../core/pairReceipt.js';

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

async function checkSources(doc, scan) {
  const { plan } = doc;
  checkPlan(plan, scan);
  await checkInventory(plan.inv);
  if (plan.basis === 'catch-up') {
    const { verifyLegacy } = await import('./legacy.js');
    await verifyLegacy(plan.inv, plan.report, plan.supplement);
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
            const observed = readReceipt(s.wire, raw, s.receipt);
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
    calls.meta > 0 && (calls.luna > 0 || (p.groups.every((g) => g.proof || g.candidate) && !p.policy.recurse)),
    'A fresh live test for both required routes is missing.'
  );
  check(
    !p.cached || calls.luna < 2 || verifiedProbe,
    'Perform the seed and a verified probe in the same pilot session.'
  );
  const reviewDigest = digest(['review-v2', doc.digest, bind, outcomes, j.used, j.get('settlements') ?? null]);
  const remaining = {};
  for (const r of roles) {
    const count = p.groups.filter(g => !g.imageHold && (r !== 'luna' || (!g.proof && !g.candidate))).length - calls[r];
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
    if (done.has(i) || g.imageHold) continue;
    newOnly.add(!!g.proof);
  }
  for (const proof of newOnly)
    if (!fits({ proof }, p.policy, caps, j.used))
      return 'Insufficient remaining capacity even for one more group including repair.';
}

// Direct owner authority is distinct from a passing blind comparison. Keep
// the original scan, pilot, editorial criteria and previous journal entries intact.
const previousScanner = 'bd9ea3530867f35befb7d08a70a0b03ce66c5b86c79d516ebda93c9b194fb0ac';

function ownerRecord(doc, j, reviewDigest, runtime = runtimeDigest()) {
  const v = j.get('verification');
  check(v?.mode === 'per-group' && v.scan?.plan === doc.digest && /^[a-f0-9]{64}$/.test(reviewDigest),
    'Owner approval requires the verified per-group plan.');
  return { editorialReview: 'skipped', plan: doc.digest, reviewDigest,
    verification: v.hash, priorRuntime: v.scan.to, runtime, caps: doc.plan.policy.caps };
}

function executionScan(doc, j, cmd, o, scan, revision) {
  const accepted = j.get('acceptance');
  const skipped = o['skip-editorial-review'];
  if (skipped) {
    check(skipped === doc.digest && !o.review && !o['confirm-editorial-review'] &&
      j.get('verification')?.mode === 'per-group', 'Use the exact per-group plan digest and only one editorial mode.');
  }
  if (cmd === 'run' || cmd === 'resume')
    check(!!skipped === !!accepted?.owner, 'Use the approved editorial mode.');
  if (!accepted?.owner && !(cmd === 'approve' && skipped && !accepted)) return scan;
  const runtime = runtimeDigest();
  check(scan?.plan === doc.digest && (scan.to === runtime || scan.to === previousScanner) &&
    (!accepted || accepted.owner?.runtime === (revision ? previousRuntime : runtime)), 'Owner authorization runtime changed.');
  return { ...scan, to: runtime };
}

function ownerDigest(doc, j, bind, owner, reviewDigest, revision) {
  check(digest(owner) === digest(ownerRecord(doc, j, reviewDigest, revision ? previousRuntime : undefined)), 'Owner authorization changed.');
  return digest(['owner-go-v1', bind, owner]);
}

function receipt(doc, j, bind, review) {
  const accepted = j.get('acceptance');
  if (!accepted) return null;
  if (doc.plan.groups.some(g => g.imageHold))
    check(accepted.acceptedImageHolds === j.get('verification')?.hash, 'Review the image holds again.');
  check(!!accepted.owner !== !!accepted.review, 'Conflicting editorial records.');
  const launchDigest = accepted.owner
    ? ownerDigest(doc, j, bind, accepted.owner, review.reviewDigest)
    : digest(['go-v2', doc.digest, bind, review.reviewDigest,
      checkReview(accepted.review, review.reviewDigest, doc.plan.policy.editorial)]);
  check(launchDigest === accepted.launchDigest, 'Acceptance no longer matches this plan.');
  return launchDigest;
}

function boundApproval(o, cmd) {
  check(
    terms.every((k) => o[k]) && (cmd === 'pilot' || o['confirm-editorial-review'] || o['skip-editorial-review']),
    'Review private transfers, retention, rates, repairs and editorial evidence.'
  );
  check(!o.replace || /^[0-9a-f]{64}$/.test(o.replace), 'Use the exact held attempt from status.');
}

// Keep the plan, pilot votes and billing chain immutable. A separately journaled
// completion binds the remaining image bytes and exact prepared requests to this plan.
async function completeVerification(doc, j, env, o, scan, binding) {
  const p = doc.plan, inv = p.inv;
  const text = p.context ? fs.readFileSync(p.context, 'utf8') : '';
  check(digest(text) === p.contextHash, 'Changed context.');
  const map = new Map(inv.items.map(x => [x.id, x]));
  async function verify(index, failures) {
    env.signal?.throwIfAborted();
    const g = p.groups[index], group = g.candidate ? { ...g, proof: g.candidate } : g;
    const wires = await buildGroup(group, map, text, inv, failures);
    if (!wires) return null;
    if (group.proof) await verifyLuna(group, wires.luna);
    const pair = roles.map(r => wires[r].requestHash);
    check(!g.hashes || digest(pair) === digest(g.hashes), 'Changed pilot preparation.');
    return pair;
  }
  const perGroup = o['per-group'];
  const result = scan ? await scanGroups(doc, j, env, o['first-group'], scan, map, verify, perGroup) : { hashes: [] };
  if (!scan) for (const index of p.groups.keys()) {
    result.hashes.push(await verify(index));
    if ((index + 1) % 100 === 0) env.progress?.({ verifiedGroups: index + 1, total: p.groups.length });
  }
  await checkSources(doc, scan);
  check(loadPlan(p.root).digest === doc.digest && (await Journal.open(p.root, doc.digest)).hash === j.hash,
    'Plan or journal changed during verification.');
  env.validateOwnership();
  readPilot(doc, j, binding);
  const evidence = { plan: doc.digest, ...result,
    images: inv.items.map(x => x.preparedHash ? [x.preparedHash, x.preparedBytes] : null) };
  env.signal?.throwIfAborted();
  if (perGroup) {
    put(path.join(p.root, 'per-group-verification.json'), evidence);
    j.set('verification', { hash: digest(evidence), mode: result.mode, scan, groups: p.groups.length });
    return { state: 'per-group-ready', groups:p.groups.length, photos:inv.items.length, ...scanSummary(j, inv.items.length) };
  }
  put(path.join(p.root,'full-verification.json'), evidence);
  j.set('verification', { hash: digest(evidence) });
  return { state: result.holds?.length ? 'verified-with-holds' : 'verified', groups:p.groups.length,
    photos:inv.items.length, ...(scan && scanSummary(j, inv.items.length)) };
}

function restoreVerified(doc, j, reviewCopy = j.get('recovery-upgrade')?.reviewCopy) {
  const p = doc.plan, hash = j.get('verification')?.hash;
  const record = j.get('verification'), perGroup = record?.mode === 'per-group';
  const evidence = readSafe(path.join(p.root, perGroup ? 'per-group-verification.json' : 'full-verification.json'));
  check(hash && digest(evidence) === hash && evidence.plan === doc.digest &&
    evidence.hashes.length === p.groups.length && evidence.images.length === p.inv.items.length,
    'Full verification is missing or changed.');
  const scan = perGroup ? record.scan : j.get('decode-scan');
  if (perGroup) check(evidence.mode === record.mode && scan.plan === doc.digest &&
    digest(j.get('decode-scan')) === (scan.predecessor ?? digest(scan)), 'Changed checkpoint provenance.');
  check(digest(evidence.scan ?? null) === digest(scan ?? null), 'Changed verification binding.');
  for (const h of evidence.holds ?? []) {
    const i = h.group - 1, g = p.groups[i];
    check(scan && !g.hashes && !g.candidate && !g.imageHold &&
      digest(g.ids) === digest(h.ids) && h.errors.length && h.errors.every(e => g.ids.includes(e.id)),
      'Invalid image hold.');
    g.imageHold = h;
  }
  for (const [index, g] of p.groups.entries()) {
    if (g.hashes) check(digest(g.hashes) === digest(evidence.hashes[index]), 'Pilot preparation changed.');
    g.hashes = evidence.hashes[index];
    if (perGroup && !g.imageHold && g.hashes === null) g.pending = true;
    else check(g.imageHold ? g.hashes === null : g.hashes?.length === 2, 'Incomplete verification.');
    if (g.candidate) {
      g.proof = g.candidate;
      delete g.candidate;
    }
  }
  for (const [index, item] of p.inv.items.entries()) {
    if (evidence.images[index]) [item.preparedHash, item.preparedBytes] = evidence.images[index];
  }
  if (reviewCopy) {
    check(perGroup, 'An approved review copy requires group verification.');
    restoreReviewCopy(doc, j, reviewCopy);
  }
  for (const h of evidence.holds ?? []) {
    const i = h.group - 1;
    check(!p.groups[i].imageHold || !j.get('1-' + i), 'Invalid image hold.');
  }
  if (perGroup) restoreChecks(p, j);
  return hash;
}

async function operate(doc, j, cmd, o, env) {
  const { plan: p, digest: id } = doc;
  if (o.retryLimit !== undefined) check(
    ['run', 'resume'].includes(cmd) && Number.isSafeInteger(o.retryLimit) &&
      o.retryLimit > 0 && o.retryLimit <= p.policy.caps.total.requests,
    'Use a positive retry limit within the approved request cap.'
  );
  if (cmd === 'release') {
    check(o.approve === id, 'Release requires the original plan digest.');
    check(
      o['acknowledge-prior-spend'] || roles.every((r) => j.used[r].requests === 0),
      'Paid work may repeat after release. Acknowledge prior spend.'
    );
    return releaseOwner(doc, j, o.settlement);
  }
  const scan = scanBinding(doc, j, cmd, o);
  const prior = j.get('speaker-upgrade');
  const proposed = cmd === 'upgrade' && { plan:o.approve, launch:j.get('launch')?.digest,
    workers:positive(o.workers, MAX_PAIR_WORKERS), release:o.release };
  const recovery = o['service-recovery'] || o['transport-recovery'];
  if (proposed && o['resource-profile']) Object.assign(proposed,{hardwareRecovery:true,resourceProfile:o['resource-profile']});
  if (proposed && o['throughput-policy']) proposed.adaptiveRecovery=true;
  if (proposed && o['canonical-filenames']) proposed.canonicalFilenames = true;
  if (proposed && o['plain-filenames']) proposed.plainFilenames = true;
  const recover = proposed?.plainFilenames || proposed?.hardwareRecovery || proposed?.adaptiveRecovery || o['canonical-filenames'] || o['recover-held'] || o['recover-filename'] || o['routine-recovery'] ||
    o['throughput-recovery'] || o['capacity-recovery'] || o['worker-recovery'] || o['deferral-recovery'] || o['backoff-recovery'] || o['desktop-recovery'] || o['overnight-recovery'] || o['daytime-recovery'] || o['level-recovery'] || o['scale-recovery'] || o['independent-recovery'] || (proposed && o['cache-recovery']);
  if (proposed && (o['overnight-recovery'] || o['independent-recovery'])) proposed.newRetryLimit = positive(o['new-retry-limit']);
  const heldPass = recoveryUpgrade(doc, j, recover && proposed,
    o['stopped-tip'], o['review-copy'], o['recover-filename'], o['routine-recovery'],
    o['throughput-recovery'], o['capacity-recovery'], o['worker-recovery'], o['deferral-recovery'], o['backoff-recovery'], o['desktop-recovery'], o['overnight-recovery'], o['daytime-recovery'], o['level-recovery'], o['scale-recovery'], proposed && o['cache-recovery'], o['independent-recovery']);
  const physical = heldPass || workingUpgrade(doc, j, o['working-root'] && proposed, o['stopped-tip'], o['working-root']);
  const service = !physical && serviceUpgrade(p.root, j, recovery && proposed, o['stopped-tip']);
  if (service && proposed) check(recovery, 'Recovery already installed.');
  if (physical && proposed) check(heldPass ? recover : o['working-root'], 'Physical handoff already installed.');
  const revision = physical || service || proposed || prior;
  const receiptFile = path.join(p.root,'speaker-upgrade.json');
  if (revision) {
    if (!physical && !service) {
      if (prior && proposed) check(digest(prior)===digest(proposed),'Different upgrade already installed.');
      if (fs.existsSync(receiptFile)) check(digest(readSafe(receiptFile))===digest(revision),'Upgrade receipt changed.');
      else check(cmd === 'upgrade','Missing upgrade receipt.');
    }
    // Never edit the original document. Only the exact authorized release
    // can supply the replacement validator and concurrency for this launch.
    const policy = checkUpgrade(doc,j,revision);
    p.policy = { ...policy, implementation:implementation() };
  } else check(!fs.existsSync(receiptFile),'Missing upgrade record.');
  if(['run','resume'].includes(cmd) && o['resource-profile'])
    check(p.policy.resourceProfile,'Review the hardware plan or stopped upgrade first.');
  if(['run','resume'].includes(cmd) && o['throughput-policy']==='adaptive')
    check(p.policy.throughputPolicy==='adaptive' && !o.replace, 'Review the adaptive plan or stopped upgrade first.');
  if (['run','resume'].includes(cmd) && o['cache-recovery'])
    check(p.policy.cacheRecovery === 'auto', 'Cache recovery needs a reviewed plan or stopped upgrade.');
  if (p.policy.cacheRecovery && o.replace)
    check(!o['cache-recovery'], 'Keep explicit replacements separate from cache checks.');
  // The reviewed cache-only transition pins the original policy, source,
  // launch and worker count. Only its in-memory runtime can advance.
  if (revision?.directCache) p.runtime=runtimeDigest();
  await checkSources(doc, executionScan(doc, j, cmd, o, scan, revision));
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
  let working = physical?.working ?? j.get('launch')?.working;
  if (cmd === 'resume') {
    check(!o['working-root'] || working?.path === o['working-root'], 'Resume the same working directory.');
    check(working || !(o['approve-intake'] || o['intake-people-file']), 'Intake requires a physical launch.');
  }
  const validateOwnership = () => {
    checkOwner(p.inv.dir, doc);
    if (working) check(digest(workingBinding(doc, working.path)) === digest(working),
      'The paired working directory changed.');
    freeSpace(p);
    validRates(p);
  };
  validateOwnership();
  check(j.get('owner')?.generation === p.generation, 'Finish taking exclusive ownership.');
  if (cmd === 'settle') {
    check(o.approve === id && o.settlement, 'Settlement requires the plan digest and private evidence.');
    return settleOwner(doc, j, o.settlement);
  }
  if (cmd === 'upgrade') {
    const accepted=j.get('acceptance'), status=j.get('status');
    if (revision.directCache) {
      check(status.level===revision.level && accepted.review && !accepted.owner &&
        accepted.launchDigest===revision.launch && p.policy.schedule==='auto',
        'Expected a stopped and approved v2 launch.');
    } else check((heldPass || status?.state===(service?.stoppedTip ? 'reconcile' : service ? 'service' : 'paused')) &&
      status.level === (heldPass?.cacheRecovery ? heldPass.level : heldPass?.scaleRecovery ? 2 : 1) && !accepted.review &&
      j.get('launch').verification===restoreVerified(doc,j,revision.reviewCopy) &&
      accepted.acceptedPerGroup===j.get('verification').hash &&
      accepted.launchDigest===ownerDigest(doc,j,digest([j.get('account').binding,'live']),
        accepted.owner,accepted.owner.reviewDigest,revision), 'Pause the approved live owner run first.');
    if (revision.filenameAttempt) restoreFilename(doc, j, revision, false);
    if (physical || service) {
      const previewDigest = (revision.levelRecovery || revision.cacheRecovery) && digest(['level-recovery-v1',revision]);
      if (previewDigest) {
        if (o['dry-run']) return {
          state:'upgrade-preview', ...revision, previewDigest, cumulative:j.used,
          retries:revision.retryPolicy?.limit ?? j.get('retry-policy')?.limit ?? 0,
          next:'Review the existing caps, attempts and folder. Repeat with --accept-preview DIGEST instead of --dry-run.'
        };
        check(o['accept-preview'] === previewDigest, 'Review the stopped recovery preview first.');
      }
      if (!o['dry-run']) {
        validateOwnership();
        if (heldPass) installRecoveryUpgrade(p.root, j, revision);
        else if (physical) installWorkingUpgrade(p.root, j, revision);
        else installServiceUpgrade(p.root, j, revision);
      }
      return { state: o['dry-run'] ? 'upgrade-preview' : 'upgraded', ...revision };
    }
    const {patches,totals}=speakerRepairs(doc,j);
    const before=digest(j.used);
    if (!o['dry-run']) {
      validateOwnership();
      if (!prior) j.set('speaker-upgrade',revision);
      put(receiptFile,revision);
      for (const [key,row] of patches) j.set(key,row);
      check(digest(j.used)===before,'Upgrade changed a reservation.');
    }
    return {state:o['dry-run']?'upgrade-preview':'upgraded',workers:revision.workers,restored:totals};
  }
  const locked = { ...env, validateOwnership, workingRoot: working?.path };
  // Verification is offline. Recheck the stored account and transport binding against
  // the pilot digest here. Paid commands still require both matching credentials.
  const account = cmd === 'verify' ? j.get('account')?.binding : credentials(doc, env);
  if (j.get('account')) check(j.get('account').binding === account, 'Provider credentials changed.');
  const binding = digest([account, env.fetcher ? 'simulated' : 'live']);
  const pilotDigest = digest(['pilot-v2', id, p.pilot, p.policy.pilot, binding]);
  if (j.get('pilot')) check(j.get('pilot').digest === pilotDigest, 'Pilot or transport changed.');
  const launch = j.get('launch');
  if (cmd === 'verify')
    check(p.policy.pilotFirst && !launch && !j.get('verification'), 'No pending staged verification.');
  if (launch) {
    if (cmd === 'ready') return hold('Full run already started. Inspect status and resume only if necessary.');
    check(
      cmd === 'resume' && o.approve === launch.digest && launch.digest === j.get('acceptance')?.launchDigest,
      'Use resume with the approved launch digest.'
    );
    boundApproval(o, cmd);
    const accepted = j.get('acceptance');
    if (accepted.owner)
      check(!accepted.review && launch.digest === ownerDigest(doc, j, binding, accepted.owner, accepted.owner.reviewDigest, revision),
        'Changed direct launch authorization.');
    if (p.policy.pilotFirst) {
      locked.verification = restoreVerified(doc, j);
      check(launch.verification === locked.verification, 'Launch verification changed.');
    }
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
  if (p.policy.pilotFirst) {
    if (cmd === 'verify') return completeVerification(doc, j, locked, o, scan, binding);
    if (!j.get('verification')) {
      if (scan) Object.assign(planInfo, scanSummary(j, p.inv.items.length));
      const next = scan ? 'Resume local verification with pair verify --isolate-decode-errors before editorial approval.'
        : 'Full image and request verification is required. Run pair verify before editorial approval.';
      if (cmd === 'ready') return hold(next, { ...planInfo, observed: review.observed });
      check(false, next);
    }
    locked.verification = restoreVerified(doc, j);
    Object.assign(planInfo, preview({ ...p, policy: { ...p.policy, pilotFirst: false } }, id),
      { verification: 'Full verification complete.', pendingPhotos: 0 });
    if (scan) {
      Object.assign(planInfo, scanSummary(j, p.inv.items.length));
      if (planInfo.heldGroups) planInfo.verification = 'Only eligible groups can run. Level 1 cannot seal until image review.';
    }
    if (planInfo.verificationMode === 'per-group') {
      const candidates = p.groups.filter(g => g.pending && g.proof);
      planInfo.pendingReusePhotos = candidates.reduce((n, g) => n + g.ids.length, 0);
      planInfo.verifiedReusePhotos = planInfo.reusedLunaPhotos - planInfo.pendingReusePhotos;
      planInfo.verification = 'Each group must pass before dispatch. Remaining Luna reuse is provisional. Holds prevent sealing.';
    }
    Object.assign(review, readPilot(doc, j, binding));
    review.reviewDigest = digest([review.reviewDigest, locked.verification]);
  }
  const blocked = canContinue(doc, j, review);
  if (blocked && cmd === 'ready') return hold(blocked, { ...planInfo, ...review });
  check(!blocked, blocked);
  if (cmd === 'approve') {
    boundApproval(o, cmd);
    check(planInfo.verificationMode !== 'per-group' || o['accept-per-group'],
      'Accept per-group checks and possible later holds before approval.');
    check(!planInfo.heldGroups || o['accept-image-holds'], 'Review the held groups and explicitly accept image holds.');
    check(!j.get('acceptance') && o.approve === review.reviewDigest && (o.review || o['skip-editorial-review']),
      'Use the pilot review digest and a private review file or explicit owner authorization.');
    const owner = o['skip-editorial-review'] && ownerRecord(doc, j, review.reviewDigest);
    const record = owner ? null : readSafe(o.review);
    const launchDigest = owner
      ? ownerDigest(doc, j, binding, owner, review.reviewDigest)
      : digest(['go-v2', id, binding, review.reviewDigest,
        checkReview(record, review.reviewDigest, p.policy.editorial)]);
    j.set('acceptance', { ...(owner ? { owner } : { review: record }), launchDigest,
      ...(planInfo.verificationMode === 'per-group' && { acceptedPerGroup: locked.verification }),
      ...(planInfo.heldGroups && { acceptedImageHolds: locked.verification }) });
    return { state: 'accepted', launchDigest, ...(owner && { editorialReview: 'skipped' }) };
  }
  const launchDigest = receipt(doc, j, binding, review);
  if (cmd === 'ready') {
    if (!launchDigest)
      return {
        ...planInfo,
        ...review,
        ...hold('Review the pilot, cost and blind editorial evidence before approval.'),
      };
    const direct = !!j.get('acceptance').owner;
    const command =
      './photo-select-here.sh pair run --workspace ' +
      shell(p.root) +
      ' --approve ' +
      launchDigest +
      ' --accept-private-inputs --accept-retention --allow-cold --allow-repair ' +
      (p.policy.levelRecovery ? '--working-root ' + shell(p.inv.dir + ' — Photo Select') + ' ' : '') +
      (direct ? '--skip-editorial-review ' + id : '--confirm-editorial-review');
    return {
      ...planInfo,
      ...review,
      state: 'READY',
      ...(direct && { editorialReview: 'skipped' }),
      launchDigest,
      command,
      next: 'Start the authorized run once. Use resume after an interruption.',
    };
  }
  check(
    cmd === 'run' && launchDigest && o.approve === launchDigest,
    'Full run requires a current approved launch digest.'
  );
  boundApproval(o, cmd);
  check(!p.policy.levelRecovery || o['working-root'], 'Automatic recovery requires --working-root.');
  if (o['working-root']) {
    working = workingBinding(doc, o['working-root'], true);
    locked.workingRoot = working.path;
  }
  j.set('launch', { digest: launchDigest, ...(locked.verification && { verification:locked.verification }),
    ...(working && { working }) });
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
