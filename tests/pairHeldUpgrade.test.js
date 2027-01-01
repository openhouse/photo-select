import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { afterEach, expect, it } from 'vitest';
import { digest } from '../src/core/anthropic.js';
import { readWire } from '../src/core/pairWire.js';
import { main } from '../src/pair/cli.js';
import { Journal, put, readSafe } from '../src/pair/journal.js';
import { checkUpgrade, previousRuntime, workingBinding, release, recoveryUpgrade, installRecoveryUpgrade }
  from '../src/pair/speakerUpgrade.js';
import { reply } from './helpers/pairReply.js';

const temps = [];
afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function fixture() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'held-upgrade-')));
  temps.push(dir);
  const [root, source, output] = ['workspace', 'source', 'working'].map((name) => {
    const folder = path.join(dir, name);
    fs.mkdirSync(folder, { mode: 0o700 });
    return folder;
  });
  const id = digest('id');
  const doc = {
    digest: id,
    plan: {
      version: 2, root, groups: [], pilot: [], inv: { dir: source, level: 1 },
      policy: { recurse: true, implementation: '63907baea536ea05ae07178ff225e0e9a72c3648a681cd7bc3399d5c4fdae11c' },
    },
  };
  const j = await Journal.open(root, id, true);
  const base = { plan: id, launch: digest('launch'), workers: 256 };
  const revisions = {
    speaker: '9e695b1f1ba63425265ea3f364731720a31229ec031cc2d735743615f3ab3f6b',
    service: 'bd897abe01ebafa5ac2d858c3f393146a1b42c0a9246204d1bf210dabde89d26',
    transport: '4f065d2b3c1d7b16f6e8485d7686ec6f1ea91a2de5189ae098ce9580ad287124',
    working: '11623e9e8c71dcf50e3de2a43e28ac00ee85b6941588b89d5aee614ced6b6ad8',
  };
  let prior;
  for (const [k, name] of Object.entries(revisions)) {
    const row = { ...base, release: name };
    if (prior) row.predecessor = digest(prior);
    if (k === 'transport' || k === 'working') row.stoppedTip = j.hash;
    if (k === 'working') row.working = workingBinding(doc, output);
    j.set(k + '-upgrade', row);
    put(path.join(root, k + '-upgrade.json'), row);
    prior = row;
  }
  j.set('launch', { digest: base.launch });
  j.set('acceptance', { launchDigest: base.launch, owner: { plan: id, runtime: previousRuntime } });
  j.set('verification', { mode: 'per-group' });
  j.set('schedule', { level: 1, active: { luna: 0, meta: 0 } });
  j.set('status', { level: 1, state: 'paused' });
  const replies = path.join(root, 'level-001', 'replies');
  fs.mkdirSync(replies, { recursive: true, mode: 0o700 });
  async function add(held, completePeer = true, historical = false) {
    const i = doc.plan.groups.length, key = '1-' + i;
    const files = [i + '.jpg'], roster = ['A'], ids = files.map(digest);
    doc.plan.groups.push({ ids, roster });
    const wire = role => ({ role, files, roster, filenameHashes: ids, requestHash: digest([key, role]) });
    const lane = (role, event) => ({
      left: 0, reserve: 10000, wire: wire(role),
      attempts: [{ hash: digest([id, key, role, wire(role).requestHash, 0]), event }],
    });
    const meta = { ...lane('meta', held), held };
    const luna = lane('luna', 'verified');
    async function record(s, raw) {
      const a = s.attempts[0];
      a.rawHash = digest(raw);
      a.responseId = digest([s.wire.role, raw.id]);
      put(path.join(replies, a.hash + '.json'), raw);
      try {
        const v = readWire(s.wire, raw);
        s.receipt = { hash: a.hash, requestHash: s.wire.requestHash, rawHash: a.rawHash };
        s.decisions = v.decisions;
        a.micros = v.costMicros;
      } catch (e) {
        if (!s.held) throw e;
        a.micros = e.meter.costMicros;
      }
    }
    if (historical) {
      await record(luna,await reply(true,files,JSON.stringify({
        minutes:[{speaker:'Prof. A',text:'Which next?'}],
        decisions:[{filename:files[0],decision:'keep',reason:'Light'}]
      })).json());
      luna.attempts[0].event='invalid';
      luna.speakerRecovery=[{turn:0,index:0}];
    } else if (completePeer) await record(luna, await reply(true, files).json());
    else Object.assign(luna, { left: 2, attempts: [] });
    if (held === 'invalid') await record(meta, await reply(false, files, '{}').json());
    j.set(key, { meta, luna });
    return meta.attempts[0].hash;
  }
  const proposal = { ...base, release: release() };
  const upgrade = (hash = j.hash, change = {}, copy) => recoveryUpgrade(doc, j, { ...proposal, ...change }, hash, copy);
  return { root, j, doc, prior, add, upgrade, replies, output };
}

