import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { digest } from '../src/core/anthropic.js';
import { readWire } from '../src/core/pairWire.js';
import { DEFAULT_PROMPT_PATH } from '../src/templates.js';
import { main } from '../src/pair/cli.js';
import { retryStatus } from '../src/pair/routine.js';
import { restoreFilename } from '../src/pair/filename.js';
import { Journal, put, readSafe } from '../src/pair/journal.js';
import { claimOwner, unresolvedAttempts } from '../src/pair/ownership.js';
import { buildGroup, loadPlan } from '../src/pair/plan.js';
import { checkUpgrade, previousRuntime, recoveryUpgrade, release, workingBinding } from '../src/pair/speakerUpgrade.js';
import { reply } from './helpers/pairReply.js';

let temp;
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  if (temp) fs.rmSync(temp, { recursive: true, force: true });
  temp = undefined;
});

const recoveryFlags = ['--routine-recovery', '--throughput-recovery', '--capacity-recovery', '--worker-recovery'];
it.each(recoveryFlags)('requires %s separately at a stopped tip', async (flag) => {
  const up = [
    'upgrade',
    '--workspace',
    '/missing',
    '--release',
    'r',
    '--approve',
    'p',
    '--workers',
    '256',
    flag,
  ];
  await expect(main(up)).rejects.toThrow(/stopped tip/);
  for (const flags of [
    ...recoveryFlags.filter(f => f !== flag).map(f => [f]),
    ['--recover-held'],
    ['--recover-filename', digest('attempt')],
    ['--service-recovery'],
    ['--working-root', 'dir'],
  ])
    await expect(main([...up, '--stopped-tip', digest('stop'), ...flags])).rejects.toThrow(/stopped tip/);
});

it('accepts only positive integers and keeps retry approval separate from individual replacements', async () => {
  for (const command of ['run', 'resume']) {
    for (const value of ['0', '1.5', '01', '1e3', '9007199254740992'])
      await expect(main([command, '--workspace', '/missing', '--retry-limit', value])).rejects.toThrow(
        /positive integer/
      );
  }
  for (const cmd of ['upgrade', 'status', 'pilot', 'approve', 'plan'])
    await expect(main([cmd, '--workspace', '/missing', '--retry-limit', '2'])).rejects.toThrow(
      /Unknown option/
    );
  for (const flag of ['--replace', '--approve-intake', '--intake-people-file'])
    await expect(
      main(['resume', '--workspace', '/missing', '--retry-limit', '2', flag, digest('one')])
    ).rejects.toThrow(/retry-limit/);
  temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v1-retry-')));
  const plan = { version: 1, root: temp };
  put(path.join(temp, 'plan.json'), { plan, digest: digest(plan) });
  for (const cmd of ['run', 'resume'])
    await expect(main([cmd, '--workspace', temp, '--retry-limit', '2'])).rejects.toThrow(/v2 run or resume/);
});

