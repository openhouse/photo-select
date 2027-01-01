import { afterEach, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { digest } from '../src/core/anthropic.js';
import { checkPlan, loadPlan, runtimeDigest } from '../src/pair/plan.js';
import { main } from '../src/pair/cli.js';
import { DEFAULT_PROMPT_PATH } from '../src/templates.js';
import { reply } from './helpers/pairReply.js';

const terms = ['--accept-private-inputs', '--accept-retention', '--allow-cold', '--allow-repair'];
const confirm = '--confirm-editorial-review';
const json = (file, value) => writeFile(file, JSON.stringify(value), { mode: 0o600 });
let root, source, archive, sent, names, groups, hooks;

// The first three Flex groups form the pilot. Even the invalid JPEG matches the manifest and filing.
async function fixture(bad = 30, length = 31) {
  names = Array.from({ length }, (_, i) => 'frame-' + (length - 1 - i) + '.jpg');
  hooks = {};
  groups = [0, 10, 20].map((i) => names.slice(i, i + 10));
  root = await realpath(await mkdtemp(path.join(tmpdir(), 'pair-pilot-first-')));
  vi.stubEnv('PHOTO_SELECT_PEOPLE_DIR', path.join(root, 'people'));
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(Error('Unexpected network request')));
  source = path.join(root, 'photos');
  archive = path.join(source, '_level-001');
  sent = { luna: [], meta: [] };
  const batch = path.join(archive, '.batch');
  await mkdir(batch, { recursive: true });
  const create = { width: 12, height: 10, channels: 3, background: 'gray' };
  const jpeg = await sharp({ create }).jpeg().toBuffer();
  const manifest = {};
  for (const [i, name] of names.entries()) {
    const bytes = i !== bad ? jpeg : length === 31 ? Buffer.from('invalid JPEG') : jpeg.subarray(0, -50);
    manifest[name] = { sha256: digest(bytes), size: bytes.length };
    for (const dir of [source, archive]) await writeFile(path.join(dir, name), bytes);
  }
  await json(path.join(archive, '.manifest.json'), manifest);
  await writeFile(path.join(archive, '.ok'), '');
  const queue = names.map((name) => path.join(source, name));
  const template = await readFile(DEFAULT_PROMPT_PATH, 'utf8');
  const flex = digest(['gpt-6-luna', 'max', 'high', ['A'], '', template]);
  await json(path.join(batch, 'queued-order-v1.json'), { flex, batchSize: 10, queue, orderHash: digest(queue) });
}
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

function call(command, ...args) {
  return main([command, '--workspace', path.join(root, 'work'), ...args], {
    ...hooks, key: 'fixture',
    fetcher: async (url, init) => {
      const body = JSON.parse(init.body);
      const luna = url.includes('api.openai.com');
      const files = (luna ? body.input.at(-1) : body.messages[1]).content
        .filter((c) => c.text?.startsWith('{"filename"'))
        .map((c) => JSON.parse(c.text).filename);
      sent[luna ? 'luna' : 'meta'].push(files);
      if (hooks.onSend) await hooks.onSend(body);
      return reply(luna, files);
    },
  });
}
async function plan(options = { pilotFirst: true }) {
  const policy = path.join(root, 'policy.json');
  await json(policy, {
    version: 2, rounds: 1,
    accounts: { luna: 'local-a', meta: 'local-b' },
    priorAccount: 'local-a',
    budgetUsd: 10, requestLimit: 32,
    workers: { luna: 1, meta: 1, shared: 2 },
    pilot: { groups: 3, budgetUsd: 2, requestLimit: 12 },
    editorial: { minGain: 1, maxExtraUsd: 1, maxReviews: 50 },
    ...options,
  });
  return call('plan', '--dir', source, '--basis', 'catch-up', '--policy', policy, '--no-people', '--curators', 'A');
}