it('requires explicit recovery at one stopped tip, separate from other changes', async () => {
  const args = ['upgrade', '--workspace', '/missing', '--approve', 'p', '--workers', '256', '--release', 'r', '--recover-held'];
  await expect(main(args)).rejects.toThrow(/stopped tip/);
  for (const mode of [['--service-recovery'], ['--transport-recovery'], ['--working-root', '/other']])
    await expect(main([...args, '--stopped-tip', 'h', ...mode])).rejects.toThrow(/stopped tip/);
});

it('binds the one-shot attempt set to a drained generation and excludes unfinished peers and other holds', async () => {
  const { root, j, doc, prior, add, upgrade } = await fixture();
  const eligible = [];
  for (const hold of ['invalid', 'uncertain', 'HTTP_504']) eligible.push(await add(hold));
  await add('uncertain', false);
  await add('HTTP_403');
  const tip = j.hash, used = structuredClone(j.used);
  const rev = upgrade();
  expect(rev.attempts).toEqual(eligible.sort());
  expect(rev.skipped).toBe(2);
  expect(rev.predecessor).toBe(digest(prior));
  expect(rev.working).toEqual(prior.working);
  expect(rev.stoppedTip).toBe(tip);
  expect(checkUpgrade(doc, j, rev).sharedWorkers).toBe(256);
  expect(j.hash).toBe(tip);
  expect(j.get('recovery-upgrade')).toBeUndefined();
  j.set('recovery-upgrade', rev);
  expect(() => recoveryUpgrade(doc, j)).toThrow();
  installRecoveryUpgrade(root, j, upgrade(tip));
  expect(j.hash).toBe(digest([tip, 'recovery-upgrade', rev]));
  expect(readSafe(path.join(root, 'recovery-upgrade.json'))).toEqual(rev);
  expect(j.used).toEqual(used);
  const later = await add('uncertain');
  expect(() => upgrade()).toThrow();
  const replay = await Journal.open(root, doc.digest);
  expect(recoveryUpgrade(doc, replay)).toEqual(rev);
  expect(recoveryUpgrade(doc, replay).attempts).not.toContain(later);
  fs.writeFileSync(path.join(root, 'recovery-upgrade.json'), JSON.stringify({ ...rev, attempts: [later] }));
  expect(() => recoveryUpgrade(doc, replay)).toThrow();
});

it('refuses changed releases, stale tips, live lanes and late replies', async () => {
  const { j, upgrade, add, replies } = await fixture();
  const hash = await add('uncertain');
  for (const name of ['plan','launch','workers','release'])
    expect(() => upgrade(j.hash, { [name]: 'x' })).toThrow();
  const tip = j.hash;
  j.set('schedule', { level: 1, active: { luna: 0, meta: 1 } });
  expect(() => upgrade()).toThrow();
  j.set('schedule', { level: 1, active: { luna: 0, meta: 0 } });
  expect(() => upgrade(tip)).toThrow();
  j.set('status', { level: 1, state: 'started' });
  expect(() => upgrade()).toThrow();
  j.set('status', { level: 1, state: 'paused' });
  put(path.join(replies, hash + '.json'), {});
  expect(() => upgrade()).toThrow();
  expect(j.get('recovery-upgrade')).toBeUndefined();
});