// Build a private, synthetic catch-up workspace with one previously paid filename recovery.
async function stopped() {
  temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'routine-upgrade-')));
  vi.stubEnv('PHOTO_SELECT_PEOPLE_DIR', path.join(temp, 'people'));
  vi.stubGlobal('fetch', () => {
    throw Error('Unexpected network request');
  });
  const source = path.join(temp, 'source'),
    root = path.join(temp, 'workspace'),
    output = path.join(temp, 'working');
  const archive = path.join(source, '_level-001'),
    batch = path.join(archive, '.batch');
  fs.mkdirSync(batch, { recursive: true });
  fs.mkdirSync(output, { mode: 0o700 });
  fs.mkdirSync(root, { mode: 0o700 });
  const names = Array.from({ length: 40 }, (_, i) => 'test-' + i + '.jpg');
  names[30] = '20261201T145234000000Z-IMG_0001.jpg';
  const jpeg = await sharp({ create: { width: 10, height: 10, channels: 3, background: 'gray' } })
    .jpeg()
    .toBuffer();
  const manifest = {};
  for (const name of names) {
    for (const d of [source, archive]) fs.writeFileSync(path.join(d, name), jpeg);
    manifest[name] = { sha256: digest(jpeg), size: jpeg.length };
  }
  put(path.join(archive, '.manifest.json'), manifest);
  fs.writeFileSync(path.join(archive, '.ok'), '');
  const queue = names.map((f) => path.join(source, f));
  const flex = digest(['gpt-6-luna', 'max', 'high', ['A'], '', fs.readFileSync(DEFAULT_PROMPT_PATH, 'utf8')]);
  put(path.join(batch, 'queued-order-v1.json'), { flex, batchSize: 10, queue, orderHash: digest(queue) });
  const policy = path.join(temp, 'policy.json'),
    template = path.join(temp, 'template');
  put(policy, {
    version: 2,
    rounds: 2,
    pilotFirst: true,
    accounts: { luna: 'local', meta: 'other' },
    priorAccount: 'local',
    budgetUsd: 10,
    requestLimit: 32,
    workers: { luna: 2, meta: 2, shared: 2 },
    pilot: { groups: 3, budgetUsd: 2, requestLimit: 12 },
    editorial: { minGain: 1, maxExtraUsd: 1, maxReviews: 50 },
  });
  await main([
    'plan',
    '--workspace',
    template,
    '--dir',
    source,
    '--basis',
    'catch-up',
    '--policy',
    policy,
    '--no-people',
    '--curators',
    'A',
  ]);
  const { plan } = loadPlan(template);
  plan.root = root;
  plan.runtime = '2544a189b10d8af0ba020dc96a5e8acc6da3b46c563b53a235caa48df5af13bb';
  plan.policy.implementation = '63907baea536ea05ae07178ff225e0e9a72c3648a681cd7bc3399d5c4fdae11c';
  const wires = await buildGroup(plan.groups[3], new Map(plan.inv.items.map((x) => [x.id, x])), '', plan.inv);
  plan.groups[3].hashes = [wires.luna.requestHash, wires.meta.requestHash];
  const id = digest(plan),
    doc = { plan, digest: id },
    j = await Journal.open(root, id, true);
  put(path.join(root, 'plan.json'), doc);
  claimOwner(doc);
  const scan = {
    plan: id,
    from: plan.runtime,
    to: 'bd9ea3530867f35befb7d08a70a0b03ce66c5b86c79d516ebda93c9b194fb0ac',
  };
  const evidence = {
    mode: 'per-group',
    plan: id,
    scan,
    hashes: plan.groups.map((g) => g.hashes),
    images: plan.inv.items.map((x) => [x.preparedHash, x.preparedBytes]),
  };
  put(path.join(root, 'per-group-verification.json'), evidence);
  const verification = digest(evidence),
    binding = digest('account');
  const owner = {
    editorialReview: 'skipped',
    plan: id,
    reviewDigest: digest('review'),
    verification,
    priorRuntime: scan.to,
    runtime: previousRuntime,
    caps: plan.policy.caps,
  };
  const launch = digest(['owner-go-v1', digest([binding, 'live']), owner]);
  j.set('owner', { id, generation: plan.generation });
  j.set('account', { binding });
  j.set('decode-scan', scan);
  j.set('verification', { hash: verification, mode: 'per-group', scan });
  j.set('acceptance', { owner, launchDigest: launch, acceptedPerGroup: verification });
  j.set('launch', { digest: launch, verification });
  const dir = path.join(root, 'level-001', 'replies');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const row = {};
  for (const [role, wire] of Object.entries(wires)) {
    const lane = (row[role] = { attempts: [], left: 0, reserve: wire.reserveMicros, wire });
    const luna = role === 'luna',
      { requestHash } = wire;
    for (let i = 0; i < (luna ? 2 : 1); i++) {
      const hash = digest([id, '1-3', role, requestHash, i]);
      if (luna && !i) {
        lane.attempts.push({ hash, event: 'uncertain' });
        lane.replacementFor = hash;
        continue;
      }
      const raw = await reply(
        luna,
        wire.files.map((f) => (luna ? f.replace('Z-IMG', '000Z-IMG') : f))
      ).json();
      const rawHash = digest(raw);
      put(path.join(dir, hash + '.json'), raw);
      const a = { hash, rawHash, responseId: digest([role, raw.id]) };
      lane.attempts.push(a);
      try {
        const result = readWire(wire, raw);
        lane.receipt = { hash, rawHash, requestHash };
        lane.decisions = result.decisions;
        a.micros = result.costMicros;
        a.event = 'verified';
      } catch (error) {
        a.micros = error.meter.costMicros;
        a.event = lane.held = 'invalid';
      }
    }
  }
  j.set('1-3', row);
  const working = workingBinding(doc, output);
  const revisions = {
    speaker: '9e695b1f1ba63425265ea3f364731720a31229ec031cc2d735743615f3ab3f6b',
    service: 'bd897abe01ebafa5ac2d858c3f393146a1b42c0a9246204d1bf210dabde89d26',
    transport: '4f065d2b3c1d7b16f6e8485d7686ec6f1ea91a2de5189ae098ce9580ad287124',
    working: '11623e9e8c71dcf50e3de2a43e28ac00ee85b6941588b89d5aee614ced6b6ad8',
    recovery: 'c2caf3d5cb1d55272b62f6f13a38eae69f797e37117b89b6408621eb0bf65e56',
    filename: '3afe0bf212e9171365f4560be4af47dfbb01be7f27da37bbff411d923d595130',
  };
  let prior;
  for (const [k, version] of Object.entries(revisions)) {
    const next = { plan: id, launch, workers: 256, release: version };
    if (prior) next.predecessor = digest(prior);
    if (!['speaker', 'service'].includes(k)) next.stoppedTip = j.hash;
    if (['working', 'recovery', 'filename'].includes(k)) next.working = working;
    if (['recovery', 'filename'].includes(k))
      Object.assign(next, { attempts: [row.luna.replacementFor], skipped: 0 });
    if (k === 'filename') next.filenameAttempt = row.luna.attempts[1].hash;
    j.set(k + '-upgrade', next);
    put(path.join(root, k + '-upgrade.json'), next);
    prior = next;
  }
  restoreFilename(doc, j, prior, true);
  j.set('schedule', { level: 1, active: { luna: 0, meta: 0 } });
  j.set('status', { level: 1, state: 'settlement-required' });
  const propose = (tip = j.hash, dry = true, workers = '256', version = release(), mode = '--routine-recovery') =>
    main([
      'upgrade',
      '--workspace',
      root,
      '--approve',
      id,
      '--workers',
      workers,
      '--release',
      version,
      mode,
      '--stopped-tip',
      tip,
      ...(dry ? ['--dry-run'] : []),
    ]);
  return { j, root, doc, prior, propose, dir };
}