async function runPilot(options) {
  const p = await plan(options);
  expect(p).toMatchObject({
    state: 'planned', pilotFirst: true, photos: names.length, groups: Math.ceil(names.length / 10),
    pilotGroups: 3, pendingPhotos: names.length - 30,
  });
  expect((await call('takeover', '--approve', p.digest)).state).toBe('owned');
  const ready = await call('ready');
  expect(ready.state).toBe('PILOT_ONLY');
  expect(sent).toEqual({ luna: [], meta: [] });
  const result = await call('pilot', '--approve', ready.pilotDigest, ...terms);
  expect(result).toMatchObject({ state: 'pilot-complete', filedGroups: 3, filedPhotos: 30 });
  const held = await call('ready');
  expect(held).toMatchObject({ state: 'HOLD', next: expect.stringMatching(/verif/i) });
  expect(held.command).toBeUndefined();
  expect(sent).toEqual({ luna: groups, meta: groups });
  expect(held.reviewDigest).toBeUndefined();
  return p.digest;
}

async function reviewFile(reviewDigest) {
  const review = path.join(root, 'review.json');
  await json(review, {
    reviewDigest, evidenceSha256: digest('fixture'),
    blind: true, untouched: true, independent: true,
    reviewed: 30, extraUsd: 0, baseline: 8, random: 9, paired: 11,
  });
  return review;
}

it('sends only the three verified pilot groups and refuses promotion past a bad tail', async () => {
  await fixture();
  const reviewDigest = await runPilot();
  const review = await reviewFile(reviewDigest);
  await expect(
    call('approve', '--approve', reviewDigest, ...terms, confirm, '--review', review)
  ).rejects.toThrow(/verif/i);
  await expect(call('verify')).rejects.toThrow(digest(names[30]));
  expect((await call('ready')).state).toBe('HOLD');
  expect(sent).toEqual({ luna: groups, meta: groups });
});

it('requires intact local verification before accepting an independent review', async () => {
  await fixture(-1);
  await runPilot();
  await expect(call('verify')).resolves.toMatchObject({ state: 'verified', photos: 31, groups: 4 });
  const review = await call('ready');
  expect(review).toMatchObject({ state: 'HOLD', reviewDigest: expect.stringMatching(/^[a-f0-9]{64}$/) });
  expect(review.next).toMatch(/blind/i);
  await json(path.join(root, 'work', 'full-verification.json'), {});
  const held = await call('ready');
  expect(held).toMatchObject({ state: 'HOLD', next: expect.stringMatching(/verif/i) });
  expect(held.reviewDigest).toBeUndefined();
  expect(held.command).toBeUndefined();
  expect(sent).toEqual({ luna: groups, meta: groups });
});

it('accepts the same ordinary Flex order with an intact tail in a standard plan', async () => {
  await fixture(-1);
  await expect(plan({})).resolves.toMatchObject({ state: 'planned', photos: 31, groups: 4 });
  expect(sent).toEqual({ luna: [], meta: [] });
});

it.each([['standard', 30], ['pilot-first', 0]])('rejects corrupt inputs required in %s mode', async (mode, bad) => {
  await fixture(bad);
  const ordinary = mode === 'standard';
  await expect(plan(ordinary ? {} : undefined)).rejects.toThrow(ordinary ? /unsupported image format/i : digest(names[bad]));
  expect(sent).toEqual({ luna: [], meta: [] });
});

it.each(['source', 'archive'])('checks pilot bytes in the %s against the manifest', async (where) => {
  await fixture();
  await writeFile(path.join(where === 'source' ? source : archive, names[0]), 'changed');
  await expect(plan()).rejects.toMatchObject({ code: 'PAIR_INPUT_HELD' });
  expect(sent).toEqual({ luna: [], meta: [] });
});

it('detects a changed filing outside the pilot before taking ownership', async () => {
  await fixture();
  const p = await plan();
  expect(p.state).toBe('planned');
  await writeFile(path.join(source, names[30]), 'changed');
  await expect(call('takeover', '--approve', p.digest)).rejects.toThrow();
  expect(sent).toEqual({ luna: [], meta: [] });
});

