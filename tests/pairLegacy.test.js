import { afterEach, beforeEach, it, vi, expect } from 'vitest';
import { mkdtemp, mkdir, realpath, writeFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import { renderSurrogate } from '../src/imagePreprocessor.js';
import { main } from '../src/pair/cli.js';
import { reply } from './helpers/pairReply.js';
import Provider from '../src/providers/openai-batch.js';
import { triageDirectory } from '../src/orchestrator.js';
import { DEFAULT_PROMPT_PATH } from '../src/templates.js';
import { digest } from '../src/core/anthropic.js';
import { createWire } from '../src/pair/wire.js';
import { loadAdopted } from '../src/pair/adopt.js';
import { classifyLegacy, verifyLegacy, bindLegacy, auditLegacy } from '../src/pair/legacy.js';

vi.mock('../src/chatClient.js', async () => ({
  ...(await vi.importActual('../src/chatClient.js')),
  prefetchPeople: async () => ({}),
  getPeople: async () => [],
}));

const model = 'gpt-6-luna',
  text = 'Stable source material. '.repeat(500);
const policy = { accounts: { luna: 'local-a' }, curators: ['A'] };
let root, dir, archiveDir, base, inv, body, ordered;
let bytes, prepared;
const dataUrl = () => 'data:image/jpeg;base64,' + prepared.toString('base64');
const item = (filename, location = 'keep') => ({
  filename,
  hash: digest(bytes),
  id: digest(filename),
  people: [],
  location,
  preparedHash: digest(prepared),
  preparedBytes: prepared.length,
});
const classify = (context = text, options = { priorAccount: 'local-a' }) =>
  classifyLegacy(inv, policy, context, options);
beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), 'pair-transfer-')));
  dir = path.join(root, 'photos');
  await mkdir(dir);
  vi.stubEnv('PHOTO_SELECT_PEOPLE_DIR', path.join(root, 'people'));
  bytes = await sharp({ create: { width: 12, height: 10, channels: 3, background: 'gray' } })
    .jpeg()
    .toBuffer();
  prepared = await renderSurrogate(bytes);
  archiveDir = path.join(dir, '_level-001');
  base = path.join(archiveDir, '.batch');
  const contextPath = path.join(dir, 'context.md');
  await writeFile(contextPath, text);
  const names = ['a.jpg', 'b.jpg', 'c.jpg'];
  await Promise.all(names.map((name) => writeFile(path.join(dir, name), bytes)));
  await mkdir(base, { recursive: true });
  const queue = names
    .slice()
    .reverse()
    .map((n) => path.join(dir, n));
  const flex = digest([
    model,
    'max',
    'high',
    policy.curators,
    text,
    await readFile(DEFAULT_PROMPT_PATH, 'utf8'),
  ]);
  await writeFile(
    path.join(base, 'queued-order-v1.json'),
    JSON.stringify({ flex, batchSize: 10, queue, orderHash: digest(queue) })
  );
  // Exercise the ordinary scheduler, request construction, claim, status, ledger and filing paths.
  // Only the photo/tag read and remote client are replaced.
  const provider = new Provider({
    client: {
      responses: {
        create: async (request) => {
          body = request;
          const decisions = ordered.map((filename) => ({ filename, decision: 'keep', reason: 'clear' }));
          const answer = { minutes: [{ speaker: 'A', text: 'What next?' }], decisions };
          return {
            id: 'resp_1',
            model,
            status: 'completed',
            service_tier: 'flex',
            usage: {
              input_tokens: 14000,
              output_tokens: 100,
              input_tokens_details: { cached_tokens: 0, cache_write_tokens: 12000 },
            },
            output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(answer) }] }],
          };
        },
      },
    },
    aggregationWindowMs: 2,
    helpers: {
      buildInput: async (prompt, images) => {
        ordered = images.map((image) => path.basename(image));
        return {
          instructions: prompt,
          used: images,
          input: [
            {
              role: 'user',
              content: [
                { type: 'input_text', text: 'Here are the images:\nRespond in json format.' },
                ...ordered.flatMap((filename) => [
                  { type: 'input_text', text: JSON.stringify({ filename }) },
                  { type: 'input_image', image_url: dataUrl(filename), detail: 'high' },
                ]),
              ],
            },
          ],
        };
      },
    },
  });
  await triageDirectory({
    dir,
    contextPath,
    promptPath: DEFAULT_PROMPT_PATH,
    model,
    workers: 1,
    batchSize: 10,
    reasoningEffort: 'max',
    curators: policy.curators,
    verbosity: 'high',
    recurse: false,
    provider,
  });
  inv = { sourceDir: dir, archiveDir, items: names.map((n) => item(n)), level: 1 };
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});
it('adopts the exact ordinary profile and replays the same peers for Meta', async () => {
  const { groups, report } = await classify();
  expect(report).toMatchObject({ reusedGroups: 1, reusedPhotos: 3, heldPhotos: 0, holds: [] });
  const [g] = groups;
  expect(g.ids).toEqual(ordered.map((n) => item(n).id));
  const items = ordered.map((filename) => ({ ...item(filename), dataUrl: dataUrl(filename) }));
  const wires = {};
  for (const role of ['luna', 'meta'])
    wires[role] = await createWire({ role, group: { ...g, items }, context: text });
  const bound = await bindLegacy(g, wires, items, text);
  expect(bound.luna.requestHash).toBe(digest(body));
  expect(bound.meta.request.messages[0].content).toBe(body.input[0].content.map((b) => b.text).join(''));
  expect(
    bound.meta.request.messages[1].content.filter((b) => b.type === 'image_url').map((b) => b.image_url.url)
  ).toEqual(ordered.map(dataUrl));
  expect(bound.meta.requestHash).toBe(digest(bound.meta.request));
  expect((await loadAdopted(g.proof)).id).toBe('resp_1');
  expect(g.proof.spentMicros).toBe(report.sunkMicros);
  await verifyLegacy(inv, report);
  await writeFile(path.join(base, 'jobs.ndjson'), '');
  await expect(verifyLegacy(inv, report)).rejects.toThrow();
});
it('preserves a short historic group after the remaining order advances', async () => {
  const queue = ['new.jpg', 'tail.jpg'].map((n) => path.join(dir, n));
  inv.items.push(...queue.map((f) => item(path.basename(f), 'source')));
  const file = path.join(base, 'queued-order-v1.json');
  await writeFile(
    file,
    JSON.stringify({ ...JSON.parse(await readFile(file)), queue, orderHash: digest(queue) })
  );
  const { groups, report } = await classify();
  expect(report).toMatchObject({ archivePhotos: 5, freshPhotos: 2, reusedPhotos: 3, holds: [] });
  expect(groups.flatMap((g) => g.ids).sort()).toEqual(inv.items.map((i) => i.id).sort());
});
it('quotes a known context change separately, holds unbound accounts and uncertain charges', async () => {
  expect((await classify(text + ' correction')).report).toMatchObject({
    replacementGroups: 1,
    reusedGroups: 0,
    holds: [],
  });
  expect((await classify(text, {})).report.heldPhotos).toBe(3);
  await writeFile(path.join(base, 'results', 'resp_1.jsonl'), '{}');
  const { report } = await classify();
  expect(report.heldPhotos).toBe(3);
  expect(JSON.stringify(report)).not.toContain('a.jpg');
});
it('reports observational counts only', async () => {
  const a = await auditLegacy({ dir, level: 1 });
  expect(a.observedAt).toBeTruthy();
  expect(a.archivePhotos).toBe(3);
  expect(JSON.stringify(a)).not.toContain(dir);
});
it.each([false,true])('pilots an ordinary handoff with only Meta, staged %s', async (staged) => {
  const workspace = path.join(root, 'pair'),
    config = path.join(root, 'policy.json');
  await writeFile(
    config,
    JSON.stringify({
      version: 2,
      accounts: { luna: 'local-a', meta: 'other' },
      ...(staged && {pilotFirst:true}),
      priorAccount: 'local-a',
      budgetUsd: 10,
      requestLimit: 10,
      workers: { luna: 2, meta: 2, shared: 3 },
      rounds: 1,
      pilot: { groups: 1, budgetUsd: 1, requestLimit: 4 },
      editorial: { minGain: 1, maxExtraUsd: 1, maxReviews: 50 },
    }),
    { mode: 0o600 }
  );
  const sent = [];
  const env = {
    key: 'fixture',
    fetcher: async (url, init) => {
      sent.push(url);
      const files = JSON.parse(init.body)
        .messages[1].content.filter((c) => c.text?.startsWith('{"filename"'))
        .map((c) => JSON.parse(c.text).filename);
      expect(files).toEqual(ordered);
      return reply(false, files);
    },
  };
  const call = (cmd, ...args) => main([cmd, '--workspace', workspace, ...args], env);
  const p = await call(
    'plan',
    '--dir',
    dir,
    '--basis',
    'catch-up',
    '--context',
    path.join(dir, 'context.md'),
    '--policy',
    config,
    '--no-people',
    '--curators',
    'A'
  );
  expect(p).toMatchObject({
    state: 'planned',
    reusedLunaPhotos: 3,
    firstLevel: { luna: { requests: 0 }, meta: { requests: 1 } },
  });
  await call('takeover', '--approve', p.digest);
  const review = await call('ready');
  expect(review.state).toBe('PILOT_ONLY');
  await call(
    'pilot',
    '--approve',
    review.pilotDigest,
    '--accept-private-inputs',
    '--accept-retention',
    '--allow-cold',
    '--allow-repair'
  );
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain('api.meta.ai');
  if (staged) await call('verify');
  expect((await call('ready')).reviewDigest).toBeTruthy();
});
it('does not treat an unacknowledged request or a missing move as unsubmitted', async () => {
  const names = ['new.jpg', 'new2.jpg'];
  const queue = names.map((n) => path.join(dir, n));
  inv.items.push(...names.map((n) => item(n, 'source')));
  const order = path.join(base, 'queued-order-v1.json');
  await writeFile(
    order,
    JSON.stringify({ ...JSON.parse(await readFile(order)), queue, orderHash: digest(queue) })
  );
  await writeFile(
    path.join(base, 'tickets', 'flex-v1-' + digest([queue, false]) + '.json'),
    JSON.stringify({ role: 'reader', digest: 'a'.repeat(64) })
  );
  const { report } = await classify();
  expect(report).toMatchObject({
    reusedPhotos: 3,
    freshPhotos: 0,
    heldPhotos: 2,
    holds: ['INTERRUPTED_CLAIM'],
  });
  const key = digest(ordered[0]);
  await rm(path.join(dir, '_keep', '.photo-materialization', key.slice(0, 2), key + '.json'));
  expect((await classify()).report).toMatchObject({ heldPhotos: 5, reusedPhotos: 0 });
});
it('holds connected groups once per distinct photo and reports any gaps', async () => {
  const queue = [ordered[0], 'new.jpg'].map((n) => path.join(dir, n));
  inv.items.push(item('new.jpg', 'source'), item('missing.jpg', 'source'));
  const order = path.join(base, 'queued-order-v1.json');
  await writeFile(
    order,
    JSON.stringify({ ...JSON.parse(await readFile(order)), queue, orderHash: digest(queue) })
  );
  expect((await classify()).report).toMatchObject({
    reusedPhotos: 0,
    heldPhotos: 5,
    unassignedPhotos: 1,
    holds: ['MISSING_GROUPS', 'OVERLAPPING_GROUPS'],
  });
});
it('never accepts changed input bytes or changes to ordered peers on replay', async () => {
  const {
    groups: [g],
  } = await classify();
  const items = ordered.map((filename) => ({ ...item(filename), dataUrl: dataUrl(filename) }));
  const wires = {};
  for (const role of ['luna', 'meta'])
    wires[role] = await createWire({ role, group: { ...g, items }, context: text });
  await expect(bindLegacy(g, wires, [...items].reverse(), text)).rejects.toThrow();
  await expect(bindLegacy(g, wires, items, text + ' new')).rejects.toThrow();
  inv.items[0].preparedHash = '0'.repeat(64);
  expect((await classify()).report).toMatchObject({ heldPhotos: 3, reusedPhotos: 0 });
});
it('distinguishes never-sent work from missing history without authorizing new calls', async () => {
  const queue = ['n.jpg'].map((n) => path.join(dir, n));
  inv.items.push(item('n.jpg', 'source'));
  const order = path.join(base, 'queued-order-v1.json');
  await writeFile(
    order,
    JSON.stringify({
      ...JSON.parse(await readFile(order)),
      queue,
      orderHash: digest(queue),
      flex: 'f'.repeat(64),
    })
  );
  expect((await classify()).report).toMatchObject({ heldPhotos: 1, freshPhotos: 0 });
});
it('quotes the complete corrected assignment exactly once and rejects a re-sealed packet for another level', async () => {
  const read = async (...parts) => JSON.parse(await readFile(path.join(...parts)));
  const save = async (file, v) => writeFile(path.join(base, file), JSON.stringify(v));
  const order = await read(base, 'queued-order-v1.json');
  const file = 'flex-v1-' + digest([order.queue, false]) + '.json';
  const { digest: requestDigest } = await read(base, 'tickets', file);
  const claim = { digest: requestDigest, role: 'reader' };
  await save('tickets/' + file, claim);
  const result = await read(base, 'results', 'resp_1.jsonl');
  const raw = result.response.body;
  const group = {
    used: ordered,
    apply: ordered,
    request: result.custom_id,
    requestDigest,
    response: raw.id,
    model,
    effort: 'max',
    kind: 'recovered',
    evidence: digest(raw),
    raw,
    reply: JSON.parse(raw.output[0].content[0].text),
    repairs: [],
  };
  const packet = { version: 2, order: digest(order), prior: null, level: archiveDir, groups: [group] };
  const moves = await Promise.all(
    ordered.map(async (n) => {
      const key = digest(n);
      const { current } = await read(dir, '_keep', '.photo-materialization', key.slice(0, 2), key + '.json');
      return [n, 'keep', current.operationId, current.sha256];
    })
  );
  async function seal() {
    const id = digest(packet);
    const record = {
      version: 2,
      order: digest(order),
      prior: null,
      packet: id,
      moves,
      claims: [[file, digest(claim)]],
    };
    await save('flex-review-v2-' + id + '.json', packet);
    await save('flex-settled-v2-' + id + '.json', { record, digest: digest(record) });
  }
  await seal();
  expect((await classify()).report).toMatchObject({
    replacementGroups: 1,
    reusedGroups: 0,
    sunkRequests: 1,
    holds: [],
  });
  for (const k of ['review', 'settled'])
    await rm(path.join(base, 'flex-' + k + '-v2-' + digest(packet) + '.json'));
  packet.level = dir;
  await seal();
  expect((await classify()).report.heldPhotos).toBe(3);
});

