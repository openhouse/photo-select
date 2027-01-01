import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { digest } from '../src/core/anthropic.js';
import { Journal, put, readSafe } from '../src/pair/journal.js';
import {
  checkUpgrade,
  installWorkingUpgrade,
  previousRuntime,
  release,
  workingBinding,
  workingUpgrade,
} from '../src/pair/speakerUpgrade.js';
import { main } from '../src/pair/cli.js';

const temps = [];
afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function fixture() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'working-upgrade-')));
  temps.push(dir);
  const [root, source, output] = ['workspace', 'source', 'working'].map((name) => {
    const folder = path.join(dir, name);
    fs.mkdirSync(folder, { mode: 0o700 });
    return folder;
  });
  const id = digest('id'),
    launch = digest('launch');
  const doc = {
    digest: id,
    plan: {
      version: 2,
      root,
      inv: { dir: source, level: 1 },
      policy: {
        recurse: true,
        implementation: '63907baea536ea05ae07178ff225e0e9a72c3648a681cd7bc3399d5c4fdae11c',
      },
    },
  };
  const j = await Journal.open(root, id, true);
  const base = { plan: id, launch, workers: 256 };
  const speaker = { ...base, release: '9e695b1f1ba63425265ea3f364731720a31229ec031cc2d735743615f3ab3f6b' };
  const service = {
    ...base,
    release: 'bd897abe01ebafa5ac2d858c3f393146a1b42c0a9246204d1bf210dabde89d26',
    predecessor: digest(speaker),
  };
  const transport = {
    ...base,
    release: '4f065d2b3c1d7b16f6e8485d7686ec6f1ea91a2de5189ae098ce9580ad287124',
    predecessor: digest(service),
    stoppedTip: digest('stop'),
  };
  for (const [k, v] of Object.entries({ speaker, service, transport })) {
    j.set(k + '-upgrade', v);
    put(path.join(root, k + '-upgrade.json'), v);
  }
  j.set('launch', { digest: launch });
  j.set('acceptance', { launchDigest: launch, owner: { plan: id, runtime: previousRuntime } });
  j.set('verification', { mode: 'per-group' });
  j.set('1-9', { luna: { reserve: 481, left: 0, attempts: [{ event: 'uncertain' }], held: 'uncertain' } });
  j.set('schedule', { level: 1, active: { luna: 0, meta: 0 } });
  j.set('status', { level: 1, state: 'paused' });
  const proposal = { ...base, release: release() };
  return { doc, j, root, source, output, proposal, tip: j.hash, transport };
}

it('requires an exact stopped upgrade on the CLI and rejects conflicting recovery modes', async () => {
  const args = [
    'upgrade',
    '--workspace',
    '/missing',
    '--approve',
    'id',
    '--release',
    'r',
    '--workers',
    '256',
    '--working-root',
    '/missing',
  ];
  await expect(main(args)).rejects.toThrow(/stopped tip/);
  await expect(main([...args, '--stopped-tip', 'x', '--service-recovery'])).rejects.toThrow(/stopped tip/);
});

it('binds the private directory identity and refuses aliasing the source, workspace or their children', async () => {
  const { doc, source, output, root } = await fixture();
  fs.symlinkSync(output, output + '-alias');
  fs.mkdirSync(path.join(source, 'nested'), { mode: 0o700 });
  for (const value of [
    root,
    source,
    path.join(source, 'nested'),
    path.dirname(source),
    'relative',
    output + '-alias',
  ])
    expect(() => workingBinding(doc, value)).toThrow();
  const binding = workingBinding(doc, output);
  expect(binding.path).toBe(output);
  fs.chmodSync(output, 0o755);
  expect(() => workingBinding(doc, output)).toThrow();
  fs.renameSync(output, output + '-old');
  fs.mkdirSync(output, { mode: 0o700 });
  expect(workingBinding(doc, output)).not.toEqual(binding);
});