it('consumes pilot receipts exactly once after verification and a separate mock editorial acceptance', async () => {
  await fixture(-1);
  await runPilot();
  await call('verify');
  const { reviewDigest } = await call('ready');
  const review = await reviewFile(reviewDigest);
  await call('approve', '--approve', reviewDigest, ...terms, confirm, '--review', review);
  const { state, launchDigest } = await call('ready');
  expect(state).toBe('READY');
  const run = await call('run', '--approve', launchDigest, ...terms, confirm);
  expect(run.filedPhotos).toBe(31);
  for (const lane of Object.values(sent)) expect(lane.flat()).toEqual(names);
  await json(path.join(root, 'work', 'full-verification.json'), {});
  await expect(call('resume', '--approve', launchDigest, ...terms, confirm)).rejects.toThrow(/verification/);
  for (const lane of Object.values(sent)) expect(lane).toHaveLength(4);
});

it('requires explicit approval to skip a whole undecodable group and files all other groups once', async () => {
  await fixture(34, 51);
  await runPilot({ pilotFirst: true, rounds: 2 });
  const holds = { heldGroups: 1, heldPhotos: 10 };
  await expect(call('verify', '--isolate-decode-errors')).resolves.toMatchObject({
    state: 'verified-with-holds', ...holds, eligiblePhotos: 41,
  });
  const review = await call('ready');
  expect(review).toMatchObject({ state: 'HOLD', ...holds, reviewDigest: expect.stringMatching(/^[a-f0-9]{64}$/) });
  const args = ['--approve', review.reviewDigest, '--review', await reviewFile(review.reviewDigest), ...terms];
  await expect(call('approve', ...args, confirm)).rejects.toThrow(/hold/i);
  await expect(call('approve', ...args, '--accept-image-holds')).rejects.toThrow(/editorial/i);
  await call('approve', ...args, confirm, '--accept-image-holds');
  const ready = await call('ready');
  expect(ready).toMatchObject({ state: 'READY', ...holds });
  await checkImageReview(ready.launchDigest);
});

async function checkImageReview(launchDigest) {
  expect(sent).toEqual({ luna: groups, meta: groups });
  const eligible = [...groups, names.slice(40, 50), names.slice(50)];
  for (const command of ['run', 'resume']) {
    const result = await call(command, '--approve', launchDigest, ...terms, confirm);
    expect(result).toMatchObject({ state: 'image-review-required', heldGroups: 1, heldPhotos: 10, filedGroups: 5, filedPhotos: 41,
      backlogPhotos: 0, readers: { luna: { queuedPhotos: 0 }, meta: { queuedPhotos: 0 } } });
    for (const file of ['level-001/seal.json', 'level-001/votes/3.json', 'level-002/order.json'])
      await expect(readFile(path.join(root, 'work', file))).rejects.toMatchObject({ code: 'ENOENT' });
    if (result.verificationMode === 'per-group')
      expect(result).toMatchObject({ checkedGroups: 6, pendingPhotos: 0, pendingGroups: 0 });
    expect(result.schedule).toMatchObject({ independentReaders:true, advanceLimit:null });
    // The original pilot stays in sequence. Independent readers may dispatch
    // the shorter remaining group first. Hash each ordered group separately.
    for (const lane of [sent.luna, sent.meta]) {
      expect(lane.slice(0, groups.length)).toEqual(groups);
      expect(lane.slice(groups.length).map(digest).sort()).toEqual(
        eligible.slice(groups.length).map(digest).sort()
      );
    }
  }
}

it.each(['checkpoint', 'dispatch'])('isolates the bad group found at %s in per-group mode', async (stage) => {
  await fixture(34, 51);
  await runPilot({ pilotFirst: true, rounds: 2 });
  const flag = '--isolate-decode-errors';
  const known = stage === 'checkpoint';
  if (known) {
    const stop = new AbortController();
    hooks = { signal: stop.signal, progress: ({ checkedGroups }) => { if (checkedGroups === 1) stop.abort(); } };
    await expect(call('verify', flag, '--first-group', '4')).rejects.toThrow(/abort/i);
    hooks = {};
  }
  const counts = known ? { checkedGroups: 4, pendingGroups: 2, heldGroups: 1 }
    : { checkedGroups: 3, pendingGroups: 3, heldGroups: 0 };
  await expect(call('verify', flag, '--per-group')).resolves.toMatchObject({ state: 'per-group-ready', ...counts });
  const review = await call('ready');
  expect(review).toMatchObject({ state: 'HOLD', verificationMode: 'per-group', ...counts,
    reviewDigest: expect.stringMatching(/^[a-f0-9]{64}$/) });
  const args = ['--approve', review.reviewDigest, '--review', await reviewFile(review.reviewDigest), ...terms, confirm];
  if (known) {
    await expect(call('approve', ...args, '--accept-per-group')).rejects.toThrow(/hold/i);
    args.push('--accept-image-holds');
  }
  await expect(call('approve', ...args)).rejects.toThrow(/per-group/i);
  await call('approve', ...args, '--accept-per-group');
  const ready = await call('ready');
  expect(ready).toMatchObject({ state: 'READY', verificationMode: 'per-group' });
  await checkImageReview(ready.launchDigest);
});