it('checks a stopped predecessor locally and publishes one recoverable receipt without spending or changing approval', async () => {
  const { j, root, doc, prior, propose } = await stopped();
  const before = structuredClone(j.used),
    tip = j.hash,
    receipt = path.join(root, 'routine-upgrade.json');
  expect(() => recoveryUpgrade(doc, j)).toThrow();
  const { state, ...revision } = await propose();
  expect(state).toBe('upgrade-preview');
  expect(revision).toEqual({
    ...prior,
    release: release(),
    predecessor: digest(prior),
    stoppedTip: tip,
    routineRecovery: true,
  });
  expect(fs.existsSync(receipt)).toBe(false);
  expect((await Journal.open(root, doc.digest)).hash).toBe(tip);
  j.set('routine-upgrade', revision); // interrupted before sidecar publication
  expect(() => recoveryUpgrade(doc, j)).toThrow();
  for (let i = 0; i < 2; i++) expect((await propose(tip, false)).state).toBe('upgraded');
  const after = await Journal.open(root, doc.digest);
  expect(after.hash).toBe(j.hash);
  expect(after.used).toEqual(before);
  expect(unresolvedAttempts(after)).toEqual([
    { key: '1-3', role: 'luna', attempt: prior.attempts[0], issue: 'uncertain' },
  ]);
  expect(after.get('acceptance')).toEqual(j.get('acceptance'));
  expect(after.get('filename-upgrade')).toEqual(prior);
  expect(readSafe(receipt)).toEqual(revision);
  after.set('status', { level: 1, state: 'started' });
  expect(recoveryUpgrade(doc, after)).toEqual(revision);
  await expect(propose(tip)).rejects.toThrow();
  fs.writeFileSync(receipt, JSON.stringify({ ...revision, workers: 1 }));
  expect(() => recoveryUpgrade(doc, after)).toThrow();
}, 15000);