it('refuses live queues, unobserved attempts and stale or different proposals before writing', async () => {
  const { doc, j, proposal, tip, output } = await fixture();
  const upgrade = (hash = j.hash, change = {}) =>
    workingUpgrade(doc, j, { ...proposal, ...change }, hash, output);
  for (const change of [{ workers: 1 }, { launch: 'other' }, { plan: 'other' }, { release: 'other' }])
    expect(() => upgrade(tip, change)).toThrow();
  j.set('schedule', { level: 1, active: { luna: 0, meta: 1 } });
  expect(() => upgrade()).toThrow();
  j.set('schedule', { level: 1, active: { luna: 0, meta: 0 } });
  expect(() => upgrade(tip)).toThrow();
  j.set('status', { level: 1, state: 'started' });
  expect(() => upgrade()).toThrow();
  j.set('status', { level: 1, state: 'paused' });
  j.set('1-8', { luna: { reserve: 481, left: 0, attempts: [{ hash: 'in flight' }] } });
  expect(() => upgrade()).toThrow();
  expect(j.get('working-upgrade')).toBeUndefined();
});

it('recovers a stopped handoff once, preserves uncertain spend and rechecks both receipts on resume', async () => {
  const { doc, j, proposal, tip, output, root, transport } = await fixture();
  const upgrade = () => workingUpgrade(doc, j, proposal, tip, output);
  const rev = upgrade();
  expect(checkUpgrade(doc, j, rev).sharedWorkers).toBe(256);
  expect(rev.working.path).toBe(output);
  expect(rev.predecessor).toBe(digest(transport));
  expect(j.hash).toBe(tip);
  j.set('working-upgrade', rev);
  const installed = j.hash;
  expect(() => workingUpgrade(doc, j)).toThrow();
  installWorkingUpgrade(root, j, upgrade());
  expect(j.hash).toBe(installed);
  expect(readSafe(path.join(root, 'working-upgrade.json'))).toEqual(rev);
  j.set('status', { level: 1, state: 'started' });
  expect(() => upgrade()).toThrow();
  const opened = await Journal.open(root, doc.digest);
  expect(workingUpgrade(doc, opened)).toEqual(rev);
  expect(opened.used.luna).toEqual({ micros: 481, requests: 1 });
  fs.renameSync(output, output + '-old');
  fs.mkdirSync(output, { mode: 0o700 });
  expect(() => workingUpgrade(doc, opened)).toThrow();
  fs.rmdirSync(output);
  fs.renameSync(output + '-old', output);
  fs.writeFileSync(path.join(root, 'transport-upgrade.json'), '{}');
  expect(() => workingUpgrade(doc, opened)).toThrow();
});

it('cannot lock the launch to an unrelated selection or a different staged plan', async () => {
  const { doc, output, j, tip, proposal } = await fixture();
  const upgrade = () => workingUpgrade(doc, j, proposal, tip, output);
  const bind = () => workingBinding(doc, output, true);
  fs.writeFileSync(path.join(output, 'unrelated.jpg'), 'unrelated');
  expect(bind).toThrow();
  expect(upgrade).toThrow();
  const meta = path.join(output, '.pair-working');
  fs.mkdirSync(meta, { mode: 0o700 });
  const { dev, ino } = workingBinding(doc, output);
  const stamp = { id: doc.digest, level: 1, root: dev + ':' + ino };
  const file = path.join(meta, 'root.json');
  put(file, { ...stamp, id: digest('other') });
  expect(upgrade).toThrow();
  fs.writeFileSync(file, JSON.stringify(stamp));
  expect(upgrade().working).toEqual(bind());
  expect(j.hash).toBe(tip);
});

it('rejects malformed intake approval and replacement-intake combinations before opening any workspace', async () => {
  const args = ['resume', '--workspace', '/missing', '--approve-intake'];
  await expect(main([...args, 'bad'])).rejects.toThrow(/intake digest/);
  await expect(main([...args, digest('ok'), '--replace', digest('replace')])).rejects.toThrow(
    /intake digest/
  );
});

