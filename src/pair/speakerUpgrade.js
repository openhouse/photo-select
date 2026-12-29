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

// Upgrade receipts are immutable even if fresh plans later allow larger pools.
const upgradedWorkers = 2000;

export function workerPolicy(policy, revision, plan, expectedRelease) {
  const n = revision.workers;
  check(
    revision.plan === plan &&
      revision.release === expectedRelease &&
      Number.isSafeInteger(n) &&
      n >= 1 &&
      n <= MAX_PAIR_WORKERS &&
      (revision.workerRecovery === true ? n === upgradedWorkers : n <= 256),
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
  return workingChain(doc, j, release(), proposal, stoppedTip, output);
}

function workingChain(doc, j, version, proposal, stoppedTip, output) {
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
  const base = { plan, launch, workers, release: version };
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

// A drained, explicitly authorized one-time recovery may use only the original
// failed attempt IDs in this receipt. Replacement IDs and future failures are
// deliberately absent. The working directory and all older releases stay pinned.
const workingRelease = '11623e9e8c71dcf50e3de2a43e28ac00ee85b6941588b89d5aee614ced6b6ad8';
const recoveryFile = root => path.join(root, 'recovery-upgrade.json');

function heldAttempts(doc, j) {
  const attempts = [];
  let skipped = 0;
  const file = hash => path.join(doc.plan.root, 'level-001', 'replies', hash + '.json');
  for (const [key, row] of j.rows) {
    if (!/^\d+-\d+$/.test(key)) continue;
    for (const role of roles) {
      const lane = row[role];
      for (const a of lane?.attempts ?? []) check(a.event, 'Drain all requests before recovery.');
      if (!lane?.held) continue;
      const peer = row[role === 'luna' ? 'meta' : 'luna'];
      const index = Number(key.slice(2));
      const group = doc.plan.groups[index];
      if (!key.startsWith('1-') || !group || group.imageHold || doc.plan.pilot.includes(index) ||
          lane.adopted || lane.replacementFor || lane.attempts.length !== 1 ||
          !['invalid', 'uncertain', 'HTTP_504'].includes(lane.held) || !peer?.receipt || peer.held) {
        skipped++;
        continue;
      }
      const a = lane.attempts[0], other = peer.attempts.at(-1);
      check(!row.joined && !lane.receipt && lane.left === 0 && a.event === lane.held &&
        a.hash === digest([doc.digest, key, role, lane.wire.requestHash, 0]) &&
        lane.wire.role === role && !lane.wire.nativeReceipt &&
        digest(lane.wire.filenameHashes) === digest(group.ids) &&
        digest(lane.wire.files.map(digest)) === digest(group.ids) &&
        digest(lane.wire.roster) === digest(group.roster), 'Changed held request.');
      if (lane.held === 'invalid') {
        const raw = readSafe(file(a.hash));
        check(a.rawHash === digest(raw) && a.responseId === digest([role, raw.id]) &&
          Number.isSafeInteger(a.micros) && a.micros > 0, 'Changed held response.');
      } else check(!a.rawHash && !fs.lstatSync(file(a.hash), { throwIfNoEntry: false }),
        'Reconcile a late response before recovery.');
      const speakerPatch = other?.event === 'invalid' && peer.speakerRecovery?.length > 0;
      check((speakerPatch || ['verified', 'retry_recovered'].includes(other?.event)) &&
        /^[a-f0-9]{64}$/.test(other.hash) && peer.receipt.hash === other.hash &&
        peer.receipt.rawHash === other.rawHash && peer.receipt.requestHash === peer.wire.requestHash &&
        peer.wire.role === (role === 'luna' ? 'meta' : 'luna') &&
        digest(peer.wire.filenameHashes) === digest(group.ids) &&
        digest(peer.wire.roster) === digest(group.roster), 'Unverified peer receipt.');
      const raw = readSafe(file(other.hash));
      const answer = readWire(peer.wire, raw);
      check(digest(raw) === other.rawHash && digest([peer.wire.role, raw.id]) === other.responseId &&
        (!speakerPatch || (answer.speakerMatches?.length &&
          digest(answer.speakerMatches) === digest(peer.speakerRecovery))) &&
        digest(answer.decisions) === digest(peer.decisions) && answer.costMicros === other.micros,
        'Changed peer ballot.');
      attempts.push(a.hash);
    }
  }
  return { attempts: attempts.sort(), skipped };
}

// Replaying an already paid reply never grants another dispatch. Pin the
// complete prior recovery (including its review copy and original allow-list)
// before binding exactly one replacement to the new local interpreter.
const recoveryRelease = 'c2caf3d5cb1d55272b62f6f13a38eae69f797e37117b89b6408621eb0bf65e56';
const filenameFile = root => path.join(root, 'filename-upgrade.json');

// A runtime migration preserves the original grants and makes no new request.
// The paid command binds any additional retry authority separately.
const filenameRelease = '3afe0bf212e9171365f4560be4af47dfbb01be7f27da37bbff411d923d595130';
const routineRelease = '5638511570a0d047a1617b2249d57900ce2b262d7f50de7ce35b32e59ce74676';

const throughputRelease = '02c95c446bd99426b99a2905762da3d285797745b77156cc93a9c02b5c3440cb';

const capacityRelease = '7c4155b34b22737f36372038c8ffbef9228258829033e56776d5632e57035a41';

export function recoveryKey(revision) {
  if (revision.levelRecovery) return 'level-upgrade';
  if (revision.workerRecovery) return 'worker-upgrade';
  if (revision.capacityRecovery) return 'capacity-upgrade';
  if (revision.throughputRecovery) return 'throughput-upgrade';
  if (revision.routineRecovery) return 'routine-upgrade';
  return Object.hasOwn(revision, 'filenameAttempt') ? 'filename-upgrade' : 'recovery-upgrade';
}

export function recoveryUpgrade(doc, j, proposal, stoppedTip, reviewCopy, filenameAttempt, routine, throughput, capacity, worker, level) {
  // Only the last link can use the running release. Every earlier release must
  // match its pinned version, journal entry and private receipt on disk.
  const chain = [
    ['routine', routine, routineRelease],
    ['throughput', throughput, throughputRelease],
    ['capacity', capacity, capacityRelease],
    ['worker', worker, j.get('worker-upgrade')?.release === release() ? release() :
      '933ed46a7215988695ebb7f5c9da3152e304cea3b8e284891685a91a29df6af3'],
    ['level', level],
  ];
  const last = chain.findLastIndex(([name, requested]) => requested || j.get(name + '-upgrade'));
  for (const [name] of chain.slice(last + 1))
    check(!fs.lstatSync(path.join(doc.plan.root, name + '-upgrade.json'), { throwIfNoEntry: false }),
      'Missing ' + name + ' upgrade record.');
  if (last < 0) return filenameChain(doc, j, release(), proposal, stoppedTip, reviewCopy, filenameAttempt);
  check(!!proposal === !!chain[last][1] && reviewCopy === undefined && filenameAttempt === undefined,
    'Use only the reviewed ' + chain[last][0] + ' upgrade.');
  check(j.get('filename-upgrade'), 'Expected the reviewed filename upgrade before routine recovery.');
  let prior = filenameChain(doc, j, filenameRelease);
  for (const [name, requested, version] of chain.slice(0, last)) {
    check(!requested && j.get(name + '-upgrade'), 'Expected the reviewed ' + name + ' upgrade.');
    prior = linkedUpgrade(doc, j, name, prior, version);
  }
  return linkedUpgrade(doc, j, chain[last][0], prior, release(), proposal, stoppedTip);
}

// Historical links must be complete. Only the explicitly requested final link
// can finish a sidecar write interrupted after the journal append.
function linkedUpgrade(doc, j, name, prior, version, proposal, stoppedTip) {
  const key = name + '-upgrade';
  const file = path.join(doc.plan.root, key + '.json');
  const exists = fs.lstatSync(file, { throwIfNoEntry: false });
  const installed = j.get(key);
  check(!exists || installed, 'Orphaned ' + name + ' receipt.');
  // Preserve the exact historical worker grant until this explicit handoff.
  const workers = name === 'worker' ? upgradedWorkers : prior.workers;
  const revision = { ...prior, workers, release: version, predecessor: digest(prior),
    stoppedTip: proposal ? stoppedTip : installed.stoppedTip, [name + 'Recovery']: true };
  check(typeof revision.stoppedTip === 'string' && /^[a-f0-9]{64}$/.test(revision.stoppedTip) &&
    (!installed || digest(installed) === digest(revision)), 'Changed ' + name + ' upgrade.');
  if (exists) check(digest(readSafe(file)) === digest(revision), 'Changed ' + name + ' receipt.');
  else check(proposal, 'Missing ' + name + ' receipt.');
  if (proposal) checkDrained(doc, j, proposal, revision, key, installed);
  return revision;
}

function checkDrained(doc, j, proposal, revision, key, installed) {
  const { plan, launch, workers, release, stoppedTip, working } = revision;
  const status = j.get('status'), schedule = j.get('schedule');
  const stops = ['paused', 'service', 'held'];
  if (['routine-upgrade', 'throughput-upgrade', 'capacity-upgrade', 'level-upgrade'].includes(key))
    stops.push('reconcile', 'settlement-required');
  checkDestination(doc, working);
  check(digest(proposal) === digest({ plan, launch, workers, release }) &&
    j.hash === (installed ? digest([stoppedTip, key, revision]) : stoppedTip) &&
    status?.level === 1 && stops.includes(status.state) &&
    schedule?.level === 1 && roles.every(r => schedule.active?.[r] === 0 && !schedule.sending?.[r]),
    'Pause and drain before approving recovery.');
  for (const [key, row] of j.rows)
    if (/^\d+-\d+$/.test(key))
      for (const role of roles)
        for (const a of row[role]?.attempts ?? []) check(a.event, 'Drain all requests before recovery.');
}

function filenameChain(doc, j, version, proposal, stoppedTip, reviewCopy, filenameAttempt) {
  const file = filenameFile(doc.plan.root);
  const exists = fs.lstatSync(file, { throwIfNoEntry: false });
  const installed = j.get('filename-upgrade');
  if (!installed && filenameAttempt === undefined) {
    check(!exists, 'Missing filename upgrade record.');
    return recoveryChain(doc, j, version, proposal, stoppedTip, reviewCopy);
  }
  check(!exists || installed, 'Orphaned filename receipt.');
  check(reviewCopy === undefined && !!proposal === (filenameAttempt !== undefined),
    'Use only the approved filename recovery mode.');
  const prior = recoveryChain(doc, j, recoveryRelease);
  check(prior, 'Expected the original held-response recovery.');
  const revision = {
    ...prior,
    predecessor: digest(prior),
    stoppedTip: proposal ? stoppedTip : installed.stoppedTip,
    release: version,
    filenameAttempt: proposal ? filenameAttempt : installed.filenameAttempt,
  };
  check([revision.stoppedTip, revision.filenameAttempt].every(x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)) &&
    !prior.attempts.includes(revision.filenameAttempt) && (!installed || digest(installed) === digest(revision)),
    'Changed filename upgrade or replacement attempt.');
  if (exists) check(digest(readSafe(file)) === digest(revision), 'Changed filename receipt.');
  else check(proposal, 'Missing filename receipt.');
  if (proposal) checkDrained(doc, j, proposal, revision, 'filename-upgrade', installed);
  return revision;
}

function recoveryChain(doc, j, version, proposal, stoppedTip, reviewCopy) {
  const file = recoveryFile(doc.plan.root);
  const exists = fs.lstatSync(file, { throwIfNoEntry: false });
  const installed = j.get('recovery-upgrade');
  if (!proposal && !installed) {
    check(!exists, 'Missing recovery upgrade record.');
    return;
  }
  const prior = workingChain(doc, j, workingRelease);
  check(prior, 'Expected a working folder upgrade.');
  const { plan, launch, workers, working } = prior;
  const base = { plan, launch, workers, release: version };
  if (proposal) {
    const status = j.get('status'), schedule = j.get('schedule');
    checkDestination(doc, working);
    check(digest(proposal) === digest(base) &&
      j.hash === (installed ? digest([stoppedTip, 'recovery-upgrade', installed]) : stoppedTip) &&
      status?.level === 1 && ['paused', 'service', 'held'].includes(status.state) &&
      schedule?.level === 1 && roles.every(r => schedule.active?.[r] === 0),
      'Pause and drain before approving one recovery pass.');
  }
  const { attempts, skipped } = proposal ? heldAttempts(doc, j) : installed;
  const copy = proposal ? reviewCopy : installed.reviewCopy;
  check(copy === undefined || (typeof copy === 'string' && /^[a-f0-9]{64}$/.test(copy)),
    'Expected an exact review-copy digest.');
  const revision = { ...base, predecessor: digest(prior), stoppedTip: proposal ? stoppedTip : installed.stoppedTip,
    working, attempts, skipped, ...(copy && { reviewCopy: copy }) };
  check(/^[a-f0-9]{64}$/.test(revision.stoppedTip) && Array.isArray(attempts) && attempts.length &&
    attempts.every((a, i) => /^[a-f0-9]{64}$/.test(a) && (!i || a > attempts[i - 1])) &&
    Number.isSafeInteger(skipped) && skipped >= 0 && (!installed || digest(installed) === digest(revision)),
    'Missing or changed recovery attempt set.');
  if (exists) check(digest(readSafe(file)) === digest(revision), 'Changed recovery receipt.');
  else check(proposal, 'Missing recovery receipt.');
  return revision;
}

export function installRecoveryUpgrade(root, j, revision) {
  const key = recoveryKey(revision);
  const installed = j.get(key);
  check(j.hash === (installed ? digest([revision.stoppedTip, key, revision]) : revision.stoppedTip) &&
    (!installed || digest(installed) === digest(revision)), 'Stale upgrade receipt.');
  if (!installed) j.set(key, revision);
  put(path.join(root, key + '.json'), revision);
}