it('requires isolation and rejects a changed pending filing before either reader sends', async () => {
  await fixture(-1);
  await runPilot();
  await expect(call('verify', '--per-group')).rejects.toThrow(/isolate-decode-errors/i);
  await call('verify', '--isolate-decode-errors', '--per-group');
  const { reviewDigest } = await call('ready');
  const { launchDigest } = await call('approve', '--approve', reviewDigest, '--review', await reviewFile(reviewDigest),
    ...terms, confirm, '--accept-per-group');
  await writeFile(path.join(source, names[30]), 'changed');
  await expect(call('run', '--approve', launchDigest, ...terms, confirm)).rejects.toMatchObject({ code: 'PAIR_INPUT_HELD' });
  expect(sent).toEqual({ luna: groups, meta: groups });
});

it('rejects source drift even in a group with a decode error when isolation is enabled', async () => {
  await fixture(34, 51);
  await runPilot();
  await writeFile(path.join(source, names[39]), 'changed');
  await expect(call('verify', '--isolate-decode-errors')).rejects.toMatchObject({ code: 'PAIR_INPUT_HELD' });
  expect((await call('ready')).reviewDigest).toBeUndefined();
  expect(sent).toEqual({ luna: groups, meta: groups });
});

it('resumes an interrupted scan without promoting a partial checkpoint or repeating its pilot', async () => {
  await fixture(34, 51);
  const id = await runPilot();
  const flag = '--isolate-decode-errors';
  await expect(call('verify', flag, '--upgrade-plan', digest('other'))).rejects.toThrow(/original plan/);
  const stop = new AbortController();
  hooks = { signal: stop.signal, progress: () => stop.abort() };
  await expect(call('verify', flag, '--first-group', '4')).rejects.toThrow(/abort/i);
  hooks = {};
  expect(await call('ready')).toMatchObject({ state: 'HOLD', checkedGroups: 1, heldPhotos: 10,
    next: expect.stringContaining(flag) });
  await expect(call('verify')).rejects.toThrow(/resume/);
  expect(await call('verify', flag)).toMatchObject({ checkedGroups: 6, heldGroups: 1,
    imageHolds: [{ group: 4, ids: names.slice(30, 40).map(digest), errors: [{ id: digest(names[34]) }] }] });
  const review = await call('ready');
  expect(review).toMatchObject({ digest: id, firstLevel: { meta: { requests: 5, newPhotos: 41 } },
    remaining: { luna: { requests: 2 }, meta: { requests: 2 } } });
  const file = path.join(root, 'work', 'full-verification.json');
  const evidence = JSON.parse(await readFile(file));
  await json(file, { ...evidence, holds: [] });
  expect((await call('ready')).reviewDigest).toBeUndefined();
  expect(sent).toEqual({ luna: groups, meta: groups });
});

it('limits compatibility to the exact predecessor and pins the successor while verifying', async () => {
  await fixture(-1);
  await plan();
  const { plan: p } = loadPlan(path.join(root, 'work'));
  p.runtime = '2544a189b10d8af0ba020dc96a5e8acc6da3b46c563b53a235caa48df5af13bb';
  const scan = { from: p.runtime, to: runtimeDigest() };
  expect(() => checkPlan(p)).toThrow(/implementation/);
  expect(() => checkPlan(p, scan)).not.toThrow();
  expect(() => checkPlan(p, { ...scan, to: digest('drift') })).toThrow(/implementation/);
  p.runtime = digest('unreviewed');
  expect(() => checkPlan(p, { ...scan, from: p.runtime })).toThrow(/implementation/);
});