it('blocks stale or active stops, unapproved changes, corrupted ballots and a different filename release', async () => {
  const { j, root, propose, prior, dir } = await stopped();
  const tip = j.hash;
  await expect(propose(tip, true, '12')).rejects.toThrow();
  await expect(propose(tip, true, '256', prior.release)).rejects.toThrow();
  j.set('schedule', { level: 1, active: { luna: 0, meta: 1 } });
  await expect(propose()).rejects.toThrow();
  j.set('schedule', { level: 1, active: { luna: 0, meta: 0 } });
  await expect(propose(tip)).rejects.toThrow();
  const accepted = j.get('acceptance'),
    changedCaps = structuredClone(accepted);
  changedCaps.owner.caps.total.requests++;
  j.set('acceptance', changedCaps);
  await expect(propose()).rejects.toThrow(/authorization/);
  j.set('acceptance', accepted);
  const paid = j.get('1-3'),
    active = structuredClone(paid);
  delete active.meta.attempts[0].event;
  j.set('1-3', active);
  await expect(propose()).rejects.toThrow(/Drain all requests/);
  j.set('1-3', paid);
  const raw = path.join(dir, prior.filenameAttempt + '.json'),
    saved = fs.readFileSync(raw);
  fs.writeFileSync(raw, '{}');
  await expect(propose()).rejects.toThrow(/filename response/);
  fs.writeFileSync(raw, saved);
  const changed = { ...prior, release: digest('unreviewed') };
  j.set('filename-upgrade', changed);
  fs.writeFileSync(path.join(root, 'filename-upgrade.json'), JSON.stringify(changed));
  await expect(propose()).rejects.toThrow();
  expect(fs.existsSync(path.join(root, 'routine-upgrade.json'))).toBe(false);
}, 15000);

it('installs directly only at the exact paused tip and never converts preview into a paid grant', async () => {
  const { j, root, doc, propose } = await stopped();
  j.set('status', { level: 1, state: 'paused' });
  const tip = j.hash;
  for (const cmd of ['run', 'resume'])
    await expect(main([cmd, '--workspace', root, '--retry-limit', '33'])).rejects.toThrow(/request cap/);
  expect((await Journal.open(root, doc.digest)).hash).toBe(tip);
  const { state, ...revision } = await propose(tip, false);
  expect(state).toBe('upgraded');
  const opened = await Journal.open(root, doc.digest);
  expect(opened.hash).toBe(digest([tip, 'routine-upgrade', revision]));
  expect(recoveryUpgrade(doc, opened)).toEqual(revision);
  expect(opened.used).toEqual(j.used);
  await expect(propose(opened.hash, false)).rejects.toThrow();
}, 15000);

async function reserveRetry(doc, j) {
  const inv = doc.plan.inv;
  const { luna, meta } = await buildGroup(doc.plan.groups[2], new Map(inv.items.map(x => [x.id,x])), '', inv);
  const hash = digest([doc.digest, '1-2', 'meta', meta.requestHash, 0]);
  j.set('1-2', {
    luna: { reserve: luna.reserveMicros, left: 1, attempts: [] },
    meta: { reserve: meta.reserveMicros, wire: meta, left: 1, routineFor: hash, replacementFor: hash,
      attempts: [{ hash, event: 'HTTP_504' }] },
  });
}

it('binds throughput to the exact drained routine release and preserves spent retries through an interrupted install', async () => {
  const { j, root, doc, prior, propose } = await stopped();
  const preview = (tip = j.hash, dry = true, workers = '256') =>
    propose(tip, dry, workers, release(), '--throughput-recovery');
  await expect(preview()).rejects.toThrow(/routine/);
  const routine = {
    ...prior,
    release: '5638511570a0d047a1617b2249d57900ce2b262d7f50de7ce35b32e59ce74676',
    predecessor: digest(prior),
    stoppedTip: j.hash,
    routineRecovery: true,
  };
  const receipt = path.join(root, 'throughput-upgrade.json');
  j.set('routine-upgrade', routine);
  await expect(preview()).rejects.toThrow(/routine receipt/);
  put(path.join(root, 'routine-upgrade.json'), routine);
  const policy = { limit: 12, launch: prior.launch, plan: doc.digest };
  j.set('retry-policy', policy);
  await reserveRetry(doc, j);
  j.set('schedule', { level: 1, active: { luna: 1, meta: 0 } });
  await expect(preview()).rejects.toThrow(/Pause and drain/);
  j.set('schedule', { level: 1, active: { luna: 0, meta: 0 } });
  j.set('status', { level: 1, state: 'paused' });
  const tip = j.hash;
  await expect(preview(digest('stale'))).rejects.toThrow(/Pause and drain/);
  await expect(preview(tip, true, '200')).rejects.toThrow(/Pause and drain/);
  const { state, ...rev } = await preview();
  expect(state).toBe('upgrade-preview');
  expect(rev).toEqual({ ...routine, release: release(), predecessor: digest(routine),
    stoppedTip: tip, throughputRecovery: true });
  expect(fs.existsSync(receipt)).toBe(false);
  expect((await Journal.open(root, doc.digest)).hash).toBe(tip);
  j.set('throughput-upgrade', rev);
  expect(() => recoveryUpgrade(doc, j)).toThrow(/receipt/);
  for (let i = 0; i < 2; i++) expect((await preview(tip, false)).state).toBe('upgraded');
  const opened = await Journal.open(root, doc.digest);
  expect(opened.hash).toBe(digest([tip, 'throughput-upgrade', rev]));
  expect(opened.used).toEqual(j.used);
  expect(opened.get('retry-policy')).toEqual(policy);
  expect(retryStatus(opened)).toEqual({ limit: 12, used: 1 });
  expect(opened.get('acceptance')).toEqual(j.get('acceptance'));
  expect(opened.get('routine-upgrade')).toEqual(routine);
  expect(readSafe(receipt)).toEqual(rev);
  opened.set('status', { level: 1, state: 'started' });
  expect(recoveryUpgrade(doc, opened)).toEqual(rev);
  await expect(preview(tip, false)).rejects.toThrow();
  await expect(propose(tip, false)).rejects.toThrow();
  fs.writeFileSync(receipt, JSON.stringify({ ...rev, predecessor: digest('wrong') }));
  expect(() => recoveryUpgrade(doc, opened)).toThrow(/receipt/);
}, 15000);

