// Local, explicitly authorized transitions from the reviewed owner-run v2 release.
// Originals, provider payloads, caps and uncertain attempts remain pinned.
import fs from 'node:fs';
import path from 'node:path';
import { check, digest } from '../core/anthropic.js';
import { MAX_PAIR_WORKERS } from '../core/pairPolicy.js';
import { readWire } from '../core/pairWire.js';
import { roles } from '../core/pairedPlan.js';
import { put, readSafe } from './journal.js';
import { runtimeDigest, implementation } from './plan.js';

export const previousRuntime = 'f246583bd627882bbb5576282d58559f54c923b5b08d98aed00200868c874100';
const previousImplementation = '63907baea536ea05ae07178ff225e0e9a72c3648a681cd7bc3399d5c4fdae11c';
export const release = () => digest(['pair-speakers-v1', runtimeDigest(), implementation()]);

export function workerPolicy(policy, revision, plan, expectedRelease) {
  const n = revision.workers;
  check(
    revision.plan === plan &&
      revision.release === expectedRelease &&
      Number.isSafeInteger(n) &&
      n >= 1 &&
      n <= MAX_PAIR_WORKERS,
    'Check the worker upgrade and release.'
  );
  return { ...policy, sharedWorkers: n, workers: { luna: n, meta: n } };
}

export function checkUpgrade(doc, j, rev) {
  const owner = j.get('acceptance')?.owner;
  check(
    doc.plan.version === 2 &&
      doc.plan.policy.implementation === previousImplementation &&
      owner?.runtime === previousRuntime &&
      owner.plan === doc.digest &&
      j.get('verification')?.mode === 'per-group' &&
      rev.launch === j.get('launch')?.digest &&
      rev.launch &&
      rev.launch === j.get('acceptance').launchDigest,
    'Wrong paired predecessor.'
  );
  return workerPolicy(doc.plan.policy, rev, doc.digest, release());
}

// A service stop is a separate transition. Keep the original speaker receipt
// immutable and refuse to resume a partial install until the same upgrade is repeated.
const speakerRelease = '9e695b1f1ba63425265ea3f364731720a31229ec031cc2d735743615f3ab3f6b';
const serviceReceipt = (root) => path.join(root, 'service-upgrade.json');

const serviceRelease = 'bd897abe01ebafa5ac2d858c3f393146a1b42c0a9246204d1bf210dabde89d26';
const transportReceipt = (root) => path.join(root, 'transport-upgrade.json');

// Restrict the second transition to the reviewed stop. Historical holds cannot
// qualify a new run. Journal.open already checked every link under the lock.
function transportStop(j, expected) {
  const status = j.get('status'), schedule = j.get('schedule');
  check(j.hash === expected && status?.level === 1 && status.state === 'reconcile' &&
    schedule?.level === 1 && roles.every(r => schedule.active?.[r] === 0 &&
      (!schedule.pauses?.[r] || schedule.pauses[r] === 'service')), 'Different transport stop.');
  for (const [key, row] of j.rows) if (/^\d+-\d+$/.test(key))
    for (const r of roles) for (const a of row[r]?.attempts ?? [])
      check(a.event, 'Drain all requests before upgrading.');
  const events = fs.readFileSync(j.file);
  const offset = events.lastIndexOf('\n["service-upgrade",');
  check(offset >= 0 && events.length === j.bytes, 'Changed recovery history.');
  const sent = new Set();
  for (const line of events.subarray(offset + 1).toString().trimEnd().split('\n')) {
    if (!line.startsWith('["1-')) continue;
    const [key, row] = JSON.parse(line);
    for (const r of roles) {
      const a = row[r]?.attempts?.at(-1);
      if (a && !a.event) sent.add(a.hash);
      if (a?.event === 'uncertain' && sent.has(a.hash) && j.get(key)[r].held === 'uncertain') return;
    }
  }
  check(false, 'No new unresolved transport request.');
}

export function serviceUpgrade(root, j, proposal, stoppedTip) {
  return serviceChain(root, j, proposal, stoppedTip, release());
}