it('rejects changed peer evidence, directory substitution and missing predecessor files', async () => {
  const { j, doc, root, output, upgrade, add } = await fixture();
  await add('HTTP_504');
  const saved = j.get('1-0');
  j.set('1-0', { ...saved, luna: { ...saved.luna, decisions: [] } });
  expect(() => upgrade()).toThrow();
  j.set('1-0', saved);
  installRecoveryUpgrade(root, j, upgrade());
  fs.renameSync(output, output + '-old');
  fs.mkdirSync(output, { mode: 0o700 });
  expect(() => recoveryUpgrade(doc, j)).toThrow();
  fs.rmdirSync(output);
  fs.renameSync(output + '-old', output);
  expect(recoveryUpgrade(doc, j).attempts).toHaveLength(1);
  fs.unlinkSync(path.join(root, 'working-upgrade.json'));
  expect(() => recoveryUpgrade(doc, j)).toThrow();
});

it('pins an optional review-copy digest to the one approved recovery and rejects substitutions', async () => {
  const args = ['upgrade', '--workspace', '/missing', '--approve', 'p', '--workers', '256', '--release', 'r'];
  const copy = digest('review copy');
  await expect(main([...args, '--review-copy', copy])).rejects.toThrow(/review-copy/);
  await expect(main([...args, '--recover-held', '--stopped-tip', 'h', '--review-copy', 'bad'])).rejects.toThrow(/review-copy/);
  const { root, j, doc, add, upgrade } = await fixture();
  await add('invalid');
  const tip = j.hash;
  expect(() => upgrade(tip, {}, 'bad')).toThrow();
  expect(upgrade()).not.toHaveProperty('reviewCopy');
  const prior = upgrade(tip, {}, copy);
  expect(prior.reviewCopy).toBe(copy);
  expect(j.hash).toBe(tip);
  installRecoveryUpgrade(root, j, prior);
  expect(() => upgrade(tip)).toThrow();
  expect(() => upgrade(tip, {}, digest('other'))).toThrow();
  expect(upgrade(tip, {}, copy)).toEqual(prior);
  expect(recoveryUpgrade(doc, await Journal.open(root, doc.digest))).toEqual(prior);
});

it('permits a recovered speaker on the verified peer only with the exact original match', async () => {
  const { j, add, upgrade } = await fixture();
  const hash = await add('invalid',true,true);
  expect(upgrade().attempts).toEqual([hash]);
  const peer=structuredClone(j.get('1-0'));
  peer.luna.speakerRecovery[0].index=2;
  j.set('1-0',peer);
  expect(()=>upgrade()).toThrow();
});

async function filenameFixture() {
  const state = await fixture();
  const { j, root, doc, add, upgrade } = state;
  await add('invalid');
  const prior = {
    ...upgrade(j.hash, {}, digest('pinned review copy')),
    release: 'c2caf3d5cb1d55272b62f6f13a38eae69f797e37117b89b6408621eb0bf65e56',
  };
  j.set('recovery-upgrade', prior);
  const file = path.join(root, 'recovery-upgrade.json');
  put(file, prior);
  const { plan, launch, workers } = prior;
  const request = { plan, launch, workers, release: release() };
  const attempt = digest('already metered replacement');
  const propose = (tip = j.hash, id = attempt, change = {}, copy) =>
    recoveryUpgrade(doc, j, { ...request, ...change }, tip, copy, id);
  return { ...state, prior, file, attempt, propose };
}

