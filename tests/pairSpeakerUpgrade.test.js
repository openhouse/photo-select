import { expect, it } from 'vitest';
import { digest } from '../src/core/anthropic.js';
import { createWire, readWire } from '../src/pair/wire.js';
import { speakerPatch, workerPolicy } from '../src/pair/speakerUpgrade.js';
import { reply } from './helpers/pairReply.js';

it('restores only a last, paid, unambiguous label hold with the original votes, cost and ID', async () => {
  const key = '1-7',
    id = digest('plan'),
    files = ['a.jpg'];
  const group = {
    roster: ['Prof. Kim Lear'],
    items: [{ filename: files[0], dataUrl: 'data:image/jpeg;base64,YQ==', people: [] }],
  };
  const { request, ...wire } = await createWire({ group, role: 'luna', context: 'test' });
  const decisions = [{ filename: files[0], decision: 'aside', reason: 'Timing' }];
  const make = async (speaker) =>
    (await reply(true, files, JSON.stringify({ minutes: [{ speaker, text: 'Next?' }], decisions }))).json();
  const raw = await make('Prof. Lear');
  const hash = digest([id, key, 'luna', wire.requestHash, 0]);
  const attempt = {
    hash,
    rawHash: digest(raw),
    responseId: digest(['luna', raw.id]),
    event: 'invalid',
    micros: readWire(wire, raw).costMicros,
  };
  const s = { attempts: [attempt], wire, held: 'invalid', left: 0 };
  const spec = { id, key, role: 'luna', roster: group.roster, files, requestHash: wire.requestHash };
  const patch = speakerPatch(spec, s, raw);
  expect(patch).toMatchObject({
    decisions,
    receipt: { hash, rawHash: digest(raw), requestHash: wire.requestHash },
    attempts: [attempt],
    speakerRecovery: [{ turn: 0, index: 0 }],
  });
  expect(patch.held).toBeUndefined();
  expect(s.held).toBe('invalid');
  expect(speakerPatch(spec, patch, raw)).toBeNull();
  for (const value of [{ held: 'uncertain' }, { adopted: true }, { held: 'duplicate' }, { left: 1 }])
    expect(speakerPatch(spec, { ...s, ...value }, raw)).toBeNull();
  for (const value of [{ hash: id }, { rawHash: id }, { responseId: id }, { micros: 1 }])
    expect(() => speakerPatch(spec, { ...s, attempts: [{ ...attempt, ...value }] }, raw)).toThrow();
  for (const value of [{ files: ['b.jpg'] }, { roster: ['Lear'] }, { requestHash: id }])
    expect(() => speakerPatch({ ...spec, ...value }, s, raw)).toThrow();
  for (const name of ['Someone Else', 'Prof. Kim Lear']) {
    const alt = await make(name);
    const a = { ...attempt, rawHash: digest(alt), responseId: digest(['luna', alt.id]) };
    expect(speakerPatch(spec, { ...s, attempts: [a] }, alt)).toBeNull();
  }
});

it('binds workers only to a reviewed plan and release and preserves the original caps', () => {
  const policy = {
    sharedWorkers: 64,
    workers: { luna: 64, meta: 64 },
    caps: { total: { micros: 1234, requests: 19 } },
  };
  const upgrade = { plan: digest('plan'), workers: 256, release: digest('release') };
  const effective = workerPolicy(policy, upgrade, upgrade.plan, upgrade.release);
  expect(effective).toEqual({ ...policy, sharedWorkers: 256, workers: { luna: 256, meta: 256 } });
  expect(policy.sharedWorkers).toBe(64);
  for (const v of [{ workers: 257 }, { workers: 0 }, { plan: 'bad' }, { release: 'bad' }, { workers: '256' }])
    expect(() => workerPolicy(policy, { ...upgrade, ...v }, upgrade.plan, upgrade.release)).toThrow();
});

