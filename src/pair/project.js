// A sibling owner marker intentionally contains only a workspace hash. This
// private index is a locator. It cannot confer ownership or spending authority.
import fs from 'node:fs';
import os from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import path from 'node:path';
import { check, digest } from '../core/anthropic.js';
import { release, workerPolicy, serviceUpgrade, workingUpgrade, recoveryUpgrade, recoveryKey } from './speakerUpgrade.js';
import { compareShortcut } from '../core/pairShortcut.js';
import { exclusive, Journal, put, readSafe } from './journal.js';
import { loadPlan, verifyText } from './plan.js';
import { verifyEdition } from './inputs.js';
import { retryStatus, missingAttempt, repeatFlex } from './routine.js';
import { checkOwner, unresolvedAttempts } from './ownership.js';

const exists = (f) => !!fs.lstatSync(f, { throwIfNoEntry: false });
const pointer = (home) => path.join(home, 'workspace.json');
const binding = (doc) => ({ workspace: doc.plan.root, digest: doc.digest });

function projectHome(dir, create, base = os.homedir()) {
  let p = fs.realpathSync(base);
  const parts = ['.local', 'share', 'photo-select', 'pairs-v2', digest(dir)];
  const home = path.join(p, ...parts);
  check(
    !home.startsWith(dir + path.sep) && !dir.startsWith(home + path.sep) && dir !== home,
    'Keep the project index outside the photographs.'
  );
  for (let parent = home; ; parent = path.dirname(parent)) {
    check(!exists(path.join(parent, '.git')), 'Keep the project index outside Git.');
    if (parent === path.dirname(parent)) break;
  }
  for (const part of parts) {
    p = path.join(p, part);
    if (create) fs.mkdirSync(p, { mode: 0o700, recursive: true });
    if (!exists(p)) break;
    const st = fs.lstatSync(p);
    check(
      st.isDirectory() &&
        st.uid === process.getuid() &&
        !(st.mode & (part === 'pairs-v2' || p === home ? 0o077 : 0o022)),
      'Unsafe project index.'
    );
  }
  return home;
}

// Also supports the one-time local migration of a v2 project in another
// workspace, even while its writer is active. Never opens a provider.
export async function rememberOwned(workspace, base) {
  const doc = loadPlan(workspace);
  const dir = doc.plan.inv.dir;
  checkOwner(dir, doc);
  const home = projectHome(dir, true, base);
  await exclusive(home, () => {
    checkOwner(dir, doc);
    check(
      doc.plan.root === path.join(home, 'pair') || !exists(path.join(home, 'pair')),
      'Another paired workspace already exists here.'
    );
    put(pointer(home), binding(doc));
  });
}

function fresh(dir) {
  checkOwner(dir);
  const prior =
    /^(?:_level-\d+|_keep|_aside|NEEDS_REVIEW|\.batch|\.photo-select-people-v1|\.photo-materialization|minutes-.*\.json)$/i;
  check(
    !/^(_level-\d+|_keep|_aside)$/i.test(path.basename(dir)) &&
      !fs.readdirSync(dir).some((f) => prior.test(f)),
    'Prior selection detected. Locate its --workspace or review pair catch-up.'
  );
}