it('launches a fresh approved v2 selection in an independent sibling and refuses redirection on resume', async () => {
  const { default: sharp } = await import('sharp');
  const { reply } = await import('./helpers/pairReply.js');
  const { vi } = await import('vitest');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'working-launch-')));
  temps.push(root);
  vi.stubEnv('PHOTO_SELECT_PEOPLE_DIR', path.join(root, 'people'));
  const source = path.join(root, 'original'),
    ws = path.join(root, 'workspace'),
    output = path.join(root, 'working');
  const config = path.join(root, 'policy.json'),
    review = path.join(root, 'review.json');
  const terms = ['--accept-private-inputs', '--accept-retention', '--allow-cold', '--allow-repair'];
  const confirm = '--confirm-editorial-review';
  let calls = 0;
  const env = {
    key: 'offline-testing',
    fetcher: async (url, request) => {
      const luna = url.includes('openai.com'),
        body = JSON.parse(request.body);
      const files = (luna ? body.input.at(-1) : body.messages[1]).content
        .filter((x) => x.text?.startsWith('{"filename"'))
        .map((x) => JSON.parse(x.text).filename);
      calls++;
      return reply(
        luna,
        files,
        JSON.stringify({
          minutes: [{ speaker: 'A', text: 'What else?' }],
          decisions: files.map((filename) => ({ filename, decision: 'aside', reason: 'Distance' })),
        })
      );
    },
  };
  const command = (cmd, ...options) => main([cmd, '--workspace', ws, ...options], env);
  const paid = (cmd, hash, ...options) => command(cmd, '--approve', hash, ...terms, ...options);
  try {
    fs.mkdirSync(source);
    const jpg = await sharp({ create: { width: 11, height: 13, channels: 3, background: 'pink' } })
      .jpeg()
      .toBuffer();
    for (let i = 0; i < 11; i++) fs.writeFileSync(path.join(source, i + '.jpg'), jpg);
    put(config, {
      version: 2,
      accounts: { luna: 'l', meta: 'm' },
      budgetUsd: 10,
      requestLimit: 32,
      workers: { luna: 3, meta: 2, shared: 3 },
      rounds: 2,
      pilot: { groups: 1, budgetUsd: 1, requestLimit: 4 },
      editorial: { minGain: 1, maxExtraUsd: 10, maxReviews: 50 },
    });
    const plan = await command(
      'plan',
      '--dir',
      source,
      '--policy',
      config,
      '--schedule',
      'auto',
      '--basis',
      'fresh',
      '--no-people',
      '--curators',
      'A, B'
    );
    await command('takeover', '--approve', plan.digest);
    await paid('pilot', (await command('ready')).pilotDigest);
    const { reviewDigest } = await command('ready');
    put(review, {
      reviewDigest,
      blind: true,
      untouched: true,
      independent: true,
      evidenceSha256: digest('fixture'),
      reviewed: 40,
      extraUsd: 2,
      baseline: 8,
      random: 9,
      paired: 11,
    });
    await paid('approve', reviewDigest, confirm, '--review', review);
    const { launchDigest } = await command('ready');
    await expect(paid('run', launchDigest, confirm, '--working-root', source)).rejects.toThrow();
    expect(calls).toBe(2);
    expect((await paid('run', launchDigest, confirm, '--working-root', output)).state).toBe('complete');
    expect(calls).toBe(4);
    await expect(
      paid('resume', launchDigest, confirm, '--working-root', output + '-other')
    ).rejects.toThrow();
    expect((await paid('resume', launchDigest, confirm)).state).toBe('complete');
    expect(calls).toBe(4);
    const names = (dir) =>
      fs
        .readdirSync(dir)
        .filter((name) => name.endsWith('.jpg'))
        .sort();
    expect(names(source)).toHaveLength(11);
    expect(names(output)).toHaveLength(0);
    expect(names(path.join(output, '_level-001'))).toEqual(names(source));
    expect(names(path.join(output, '_aside'))).toEqual(names(source));
    expect(fs.existsSync(path.join(output, '_keep', '_level-002'))).toBe(false);
  } finally {
    vi.unstubAllEnvs();
  }
}, 30000);