function serviceChain(root, j, proposal, stoppedTip, transportVersion) {
  const prior = j.get('speaker-upgrade'), installed = j.get('service-upgrade');
  const file = serviceReceipt(root), successor = j.get('transport-upgrade');
  const transport = stoppedTip || successor;
  if (transport) check(installed && (!proposal || stoppedTip), 'Missing service recovery or stopped tip.');
  else check(!fs.existsSync(transportReceipt(root)), 'Missing transport recovery record.');
  if (!proposal && !installed) {
    check(!fs.existsSync(file), 'Missing service upgrade record.');
    return;
  }
  check(prior?.release === speakerRelease && prior.workers === 256 &&
    digest(readSafe(path.join(root, 'speaker-upgrade.json'))) === digest(prior),
    'Check the original speaker upgrade.');
  const revision = { ...prior, release: transport ? serviceRelease : release(), predecessor: digest(prior) };
  if (installed) check(digest(installed) === digest(revision), 'Changed service upgrade.');
  if (fs.existsSync(file)) check(digest(readSafe(file)) === digest(revision), 'Changed service receipt.');
  else check(proposal && !transport, 'Missing service upgrade receipt.');
  if (transport) {
    const { plan, launch, workers } = revision;
    const next = { plan, launch, workers, release: transportVersion, predecessor: digest(revision),
      stoppedTip: stoppedTip || successor.stoppedTip };
    check(/^[a-f0-9]{64}$/.test(next.stoppedTip) && (!successor || digest(successor) === digest(next)),
      'Changed transport upgrade.');
    if (fs.existsSync(transportReceipt(root)))
      check(digest(readSafe(transportReceipt(root))) === digest(next), 'Changed transport receipt.');
    else check(proposal, 'Missing transport receipt.');
    if (proposal) {
      check(digest(proposal) === digest({ plan, launch, workers, release: next.release }), 'Changed upgrade request.');
      transportStop(j, successor ? digest([stoppedTip, 'transport-upgrade', next]) : stoppedTip);
    }
    return next;
  }
  if (proposal) {
    const status = j.get('status'), schedule = j.get('schedule');
    check(digest({ ...proposal, predecessor: digest(prior) }) === digest(revision) &&
      status?.level === 1 && status.state === 'service' && schedule?.level === 1 &&
      roles.every(r => schedule.active?.[r] === 0 && schedule.pauses?.[r] === 'service'),
      'Expected the same drained service stop, plan, launch, workers and reviewed release.');
    for (const [key, row] of j.rows) if (/^\d+-\d+$/.test(key))
      for (const role of roles) for (const a of row[role]?.attempts ?? [])
        check(a.event, 'Drain all requests before upgrading.');
  }
  return revision;
}

export function installServiceUpgrade(root, j, revision) {
  const key = revision.stoppedTip ? 'transport-upgrade' : 'service-upgrade';
  if (!j.get(key)) j.set(key, revision);
  put(path.join(root, key + '.json'), revision);
}

export function speakerPatch({ id, key, role, roster, files, requestHash }, s, raw) {
  if (s.held !== 'invalid' || s.receipt || s.adopted || s.left !== 0) return null;
  const a = s.attempts.at(-1),
    w = s.wire;
  check(
    a.event === 'invalid' &&
      a.rawHash === digest(raw) &&
      a.responseId === digest([role, raw.id]) &&
      a.hash === digest([id, key, role, requestHash, s.attempts.length - 1]) &&
      w.role === role &&
      !w.nativeReceipt &&
      w.requestHash === requestHash &&
      digest(w.roster) === digest(roster) &&
      digest(w.files) === digest(files) &&
      digest(w.filenameHashes) === digest(files.map(digest)),
    'Changed held reply or frozen request.'
  );
  let answer;
  try {
    answer = readWire(w, raw);
  } catch (e) {
    if (e.code !== 'INVALID_REPLY' || !e.meter || e.meter.costMicros !== a.micros) throw e;
    return null;
  }
  check(answer.costMicros === a.micros && a.micros > 0, 'Changed charge.');
  if (!answer.speakerMatches?.length) return null;
  const { held, ...saved } = s;
  return {
    ...saved,
    speakerRecovery: answer.speakerMatches,
    decisions: answer.decisions,
    receipt: { hash: a.hash, rawHash: a.rawHash, requestHash },
  };
}

// Stage every candidate before appending. Repeating after a partial append
// skips existing receipts and cannot replay a provider call.
export function speakerRepairs({ plan, digest: id }, j) {
  const map = new Map(plan.inv.items.map((x) => [x.id, x.filename]));
  const seen = new Set(),
    patches = [],
    totals = { luna: 0, meta: 0, photos: 0 };
  for (const [key, row] of j.rows) {
    if (!/^1-\d+$/.test(key)) continue;
    const i = Number(key.slice(2)),
      g = plan.groups[i];
    let next = row;
    for (const [index, role] of roles.entries()) {
      const s = row[role];
      for (const a of s.attempts) {
        check(a.event, 'Drain outstanding requests before a speaker upgrade.');
        if (!a.responseId || a.event === 'duplicate') continue;
        check(!seen.has(a.responseId), 'Repeated response identity.');
        seen.add(a.responseId);
      }
      if (s.held !== 'invalid') continue;
      check(!row.joined && !g.imageHold && !plan.pilot.includes(i), 'Unexpected held group.');
      const raw = readSafe(path.join(plan.root, 'level-001', 'replies', s.attempts.at(-1).hash + '.json'));
      const patch = speakerPatch(
        {
          id,
          key,
          role,
          roster: g.roster,
          files: g.ids.map((k) => map.get(k)),
          requestHash: g.hashes[index],
        },
        s,
        raw
      );
      if (patch) {
        next = { ...next, [role]: patch };
        totals[role]++;
        totals.photos += patch.decisions.length;
      }
    }
    if (next !== row) patches.push([key, next]);
  }
  return { patches, totals };
}