async function inspect(doc, requested, recheck = true) {
  const { root, inv, generation } = doc.plan;
  try {
    return await exclusive(root, async () => {
      await verifyEdition(inv);
      const j = await Journal.open(root, doc.digest);
      const pass = recoveryUpgrade(doc, j);
      const physical = pass || workingUpgrade(doc, j);
      const service = !physical && serviceUpgrade(root, j);
      const upgrade = physical || service || j.get('speaker-upgrade');
      if (upgrade) {
        const name = pass ? recoveryKey(pass) : physical ? 'working-upgrade' :
          service?.stoppedTip ? 'transport-upgrade' : service ? 'service-upgrade' : 'speaker-upgrade';
        check(digest(upgrade) === digest(readSafe(path.join(root, name + '.json'))) &&
          upgrade.workers===doc.plan.policy.sharedWorkers, 'Changed upgrade receipt.');
      }
      check(!requested || requested <= doc.plan.policy.caps.total.requests, 'Retry limit exceeds request ceiling.');
      const owner = j.get('owner'),
        launch = j.get('launch'),
        accepted = j.get('acceptance');
      const state = j.get('status')?.state;
      if (!owner) {
        check(
          !launch && !state && !accepted && doc.plan.basis === 'fresh',
          'Incomplete takeover. Inspect pair status.'
        );
        return { state: 'planned' };
      }
      checkOwner(inv.dir, doc);
      check(
        owner.id === doc.digest && owner.generation === generation,
        'Different generation owns this folder.'
      );
      // A metered validation hold belongs to one reader. The existing queue
      // leaves that lane alone and can finish the rest of the level. Uncertain
      // charges, incomplete pilots and level-wide stops need reconciliation.
      let heldGroups = 0;
      for (const row of j.rows.values()) if (row.luna?.held || row.meta?.held) heldGroups++;
      const approved = new Set(pass?.attempts);
      for (const e of pass?.ballots ?? []) {
        const s = j.get(e.k)?.[e.r];
        if (e.action === 'replace' && s?.reviewedReplacement && s.replacementFor === e.attempt)
          approved.add(e.attempt);
      }
      const retries = retryStatus(j);
      check(!requested || ((!retries.limit || retries.limit === requested) &&
        requested <= doc.plan.policy.caps.total.requests), 'Check the saved retry limit.');
      const available = (requested ?? retries.limit) > retries.used;
      const autoLevel = !!(pass?.levelRecovery || doc.plan.policy.levelRecovery);
      let transient = false;
      if (launch) for (const [key,row] of j.rows) {
        if (!/^\d+-\d+$/.test(key)) continue;
        for (const r of ['luna','meta']) {
          const lane = row[r];
          if (!lane || lane.adopted) continue;
          if (lane.routineFor) approved.add(lane.routineFor);
          const a = lane.attempts.at(-1);
          // Dispatch validates late bytes under lock before consuming any grant.
          if (!a?.hash) continue;
          const level = 'level-' + key.split('-')[0].padStart(3,'0');
          if (autoLevel && lane.receipt?.hash === a.hash && !lane.held && !lane.left &&
              lane.replacementFor === lane.attempts[0]?.hash && lane.attempts.length === 2)
            approved.add(lane.replacementFor);
          const local = (!a.event || (autoLevel && missingAttempt(a))) && exists(path.join(root,level,'replies',a.hash+'.json'));
          if (r === 'luna' && lane.flexRetries)
            for (const prior of lane.attempts.slice(1, 1 + lane.flexRetries)) approved.add(prior.hash);
          if (available && repeatFlex(lane, r)) {
            transient = true;
            approved.add(a.hash);
          }
          if ((available || (autoLevel && local)) && lane.attempts.length === 1 && missingAttempt(a))
            transient = true;
          if (local || (available && lane.attempts.length === 1 && (!a.event || missingAttempt(a))))
            approved.add(a.hash);
        }
      }
      const pending = unresolvedAttempts(j);
      if (pending.some(x => !approved.has(x.attempt)) || (!launch && heldGroups))
        return {
          state: 'HOLD',
          next: 'Inspect pair status and reconcile outstanding requests before resuming.',
        };
      if (state === 'complete') return { state, autoLevel, workingRoot:physical?.working?.path ?? launch?.working?.path,
        billingPending:pending.length };
      if (state && !['started', 'paused', 'meta-deferred', 'pilot-complete'].includes(state) &&
          !(launch && state === 'held' && (available || autoLevel)) &&
          !(launch && state === 'service' && transient) &&
          !(launch && state === 'settlement-required' && (!pending.length || autoLevel)) &&
          !(pass && j.hash === digest([pass.stoppedTip, recoveryKey(pass), pass])))
        return { state: 'HOLD', next: 'Inspect pair status before continuing.', reason: state };
      if (!launch) return { state: accepted ? 'approved' : state === 'pilot-complete' ? 'review' : 'pilot' };
      check(
        launch.digest && launch.digest === accepted?.launchDigest && !!accepted.review !== !!accepted.owner,
        'Check the launch approval.'
      );
      return { state: 'resume', autoLevel, workingRoot:physical?.working?.path ?? launch.working?.path, heldGroups, retries, launch: launch.digest, owner: !!accepted.owner };
    });
  } catch (e) {
    if (!e.safe || !e.message.startsWith('Active writer.')) throw e;
    // Completion can become durable just before the writer releases its lock.
    // One read-only probe may confirm completion. A busy invocation can never
    // turn into a takeover or a paid resume, even if the other job pauses.
    if (recheck) {
      await wait(120);
      const latest = await inspect(doc, requested, false);
      if (latest.state === 'complete') return latest;
    }
    return { state: 'active' };
  }
}

export async function resolveProject(o, prepare, base) {
  const home = projectHome(o.dir, !o.preflight, base);
  async function resolve() {
    const saved = exists(pointer(home)) ? readSafe(pointer(home)) : null;
    check(
      !exists(pointer(home)) || (typeof saved?.workspace === 'string' && path.isAbsolute(saved.workspace)),
      'Invalid project index. Restore the workspace binding.'
    );
    const local = path.join(home, 'pair');
    const root = saved ? saved.workspace : o.workspace || local;
    check(root === local || !exists(local), 'Conflicting private workspaces.');
    if (!exists(root)) {
      check(
        !saved && !o.workspace && !exists(pointer(home)),
        'Missing workspace. Restore the original before continuing.'
      );
      fresh(o.dir);
      if (o.preflight) return { state: 'fresh', workspace: root };
      const plan = await prepare(home, root);
      check(plan?.state === 'planned', 'Planning paused. Inspect the inputs.');
      put(pointer(home), { workspace: root, digest: plan.digest });
    }
    const doc = loadPlan(root);
    const revision = ['canonical', 'ballot', 'independent', 'boost', 'cache', 'scale', 'level', 'daytime', 'overnight', 'desktop', 'backoff', 'deferral', 'worker', 'capacity', 'throughput', 'routine', 'filename', 'recovery', 'working', 'transport', 'service', 'speaker']
      .map(name => path.join(root, name + '-upgrade.json')).find(exists);
    if (revision) doc.plan.policy = workerPolicy(doc.plan.policy, readSafe(revision), doc.digest, release());
    compareShortcut(o, doc);
    verifyText(doc.plan);
    readSafe(doc.plan.policyPath);
    check(
      fs.realpathSync(doc.plan.policyPath) === doc.plan.policyPath &&
        digest(fs.readFileSync(doc.plan.policyPath)) === doc.plan.policyHash,
      'Saved policy changed.'
    );
    const link = binding(doc);
    if (exists(pointer(home)))
      check(digest(readSafe(pointer(home))) === digest(link), 'Workspace binding changed.');
    const status = await inspect(doc, o.retryLimit);
    if (!o.preflight && !exists(pointer(home))) {
      if (root !== local || status.state === 'active') checkOwner(o.dir, doc);
      put(pointer(home), link);
    }
    return {
      ...status,
      ...link,
      photos: doc.plan.inv.items.length,
      policy: doc.plan.policy,
      pilot: doc.plan.pilot.length,
    };
  }
  return o.preflight ? resolve() : exclusive(home, resolve);
}