it('keeps a known 520 exposure separate and requires the exact settlement and limit', async () => {
  const read = async (...parts) => JSON.parse(await readFile(path.join(...parts)));
  const order = await read(base, 'queued-order-v1.json');
  const key = 'flex-v1-' + digest([order.queue, false]) + '.json',
    pending = await read(base, 'tickets', key);
  const claim = { digest: pending.digest, role: pending.role };
  await writeFile(path.join(base, 'tickets', key), JSON.stringify(claim));
  const row = await read(base, 'results', 'resp_1.jsonl');
  const { safeId } = await import('../src/providers/openai-batch.js');
  const id = row.custom_id,
    safe = safeId(id),
    raw = { ...row.response.body, id: 'resp_replacement' };
  for (const rel of [
    'results/resp_1.jsonl',
    'tickets/' + safe + '.ticket.json',
    'status/' + safe + '.status.json',
  ])
    await rm(path.join(base, rel));
  const event = { event: 'submit_error', status: 520, service_tier: 'flex', custom_id: id };
  await writeFile(path.join(base, 'jobs.ndjson'), JSON.stringify(event) + '\n');
  const text = JSON.stringify(raw);
  const original = { custom_id: id, digest: claim.digest, approval: digest('first pass') };
  const receipt = {
    approval: original.approval,
    claimHash: digest(original),
    id: raw.id,
    status: 200,
    responseHash: digest(text),
  };
  const group = {
    used: ordered,
    apply: ordered,
    request: id,
    requestDigest: claim.digest,
    response: raw.id,
    model,
    effort: 'max',
    kind: 'replacement',
    evidence: digest(raw),
    raw,
    reply: JSON.parse(raw.output[0].content[0].text),
    repairs: [],
    replacement: { claim: original, receipt, text },
  };
  const packet = { version: 2, order: digest(order), prior: null, level: archiveDir, groups: [group] };
  const moves = await Promise.all(
    ordered.map(async (n) => {
      const h = digest(n);
      const { current } = await read(dir, '_keep', '.photo-materialization', h.slice(0, 2), h + '.json');
      return [n, 'keep', current.operationId, current.sha256];
    })
  );
  const record = {
    version: 2,
    order: digest(order),
    prior: null,
    packet: digest(packet),
    moves,
    claims: [[key, digest(claim)]],
  };
  for (const [name, body] of [
    ['review', packet],
    ['settled', { record, digest: digest(record) }],
  ])
    await writeFile(
      path.join(base, 'flex-' + name + '-v2-' + digest(packet) + '.json'),
      JSON.stringify(body)
    );
  const recovery = {
    directory: root,
    maxUncertainRequests: 1,
    maxOverlapPhotos: 0,
    settlements: [digest(record)],
  };
  const run = async (options = {}) =>
    classifyLegacy(
      inv,
      { ...policy, recovery: { ...recovery, ...options } },
      'Stable source material. '.repeat(500),
      { priorAccount: 'local-a' }
    );
  expect((await classify()).report.heldPhotos).toBe(3);
  expect((await run()).report).toMatchObject({
    holds: [],
    uncertainOriginalRequests: 1,
    priorReserveMicros: 163250,
    liabilityKnown: false,
    replacementPhotos: 3,
    reusedPhotos: 0,
    sunkRequests: 1,
  });
  expect((await run({ maxUncertainRequests: 0 })).report.heldPhotos).toBe(3);
  expect((await run({ settlements: [digest('other')] })).report.heldPhotos).toBe(3);
  await writeFile(path.join(base, 'jobs.ndjson'), JSON.stringify({ ...event, status: 500 }) + '\n');
  expect((await run()).report.heldPhotos).toBe(3);
});