async function atThroughput() {
  const { j, root, doc, prior, propose } = await stopped();
  const upgrade = (tip = j.hash, dry = true) => propose(tip, dry, '256', release(), '--capacity-recovery');
  const routine = {
    ...prior, predecessor: digest(prior), stoppedTip: j.hash, routineRecovery: true,
    release: '5638511570a0d047a1617b2249d57900ce2b262d7f50de7ce35b32e59ce74676',
  };
  j.set('routine-upgrade', routine);
  put(path.join(root, 'routine-upgrade.json'), routine);
  await expect(upgrade()).rejects.toThrow(/throughput/);
  const throughput = {
    ...routine, predecessor: digest(routine), stoppedTip: j.hash, throughputRecovery: true,
    release: '02c95c446bd99426b99a2905762da3d285797745b77156cc93a9c02b5c3440cb',
  };
  const file = path.join(root, 'throughput-upgrade.json');
  j.set('throughput-upgrade', throughput);
  await expect(upgrade()).rejects.toThrow(/throughput receipt/);
  put(file, throughput);
  const changed = { ...throughput, release: digest('different code') };
  j.set('throughput-upgrade', changed);
  fs.writeFileSync(file, JSON.stringify(changed));
  await expect(upgrade()).rejects.toThrow(/throughput/);
  j.set('throughput-upgrade', throughput);
  fs.writeFileSync(file, JSON.stringify(throughput));
  j.set('retry-policy', { limit: 1, launch: prior.launch, plan: doc.digest });
  await reserveRetry(doc, j);
  j.set('status', { level: 1, state: 'service' });
  return { j, root, doc, propose, upgrade, file, throughput };
}

it('links capacity recovery to the stopped throughput release without reopening spent retries', async () => {
  const { j, root, doc, upgrade, file, throughput } = await atThroughput();
  j.set('schedule', { level: 1, active: { luna: 0, meta: 1 } });
  await expect(upgrade()).rejects.toThrow(/Pause and drain/);
  const stale = j.hash;
  j.set('schedule', { level: 1, active: { luna: 0, meta: 0 } });
  await expect(upgrade(stale)).rejects.toThrow(/Pause and drain/);
  const tip = j.hash, receipt = path.join(root, 'capacity-upgrade.json');
  const { state, ...revision } = await upgrade();
  expect(state).toBe('upgrade-preview');
  expect(revision).toEqual({ ...throughput, predecessor: digest(throughput), release: release(),
    stoppedTip: tip, capacityRecovery: true });
  expect(fs.existsSync(receipt)).toBe(false);
  expect((await Journal.open(root, doc.digest)).hash).toBe(tip);
  j.set('capacity-upgrade', revision);
  expect(() => recoveryUpgrade(doc, j)).toThrow(/capacity receipt/);
  for (let i = 0; i < 2; i++) expect((await upgrade(tip, false)).state).toBe('upgraded');
  const opened = await Journal.open(root, doc.digest);
  expect(opened.hash).toBe(digest([tip, 'capacity-upgrade', revision]));
  expect(opened.used).toEqual(j.used);
  expect(retryStatus(opened)).toEqual({ limit: 1, used: 1 });
  expect(opened.get('acceptance')).toEqual(j.get('acceptance'));
  expect(readSafe(file)).toEqual(throughput);
  expect(readSafe(receipt)).toEqual(revision);
  opened.set('status', { level: 1, state: 'started' });
  expect(recoveryUpgrade(doc, opened)).toEqual(revision);
  await expect(upgrade(tip, false)).rejects.toThrow();
  fs.writeFileSync(receipt, JSON.stringify({ ...revision, predecessor: digest('wrong') }));
  expect(() => recoveryUpgrade(doc, opened)).toThrow(/capacity receipt/);
}, 20000);