it('rejects an unbound upgrade and refuses release drift on the original approval', async () => {
  const { main } = await import('../src/pair/cli.js');
  await expect(main(['upgrade', '--workspace', '/missing', '--workers', '256'])).rejects.toThrow(
    /Specify the original plan/
  );
  const { checkUpgrade, previousRuntime, release } = await import('../src/pair/speakerUpgrade.js');
  const id = digest('x'),
    launch = digest('launch');
  const doc = {
    digest: id,
    plan: {
      version: 2,
      policy: { implementation: '63907baea536ea05ae07178ff225e0e9a72c3648a681cd7bc3399d5c4fdae11c' },
    },
  };
  const records = {
    acceptance: { owner: { runtime: previousRuntime, plan: id }, launchDigest: launch },
    launch: { digest: launch },
    verification: { mode: 'per-group' },
  };
  const j = { get: (k) => records[k] },
    rev = { plan: id, launch, workers: 256, release: release() };
  expect(checkUpgrade(doc, j, rev).sharedWorkers).toBe(256);
  for (const v of [{ plan: 'x' }, { launch: 'x' }, { release: 'x' }])
    expect(() => checkUpgrade(doc, j, { ...rev, ...v })).toThrow();
  records.acceptance.owner.runtime = digest('foreign');
  expect(() => checkUpgrade(doc, j, rev)).toThrow();
});