// Only the reviewed transport release can pass an already-started selection
// to the physical runner. Earlier workers, rates, receipts and holds survive.
const transportVersion = '4f065d2b3c1d7b16f6e8485d7686ec6f1ea91a2de5189ae098ce9580ad287124';
const workingFile = root => path.join(root, 'working-upgrade.json');

// Validate the target before committing a one-way launch or handoff. After
// activation the physical runner verifies the tree and each image generation.
function checkDestination(doc, working) {
  const meta = path.join(working.path, '.pair-working');
  const stat = fs.lstatSync(meta, { throwIfNoEntry: false });
  if (!stat) {
    check(
      fs.readdirSync(working.path).every((name) => name === '.DS_Store'),
      'Use a new working directory.'
    );
    return;
  }
  check(
    stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o077),
    'Unsafe paired staging directory.'
  );
  const root = readSafe(path.join(meta, 'root.json'));
  check(
    root.id === doc.digest && root.level === 1 && root.root === working.dev + ':' + working.ino,
    'Staged working folder belongs to a different selection.'
  );
}

export function workingBinding(doc, output, create = false) {
  const p = doc.plan;
  const parent = path.dirname(p.inv.dir);
  check(
    p.version === 2 &&
      p.policy.recurse &&
      p.inv.level === 1 &&
      path.isAbsolute(output) &&
      output === path.resolve(output) &&
      path.dirname(output) === parent &&
      fs.realpathSync.native(parent) === parent &&
      !path.basename(output).startsWith('.') &&
      !/^(_level-\d+|_keep|_aside)$/i.test(path.basename(output)) &&
      output !== p.inv.dir &&
      output !== p.root &&
      !p.root.startsWith(output + path.sep) &&
      !output.startsWith(p.root + path.sep),
    'Choose a private sibling for the recursive Level 1 plan.'
  );
  if (create && !fs.lstatSync(output, { throwIfNoEntry: false })) fs.mkdirSync(output, { mode: 0o700 });
  const st = fs.lstatSync(output, { bigint: true });
  check(
    st.isDirectory() &&
      st.uid === BigInt(process.getuid()) &&
      !(st.mode & 0o077n) &&
      fs.realpathSync.native(output) === output,
    'Unsafe paired working directory.'
  );
  const working = { path: output, dev: String(st.dev), ino: String(st.ino) };
  if (create) checkDestination(doc, working);
  return working;
}

export function workingUpgrade(doc, j, proposal, stoppedTip, output) {
  const { root } = doc.plan,
    installed = j.get('working-upgrade'),
    file = workingFile(root);
  const exists = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!proposal && !installed) {
    check(!exists, 'Missing working upgrade record.');
    return;
  }
  const prior = serviceChain(root, j, undefined, undefined, transportVersion);
  check(
    prior?.stoppedTip &&
      prior.plan === doc.digest &&
      prior.launch === j.get('launch')?.digest &&
      !j.get('launch')?.working,
    'Expected the original transport handoff.'
  );
  const { plan, launch, workers } = prior;
  const base = { plan, launch, workers, release: release() };
  const revision = {
    ...base,
    predecessor: digest(prior),
    stoppedTip: proposal ? stoppedTip : installed.stoppedTip,
    working: workingBinding(doc, proposal ? output : installed.working.path),
  };
  check(
    /^[a-f0-9]{64}$/.test(revision.stoppedTip) && (!installed || digest(installed) === digest(revision)),
    'Changed working upgrade.'
  );
  if (exists) check(digest(readSafe(file)) === digest(revision), 'Changed working receipt.');
  else check(proposal, 'Missing working receipt.');
  if (proposal) {
    const status = j.get('status'),
      schedule = j.get('schedule');
    checkDestination(doc, revision.working);
    check(
      digest(proposal) === digest(base) &&
        j.hash === (installed ? digest([stoppedTip, 'working-upgrade', revision]) : stoppedTip) &&
        status?.level === 1 &&
        status.state === 'paused' &&
        schedule?.level === 1 &&
        roles.every((r) => schedule.active?.[r] === 0),
      'Pause and drain the reviewed release before handoff.'
    );
    for (const [key, row] of j.rows)
      if (/^\d+-\d+$/.test(key))
        for (const role of roles)
          for (const a of row[role]?.attempts ?? []) check(a.event, 'Drain all requests before upgrading.');
  }
  return revision;
}

export function installWorkingUpgrade(root, j, revision) {
  if (!j.get('working-upgrade')) j.set('working-upgrade', revision);
  put(workingFile(root), revision);
}