it('binds 2,000 workers to the drained capacity release without changing requests, retries or approvals', async () => {
  const { j, root, doc, propose, throughput } = await atThroughput();
  const raise = (tip = j.hash, dry = true, count = '2000', version = release()) =>
    propose(tip, dry, count, version, '--worker-recovery');
  await expect(raise()).rejects.toThrow(/capacity/);
  const capacity = {
    ...throughput, predecessor: digest(throughput), stoppedTip: j.hash, capacityRecovery: true,
    release: '7c4155b34b22737f36372038c8ffbef9228258829033e56776d5632e57035a41',
  };
  j.set('capacity-upgrade', capacity);
  await expect(raise()).rejects.toThrow(/capacity receipt/);
  put(path.join(root, 'capacity-upgrade.json'), capacity);
  await expect(raise(j.hash, true, '256')).rejects.toThrow(/Pause and drain/);
  await expect(raise(j.hash, true, '2001')).rejects.toThrow(/positive integer/);
  await expect(raise(j.hash, true, '2000', capacity.release)).rejects.toThrow();
  j.set('schedule', { level: 1, active: { luna: 1, meta: 0 } });
  await expect(raise()).rejects.toThrow(/Pause and drain/);
  const stale = j.hash;
  j.set('schedule', { level: 1, active: { luna: 0, meta: 0 } });
  await expect(raise(stale)).rejects.toThrow(/Pause and drain/);
  const paid = j.get('1-3'), open = structuredClone(paid);
  delete open.meta.attempts[0].event;
  j.set('1-3', open);
  await expect(raise()).rejects.toThrow(/Drain all requests/);
  j.set('1-3', paid);
  const tip = j.hash, receipt = path.join(root, 'worker-upgrade.json');
  const { state, ...revision } = await raise();
  expect(state).toBe('upgrade-preview');
  expect(revision).toEqual({ ...capacity, predecessor: digest(capacity), release: release(),
    stoppedTip: tip, workers: 2000, workerRecovery: true });
  expect((await Journal.open(root, doc.digest)).hash).toBe(tip);
  expect(fs.existsSync(receipt)).toBe(false);
  j.set('worker-upgrade', revision);
  expect(() => recoveryUpgrade(doc, j)).toThrow(/worker receipt/);
  for (let i = 0; i < 2; i++) expect((await raise(tip, false)).state).toBe('upgraded');
  const after = await Journal.open(root, doc.digest);
  expect(after.hash).toBe(digest([tip, 'worker-upgrade', revision]));
  expect(after.used).toEqual(j.used);
  expect(retryStatus(after)).toEqual({ limit: 1, used: 1 });
  expect(after.get('acceptance')).toEqual(j.get('acceptance'));
  expect(readSafe(receipt)).toEqual(revision);
  const policy = checkUpgrade(doc, after, recoveryUpgrade(doc, after));
  expect(policy).toEqual({ ...doc.plan.policy, workers: { luna: 2000, meta: 2000 }, sharedWorkers: 2000 });
  after.set('status', { level: 1, state: 'started' });
  expect(recoveryUpgrade(doc, after)).toEqual(revision);
  await expect(raise(tip, false)).rejects.toThrow();
  fs.writeFileSync(receipt, JSON.stringify({ ...revision, workers: 256 }));
  expect(() => recoveryUpgrade(doc, after)).toThrow(/worker receipt/);
}, 20000);