it.each([true, false])('binds one service upgrade and keeps uncertain charges (interrupted=%s)', async interrupted => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { Journal, put, readSafe } = await import('../src/pair/journal.js');
  const { serviceUpgrade, installServiceUpgrade, release } = await import('../src/pair/speakerUpgrade.js');
  const root = mkdtempSync(tmpdir() + '/service-upgrade-');
  try {
    const plan = digest('plan'), launch = digest('launch');
    const j = await Journal.open(root, plan, true);
    const prior = { plan, launch, workers: 256,
      release: '9e695b1f1ba63425265ea3f364731720a31229ec031cc2d735743615f3ab3f6b' };
    const proposal = { ...prior, release: release() };
    const issue = { reserve: 100, left: 0, held: 'uncertain', attempts: [{ hash: 'a', event: 'uncertain' }] };
    const active = { luna: 0, meta: 0 }, pauses = { luna: 'service', meta: 'service' };
    j.set('status', { state: 'service', level: 1 });
    j.set('schedule', { level: 1, active, pauses });
    j.set('1-2', { luna: issue });
    expect(() => serviceUpgrade(root, j, proposal)).toThrow();
    j.set('speaker-upgrade', prior);
    expect(() => serviceUpgrade(root, j, proposal)).toThrow();
    put(root + '/speaker-upgrade.json', prior);
    for (const change of [{ plan: 'other' }, { launch: 'other' }, { workers: 64 }, { release: 'other' }])
      expect(() => serviceUpgrade(root, j, { ...proposal, ...change })).toThrow();
    j.set('schedule', { level: 1, active, pauses: { ...pauses, luna: 'cache' } });
    expect(() => serviceUpgrade(root, j, proposal)).toThrow();
    j.set('schedule', { level: 1, active: { ...active, meta: 1 }, pauses });
    expect(() => serviceUpgrade(root, j, proposal)).toThrow();
    j.set('schedule', { level: 1, active, pauses });
    j.set('1-3', { luna: { ...issue, attempts: [{ hash: 'b' }] } });
    expect(() => serviceUpgrade(root, j, proposal)).toThrow();
    j.set('1-3', { luna: { ...issue, attempts: [{ hash: 'b', event: 'uncertain' }] } });
    const before = j.hash;
    const upgrade = serviceUpgrade(root, j, proposal);
    expect(upgrade).toEqual({ ...proposal, predecessor: digest(prior) });
    expect(j.hash).toBe(before);
    expect(serviceUpgrade(root, j)).toBeUndefined();
    if (interrupted) {
      j.set('service-upgrade', upgrade); // Crash before the receipt is written.
      expect(() => serviceUpgrade(root, j)).toThrow();
    } else installServiceUpgrade(root, j, upgrade);
    const tip = j.hash;
    installServiceUpgrade(root, j, serviceUpgrade(root, j, proposal));
    expect(j.hash).toBe(tip);
    const opened = await Journal.open(root, plan);
    expect(serviceUpgrade(root, opened)).toEqual(upgrade);
    expect(readSafe(root + '/speaker-upgrade.json')).toEqual(prior);
    expect(opened.get('speaker-upgrade')).toEqual(prior);
    expect(opened.get('1-2').luna).toEqual(issue);
    expect(opened.used.luna).toEqual({ micros: 200, requests: 2 });
    opened.set('status', { level: 1, state: 'started' });
    expect(serviceUpgrade(root, opened)).toEqual(upgrade);
    expect(() => serviceUpgrade(root, opened, proposal)).toThrow();
    opened.set('speaker-upgrade', { ...prior, release: 'changed' });
    expect(() => serviceUpgrade(root, opened)).toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('links transport recovery to the exact drained tip and a new uncertain intent after service recovery', async () => {
  const { mkdtempSync, rmSync, unlinkSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { Journal, put, readSafe } = await import('../src/pair/journal.js');
  const { serviceUpgrade, installServiceUpgrade, release } = await import('../src/pair/speakerUpgrade.js');
  const root = mkdtempSync(tmpdir() + '/transport-upgrade-');
  try {
    const plan = digest('plan'), launch = digest('launch');
    const j = await Journal.open(root, plan, true);
    const prior = { plan, launch, workers: 256,
      release: '9e695b1f1ba63425265ea3f364731720a31229ec031cc2d735743615f3ab3f6b' };
    const service = { ...prior, release: 'bd897abe01ebafa5ac2d858c3f393146a1b42c0a9246204d1bf210dabde89d26',
      predecessor: digest(prior) };
    const proposal = { ...prior, release: release() };
    const issue = { reserve: 100, left: 0, held: 'uncertain', attempts: [{ hash: 'a', event: 'uncertain' }] };
    j.set('1-2', { meta: issue });
    for (const [key, value] of [['speaker-upgrade', prior], ['service-upgrade', service]]) {
      j.set(key, value);
      put(root + '/' + key + '.json', value);
    }
    const stopped = { level: 1, active: { luna: 0, meta: 0 }, pauses: {} };
    j.set('schedule', stopped);
    j.set('status', { state: 'reconcile', level: 1 });
    const upgrade = (tip = j.hash, change = {}) => serviceUpgrade(root, j, { ...proposal, ...change }, tip);
    expect(() => upgrade()).toThrow();
    j.set('1-3', { meta: { reserve: 100, left: 0, attempts: [{ hash: 'b' }] } });
    expect(() => upgrade()).toThrow();
    j.set('1-3', { meta: { ...issue, attempts: [{ hash: 'b', event: 'uncertain' }] } });
    j.set('schedule', { ...stopped, pauses: { luna: 'cache' } });
    expect(() => upgrade()).toThrow();
    j.set('schedule', stopped);
    j.set('status', { state: 'reconcile', level: 1 });
    const tip = j.hash;
    for (const change of [{ launch: 'other' }, { workers: 64 }, { release: 'other' }])
      expect(() => upgrade(tip, change)).toThrow();
    expect(() => upgrade(digest('other'))).toThrow();
    expect(() => serviceUpgrade(root, j)).toThrow();
    const rev = upgrade();
    expect(rev).toEqual({ ...proposal, predecessor: digest(service), stoppedTip: tip });
    expect(j.hash).toBe(tip);
    installServiceUpgrade(root, j, rev);
    const upgraded = j.hash;
    expect(upgraded).not.toBe(tip);
    unlinkSync(root + '/transport-upgrade.json');
    expect(() => serviceUpgrade(root, j)).toThrow();
    installServiceUpgrade(root, j, upgrade(tip));
    expect(j.hash).toBe(upgraded);
    expect(serviceUpgrade(root, j)).toEqual(rev);
    expect(readSafe(root + '/service-upgrade.json')).toEqual(service);
    expect(j.get('service-upgrade')).toEqual(service);
    expect(j.used.meta).toEqual({ micros: 200, requests: 2 });
    j.set('status', { state: 'started', level: 1 });
    expect(serviceUpgrade(root, j)).toEqual(rev);
    expect(() => upgrade(tip)).toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