it('binds a local-only filename recovery to the prior immutable receipt and one stopped tip', async () => {
  const { root, j, doc, attempt, prior, file, propose } = await filenameFixture();
  const used = structuredClone(j.used), tip = j.hash;
  const next = propose();
  expect(next).toEqual({
    ...prior, predecessor: digest(prior), stoppedTip: tip, release: release(), filenameAttempt: attempt,
  });
  expect(checkUpgrade(doc, j, next).sharedWorkers).toBe(256);
  expect(j.hash).toBe(tip);
  expect(j.get('filename-upgrade')).toBeUndefined();
  const receipt = path.join(root, 'filename-upgrade.json');
  expect(fs.existsSync(receipt)).toBe(false);
  j.set('filename-upgrade', next); // crash before the sidecar is durable
  expect(() => recoveryUpgrade(doc, j)).toThrow();
  expect(() => propose(tip, digest('different attempt'))).toThrow();
  const restore = () => installRecoveryUpgrade(root, j, propose(tip));
  restore();
  restore();
  expect(j.hash).toBe(digest([tip, 'filename-upgrade', next]));
  expect(j.get('recovery-upgrade')).toEqual(prior);
  expect(readSafe(file)).toEqual(prior);
  expect(readSafe(receipt)).toEqual(next);
  expect(j.used).toEqual(used);
  j.set('status', { level: 1, state: 'started' });
  expect(() => propose(tip)).toThrow();
  expect(() => propose()).toThrow();
  const opened = await Journal.open(root, doc.digest);
  expect(recoveryUpgrade(doc, opened)).toEqual(next);
  fs.writeFileSync(receipt, JSON.stringify({ ...next, filenameAttempt: digest('another') }));
  expect(() => recoveryUpgrade(doc, opened)).toThrow();
  fs.writeFileSync(receipt, JSON.stringify(next));
  fs.writeFileSync(file, JSON.stringify({ ...prior, attempts: [] }));
  expect(() => recoveryUpgrade(doc, opened)).toThrow();
});

it('refuses unbound, stale, mixed-mode or active filename upgrades', async () => {
  const { root, j, doc, prior, attempt, propose, upgrade } = await filenameFixture();
  const tip = j.hash;
  for (const field of ['plan', 'launch', 'workers', 'release'])
    expect(() => propose(tip, attempt, { [field]: 'changed' })).toThrow();
  for (const name of ['not a digest', '', null, prior.attempts[0]])
    expect(() => propose(tip, name)).toThrow();
  expect(() => propose(tip, attempt, {}, prior.reviewCopy)).toThrow();
  expect(() => upgrade()).toThrow();
  expect(() => recoveryUpgrade(doc, j, undefined, tip, undefined, attempt)).toThrow();
  j.set('schedule', { level: 1, active: { luna: 1, meta: 0 } });
  expect(() => propose()).toThrow();
  j.set('schedule', { level: 1, active: { luna: 0, meta: 0 } });
  expect(() => propose(tip)).toThrow();
  j.set('1-5', { meta: { reserve: 400, left: 0, attempts: [{ hash: digest('in flight') }] } });
  expect(() => propose()).toThrow();
  expect(j.get('filename-upgrade')).toBeUndefined();
  expect(fs.existsSync(path.join(root, 'filename-upgrade.json'))).toBe(false);
});

it('rejects orphaned filename receipts and mismatched recovery versions', async () => {
  const { j, root, doc, propose, prior, file } = await filenameFixture();
  const receipt = path.join(root, 'filename-upgrade.json');
  put(receipt, propose());
  expect(() => recoveryUpgrade(doc, j)).toThrow();
  expect(() => propose()).toThrow();
  fs.unlinkSync(receipt);
  const replaced = { ...prior, release: digest('other worker') };
  j.set('recovery-upgrade', replaced);
  fs.writeFileSync(file, JSON.stringify(replaced));
  expect(() => propose()).toThrow();
});