async function atDaytime() {
  const { j, root, doc, throughput } = await atThroughput();
  const capacity = { ...throughput, predecessor: digest(throughput), stoppedTip: j.hash, capacityRecovery: true,
    release: '7c4155b34b22737f36372038c8ffbef9228258829033e56776d5632e57035a41' };
  j.set('capacity-upgrade', capacity);
  put(path.join(root, 'capacity-upgrade.json'), capacity);
  const worker = { ...capacity, predecessor:digest(capacity), stoppedTip:j.hash, workers:2000,
    workerRecovery:true, release:'933ed46a7215988695ebb7f5c9da3152e304cea3b8e284891685a91a29df6af3' };
  j.set('worker-upgrade',worker);
  put(path.join(root,'worker-upgrade.json'),worker);
  let link=worker;
  for(const [step,workers,version] of [
    ['deferral',2000,'19398b5b21e5d4832c6b7e200644dda91f4ce15b691431d37e5543a87427aed6'],
    ['backoff',2000,'59d93ae8c19886326c51d91148b34e1202e87e401321c1e5c25f40c53654d949'],
    ['desktop',10,'22e2451d66362b42079467033dcb6f6409026936717cacb5d814924327af4bdd'],
    ['overnight',2000,'1ea9323e99251f17e3cfb66e5d054671329598574390c57fd9f830cc78af518c'],
    ['daytime',10,'88058aec3bdef1571ae7bbcf50008b8e9fe2939f8c352a32d014424b0c2f3881'],
  ]){
    link={...link,workers,release:version,predecessor:digest(link),stoppedTip:j.hash,[step+'Recovery']:true};
    if(step==='overnight')link.retryPolicy={plan:doc.digest,launch:worker.launch,limit:2};
    j.set(step+'-upgrade',link);
    put(path.join(root,step+'-upgrade.json'),link);
  }
  return {j,root,doc,link,worker};
}
it('previews a drained worker handoff and pins the reviewed recovery policy without refreshing authority', async () => {
  const {j,root,doc,worker}=await atDaytime();
  const migrate = (...more) => main(['upgrade','--workspace',root,'--approve',doc.digest,'--workers','10',
    '--release',release(),'--level-recovery','auto','--stopped-tip',j.hash,...more]);
  j.set('status',{level:1,state:'held'});
  j.set('schedule',{level:1,sharedWorkers:10,active:{luna:0,meta:0},sending:{luna:1,meta:0}});
  await expect(migrate('--dry-run')).rejects.toThrow(/drain/i);
  j.set('schedule',{level:1,sharedWorkers:10,active:{luna:0,meta:0},sending:{luna:0,meta:0}});
  const preview = await migrate('--dry-run');
  expect(preview.state).toBe('upgrade-preview');
  expect(preview.levelRecovery).toBe(true);
  expect((await Journal.open(root,doc.digest)).hash).toBe(j.hash);
  await expect(migrate()).rejects.toThrow(/preview/i);
  const saved = ['--accept-preview',preview.previewDigest];
  expect((await migrate(...saved)).state).toBe('upgraded');
  const open = await Journal.open(root,doc.digest);
  expect(recoveryUpgrade(doc,open).levelRecovery).toBe(true);
  expect(open.used).toEqual(j.used);
  expect(retryStatus(open)).toEqual(retryStatus(j));
  expect(open.get('launch')).toEqual(j.get('launch'));
  expect(readSafe(path.join(root,'worker-upgrade.json'))).toEqual(worker);
},20000);