it('keeps unclassified image errors fatal even with isolation enabled', async () => {
  await fixture();
  await runPilot();
  await expect(call('verify', '--isolate-decode-errors')).rejects.toThrow(digest(names[30]));
  expect((await call('ready')).reviewDigest).toBeUndefined();
});

it('persists both per-group requests before the first send and resumes only the missing reader', async () => {
  const { Journal } = await import('../src/pair/journal.js');
  await fixture(-1);
  const id = await runPilot({ pilotFirst: true, workers: { luna: 1, meta: 1, shared: 1 } });
  await call('verify', '--isolate-decode-errors', '--per-group');
  const { reviewDigest } = await call('ready');
  const { launchDigest } = await call('approve', '--approve', reviewDigest, '--review', await reviewFile(reviewDigest),
    ...terms, confirm, '--accept-per-group');
  const args = ['--approve', launchDigest, ...terms, confirm];
  const journal = () => Journal.open(path.join(root, 'work'), id);
  expect((await journal()).get('group-check-3')).toBeUndefined();
  const stop = new AbortController();
  let evidence, firstBody, secondBody;
  hooks = {
    signal: stop.signal,
    async onSend(body) {
      firstBody = body;
      evidence = (await journal()).get('group-check-3');
      stop.abort();
    },
  };
  await expect(call('run', ...args)).resolves.toMatchObject({ state: 'paused', filedGroups: 3 });
  const all = [...groups, names.slice(30)];
  expect(sent).toEqual({ luna: all, meta: groups });
  const image = firstBody.input.at(-1).content.find(c => c.type === 'input_image');
  const jpeg = Buffer.from(image.image_url.split(',')[1], 'base64');
  expect(evidence).toMatchObject({ rows: [{ index: 3, images: [[digest(jpeg), jpeg.length]],
    pair: [digest(firstBody), expect.stringMatching(/^[a-f0-9]{64}$/)] }] });
  const paused = (await journal()).get('1-3');
  expect(paused.luna.receipt.requestHash).toBe(digest(firstBody));
  expect(paused.meta.attempts).toHaveLength(0);

  hooks = { onSend(body) { secondBody = body; } };
  await expect(call('resume', ...args)).resolves.toMatchObject({ state: 'complete', filedPhotos: 31 });
  expect(sent).toEqual({ luna: all, meta: all });
  expect(evidence.rows[0].pair[1]).toBe(digest(secondBody));
  const done = await journal();
  expect(done.get('group-check-3')).toEqual(evidence);
  expect(done.get('1-3').luna).toEqual(paused.luna);
  expect(done.get('1-3').meta.receipt.requestHash).toBe(digest(secondBody));
});

it('only carries an incomplete scan from the recognized scanner and the exact plan into deferred checks', async () => {
  const { scanBinding } = await import('../src/pair/decodeScan.js');
  const { Journal } = await import('../src/pair/journal.js');
  await fixture(-1);
  const id = await runPilot();
  const dir = path.join(root, 'work'), doc = loadPlan(dir);
  const j = await Journal.open(dir, id);
  const prior = { plan: id, from: doc.plan.runtime, to: '92ef0bac660358d32e1ae7291e710bd5a61de5adcbc9968d36d4b59b388607fe' };
  j.set('decode-scan', prior);
  const args = ['--isolate-decode-errors', '--per-group'];
  await expect(call('verify', ...args)).rejects.toThrow(/runtime/);
  await expect(call('verify', ...args, '--upgrade-plan', digest('wrong'))).rejects.toThrow(/runtime/);
  const flags = { 'isolate-decode-errors': true, 'per-group': true, 'upgrade-plan': id };
  j.rows.set('decode-scan', { ...prior, to: digest('another version') });
  expect(() => scanBinding(doc, j, 'verify', flags)).toThrow(/runtime/);
  await expect(call('verify', ...args, '--upgrade-plan', id)).resolves.toMatchObject({
    state: 'per-group-ready', checkedGroups: 3, pendingGroups: 1, pendingPhotos: 1,
  });
  const next = await Journal.open(dir, id);
  expect(next.get('decode-scan')).toEqual(prior);
  expect(next.get('verification').scan).toMatchObject({ predecessor: digest(prior), to: runtimeDigest(), plan: id });
  expect(next.used).toEqual(j.used);
  expect((await call('ready')).state).toBe('HOLD');
  expect(sent).toEqual({ luna: groups, meta: groups });
});