it.each([false,true,'successor','plain'])('installs adaptive once and preserves authority with a hardware upgrade %s',async hardware=>{
  const {j,root,doc,link}=await atDaytime();
  const {exposure}=await import('../src/pair/cacheRecovery.js');
  const {installRecoveryUpgrade}=await import('../src/pair/speakerUpgrade.js');
  const ballots=Array.from({length:31},(_,i)=>({
    k:'2-'+i,r:i>=21&&i<24?'luna':'meta',action:i<24?'replace':'local',
    attempt:digest('attempt'+i),request:digest('request'+i),expected:digest('expected'+i)
  }));
  let prior=link;
  for(const [name,workers,version,extra] of [
    ['level',10,'116bd8c7a9024ffcb475d6fc52ec29b947cb5fd45515aa7ca466575c2e092de2'],
    ['scale',2000,'56326dfca89aa4415fbdb270b2613e28ea0245085b230653ac0fbeecd77ba6f0'],
    ['cache',10,'74d8009ba9324a8e214c96566909a81755f46769d491d6cc638909d0da41ae0c',{cachePolicy:exposure(),level:2}],
    ['boost',2000,'32d2c6aa49006167d38e8e0c1ac78cdced7b44b238ef0e348af8756a2620d5d7'],
    ['independent',2000,'c169e30d773e4c495d2b3c115af4d39fc96957781c031efcdf4b74891cc8c961',{retryPolicy:{...link.retryPolicy,limit:4}}],
    ['ballot',2000,'c652be3d6773a7689df60a24e7a6783472b48ae10cc37cd58de2cf45ae7c6282',{ballots}],
    ['canonical',2000,'19cada0ecbefecb829d621f9118082a1bbac7f8c964bcfb861448b331f2deaf9',{canonicalFilenames:true}],
  ]){
    prior={...prior,workers,release:version,predecessor:digest(prior),stoppedTip:j.hash,[name+'Recovery']:true,...extra};
    j.set(name+'-upgrade',prior);
    put(path.join(root,name+'-upgrade.json'),prior);
  }
  const zero={luna:0,meta:0};
  const schedule={level:2,mode:'auto',sharedWorkers:2000,active:zero,sending:zero};
  j.set('status',{level:2,state:'paused',levelRecovery:'auto',cacheRecovery:'auto'});
  j.set('schedule',{...schedule,sending:{luna:1,meta:0}});
  const offer={plan:doc.digest,launch:prior.launch,workers:2000,release:release(),adaptiveRecovery:true};
  const tip=j.hash;
  expect(()=>recoveryUpgrade(doc,j,offer,tip)).toThrow(/drain/i);
  j.set('schedule',schedule);
  expect(()=>recoveryUpgrade(doc,j,offer,tip)).toThrow(/drain/i);
  expect(()=>recoveryUpgrade(doc,j,{...offer,newRetryLimit:5},j.hash)).toThrow();
  const used=structuredClone(j.used),retry=retryStatus(j);
  let revision=recoveryUpgrade(doc,j,offer,j.hash);
  expect(checkUpgrade(doc,j,revision)).toMatchObject({throughputPolicy:'adaptive',throughputFeatures:7,sharedWorkers:2000});
  if(hardware){
    const baseline={...revision,release:'7bf9fc7234602e9877b4c5f79347c7601f8ef9842b5854937b0ca26ac5d35749'};
    installRecoveryUpgrade(root,j,baseline);
    const next={plan:doc.digest,launch:prior.launch,workers:2000,release:release(),hardwareRecovery:true,resourceProfile:'balanced'};
    expect(()=>recoveryUpgrade(doc,j,next,tip)).toThrow();
    expect(()=>recoveryUpgrade(doc,j,{...next,resourceProfile:'invalid'},j.hash)).toThrow();
    expect(()=>recoveryUpgrade(doc,j,{...next,workers:10},j.hash)).toThrow();
    revision=recoveryUpgrade(doc,j,next,j.hash);
    if(hardware==='successor'||hardware==='plain'){
      const predecessor={...revision,release:'8974f1bc0d84c948b743270e5e11cbdb50abce755bf22af08f43e766ccdfca6f'};
      installRecoveryUpgrade(root,j,predecessor);
      expect(()=>recoveryUpgrade(doc,j,{...next,resourceProfile:'intensive'},j.hash)).toThrow();
      revision=recoveryUpgrade(doc,j,next,j.hash);
      expect(revision.predecessor).toBe(digest(predecessor));
      expect(readSafe(path.join(root,'hardware-upgrade.json'))).toEqual(predecessor);
      if(hardware==='plain'){
        const profile={...revision,release:'e051d1888889f8a542ed0a43d17649df82a7a0a7a3a4236bd08a20338c270401'};
        installRecoveryUpgrade(root,j,profile);
        const change={plan:doc.digest,launch:prior.launch,workers:2000,release:release(),plainFilenames:true};
        expect(()=>recoveryUpgrade(doc,j,change,tip)).toThrow();
        expect(()=>recoveryUpgrade(doc,j,{...change,workers:10},j.hash)).toThrow();
        revision=recoveryUpgrade(doc,j,change,j.hash);
        expect(revision).toMatchObject({plainRecovery:true,predecessor:digest(profile),retryPolicy:profile.retryPolicy});
        expect(readSafe(path.join(root,'profile-upgrade.json'))).toEqual(profile);
      }
    }else expect(revision.predecessor).toEqual(digest(baseline));
    expect(checkUpgrade(doc,j,revision)).toMatchObject({resourceProfile:'balanced',sharedWorkers:2000});
  }
  installRecoveryUpgrade(root,j,revision);
  const installed=j.hash;
  installRecoveryUpgrade(root,j,revision);
  expect(j.hash).toEqual(installed);
  expect(recoveryUpgrade(doc,j)).toEqual(revision);
  // A resume comes through operate with a false proposal.
  expect(recoveryUpgrade(doc,j,false)).toEqual(revision);
  expect(j.used).toEqual(used);
  expect(retryStatus(j)).toEqual(retry);
},30000);