it('fails closed when a delayed group has an unknown image error', async () => {
  await fixture();
  await runPilot();
  await call('verify','--isolate-decode-errors','--per-group');
  const { reviewDigest } = await call('ready');
  const { launchDigest } = await call('approve','--approve',reviewDigest,'--review',await reviewFile(reviewDigest),
    ...terms, confirm, '--accept-per-group');
  const usage = (await call('status')).cumulative;
  await expect(call('run','--approve',launchDigest,...terms,confirm)).rejects.toThrow(digest(names[30]));
  expect(await call('status')).toMatchObject({ heldGroups: 0, checkedGroups: 3, pendingPhotos: 1, cumulative: usage });
  expect(sent).toEqual({ luna: groups, meta: groups });
});

it('records an explicit owner waiver for exactly one plan and still enforces both image and spending safeguards', async () => {
  const { Journal } = await import('../src/pair/journal.js');
  await fixture(34, 41);
  const id = await runPilot(), workspace = path.join(root, 'work');
  const skip = ['--skip-editorial-review', id], wrong = [skip[0], digest('other plan')];
  await call('verify', '--isolate-decode-errors', '--per-group', '--first-group', '4');
  const { reviewDigest, heldGroups } = await call('ready');
  expect(heldGroups).toBe(1);
  const accept = ['--accept-per-group', '--accept-image-holds'];
  const approve = (...flags) => call('approve', '--approve', reviewDigest, ...flags);
  for (const invalid of [[], wrong, [...skip, confirm], [...skip, '--review', await reviewFile(reviewDigest)]])
    await expect(approve(...terms, ...accept, ...invalid)).rejects.toThrow();
  for (const drop of [...terms, ...accept])
    await expect(approve(...[...terms, ...accept].filter(f => f !== drop), ...skip)).rejects.toThrow();
  expect((await Journal.open(workspace, id)).get('acceptance')).toBeUndefined();
  const { launchDigest } = await approve(...terms, ...accept, ...skip);
  const acceptance = (await Journal.open(workspace, id)).get('acceptance');
  expect(acceptance.owner).toBeTruthy();
  expect(acceptance.review).toBeUndefined();
  const ready = await call('ready');
  expect(ready).toMatchObject({ state: 'READY', editorialReview: 'skipped', launchDigest });
  expect(ready.command).toContain(skip[0]);
  expect(ready.command).not.toContain(confirm);
  const all = [...groups, names.slice(40)];
  for (const cmd of ['run', 'resume']) {
    const run = (...flags) => call(cmd, '--approve', launchDigest, ...flags);
    for (const invalid of [[], wrong, [confirm], [...skip, confirm]])
      await expect(run(...terms, ...invalid)).rejects.toThrow();
    await expect(run(...terms.slice(1), ...skip)).rejects.toThrow();
    if (cmd === 'run') expect(sent).toEqual({ luna: groups, meta: groups });
    await expect(run(...terms, ...skip)).resolves.toMatchObject({ state: 'image-review-required', filedPhotos: 31, heldPhotos: 10 });
    expect(sent).toEqual({ luna: all, meta: all });
  }
}, 30000);

it('rejects a per-group owner waiver on a full-scan plan', async () => {
  await fixture(-1);
  const id = await runPilot();
  await call('verify');
  const { reviewDigest } = await call('ready');
  await expect(call('approve', '--approve', reviewDigest, ...terms, '--skip-editorial-review', id)).rejects.toThrow();
  expect(sent).toEqual({ luna: groups, meta: groups });
});
