import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import { inventory } from '../src/pair/inputs.js';
import { buildGroup, planPair } from '../src/pair/plan.js';
import { main } from '../src/pair/cli.js';
import { mkdtemp, realpath, mkdir, writeFile, readFile, rm, open, link } from 'node:fs/promises';
import { sha256 } from '../src/core/knowledgeLive.js';
import { lock } from '../src/storage/native.js';
import { safeId } from '../src/providers/openai-batch.js';
import { adoptLuna, loadAdopted, sealLuna, auditLuna } from '../src/pair/adopt.js';

let root, dir, file, options, proof, raw, ref, base;
async function write(name, data) {
  await mkdir(path.dirname(name), { recursive: true, mode: 0o700 });
  await writeFile(name, typeof data === 'string' ? data : JSON.stringify(data), { mode: 0o600 });
}
beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'paired-adopt-')));
  dir = path.join(root, 'archive');
  file = path.join(root, 'source', 'luna.json');
  base = path.join(dir, '_level-001', '.batch');
  vi.stubEnv('PHOTO_SELECT_PEOPLE_DIR', path.join(root, 'people'));
  await mkdir(dir);
  const items = ['first.jpg', 'second.jpg'].map((filename) => ({
    id: sha256(filename),
    filename,
    hash: sha256('same original'),
    preparedHash: sha256('same image'),
    people: [],
  }));
  raw = {
    id: 'resp_paid',
    model: 'gpt-6-luna',
    service_tier: 'flex',
    status: 'completed',
    reasoning: { effort: 'max' },
    usage: {
      input_tokens: 10000,
      output_tokens: 400,
      input_tokens_details: { cached_tokens: 0, cache_write_tokens: 8000 },
    },
    output_text: JSON.stringify({
      minutes: [{ speaker: 'A', text: 'Which frame?' }],
      decisions: items.map(({ filename }, i) => ({
        filename,
        decision: i ? 'aside' : 'keep',
        reason: 'spacing',
      })),
    }),
  };
  ref = {
    ids: items.map((x) => x.id),
    requestHash: sha256('body'),
    rawHash: sha256(raw),
    rawPath: 'replies/' + sha256('request') + '.json',
    repair: false,
    spentMicros: 700,
  };
  options = { dir, level: 1, peopleEdition: 'disabled', items, proofFile: file };
  proof = sealLuna({ ...options, groups: [ref] });
  await write(file, proof);
  await write(path.join(path.dirname(file), ref.rawPath), raw);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

it('imports all peers in original order and rechecks private replies before reuse', async () => {
  const [g] = await adoptLuna({ ...options, items: [...options.items].reverse() });
  expect(g.ids).toEqual(ref.ids);
  expect(await loadAdopted(g)).toEqual(raw);
  expect(await auditLuna(options)).toMatchObject({ state: 'CANDIDATE', orderedPhotos: 2 });
  await write(g.rawPath, { ...raw, id: 'resp_changed' });
  await expect(loadAdopted(g)).rejects.toThrow();
  await expect(adoptLuna(options)).rejects.toThrow();
});

it('holds subsets, label and byte drift, changed seals, and missing or reused evidence', async () => {
  const [a, b] = options.items;
  for (const diff of [
    { level: 2 },
    { items: [a] },
    { peopleEdition: 'changed' },
    { items: [a, a] },
    ...[{ people: ['A'] }, { preparedHash: sha256('new') }, { hash: sha256('new') }].map((x) => ({
      items: [a, { ...b, ...x }],
    })),
  ])
    await expect(adoptLuna({ ...options, ...diff })).rejects.toThrow();
  for (const change of [{ ids: [a.id, a.id] }, { ids: [a.id] }, { rawPath: '../file' }])
    expect(() => sealLuna({ ...options, groups: [{ ...ref, ...change }] })).toThrow();
  await write(file, { ...proof, groups: [{ ...ref, ids: [b.id, a.id] }] });
  await expect(adoptLuna(options)).rejects.toThrow();
  await write(file, proof);
  await link(file, file + '.alias');
  await expect(adoptLuna(options)).rejects.toThrow();
});

it('checks response identity, tier, effort, price and status even with fresh hashes', async () => {
  for (const change of [
    { model: 'other' },
    { service_tier: 'default' },
    { reasoning: { effort: 'xhigh' } },
    { status: 'incomplete' },
    { usage: { ...raw.usage, output_tokens: 800 } },
  ]) {
    const modified = { ...raw, ...change };
    await write(file, sealLuna({ ...options, groups: [{ ...ref, rawHash: sha256(modified) }] }));
    await write(path.join(path.dirname(file), ref.rawPath), modified);
    await expect(adoptLuna(options)).rejects.toThrow();
  }
});

async function native(body) {
  const { items } = options;
  options.proofFile = undefined;
  const names = items.map((x) => x.filename),
    queue = names.map((n) => path.join(dir, n));
  const request = {
    custom_id: 'ps:request',
    method: 'POST',
    url: '/v1/responses',
    body: body ?? { model: raw.model, reasoning: raw.reasoning, service_tier: 'flex' },
  };
  const row = {
    custom_id: request.custom_id,
    batch_id: raw.id,
    event: 'completed',
    status: 'completed',
    service_tier: 'flex',
    endpoint: request.url,
    output_budget: { model: raw.model, effort: 'max' },
    usage: raw.usage,
    cache_role: 'seed',
  };
  const safe = safeId(request.custom_id);
  const line =
    JSON.stringify({ custom_id: request.custom_id, response: { status_code: 200, body: raw } }) + '\n';
  await write(path.join(dir, '.photo-select-people-v1'), 'disabled');
  await write(
    path.join(base, '..', '.manifest.json'),
    Object.fromEntries(items.map((item) => [item.filename, { sha256: item.hash }]))
  );
  await write(path.join(base, 'queued-order-v1.json'), {
    batchSize: 10,
    queue,
    orderHash: sha256(queue),
    flex: 'bound',
  });
  await write(path.join(base, 'jobs.ndjson'), row);
  await write(path.join(base, 'results', raw.id + '.jsonl'), line);
  await write(path.join(base, 'inputs', safe + '.jsonl'), request);
  await write(path.join(base, 'tickets', 'flex-v1-' + sha256([queue, false]) + '.json'), {
    id: raw.id,
    role: 'seed',
    digest: sha256([request.custom_id, request.body]),
    result: sha256(line),
  });
  await write(path.join(base, 'tickets', safe + '.ticket.json'), {
    ...row,
    model: raw.model,
    used_images: names,
    required_cached_tokens: 8000,
  });
  await write(path.join(base, 'status', safe + '.status.json'), { ...row, id: raw.id });
  for (const [i, item] of items.entries()) {
    const role = i ? '_aside' : '_keep';
    await write(path.join(dir, role, '.photo-materialization', item.id.slice(0, 2), item.id + '.json'), {
      name: item.filename,
      current: { outcome: 'moved', role, sourcePath: queue[i], sha256: item.hash },
    });
  }
  return { row, request };
}

it('cross-checks the native ordered ledger and individual move receipts before wire validation', async () => {
  const { request } = await native();
  const [group] = await adoptLuna(options);
  expect(group.requestHash).toEqual(sha256(request.body));
  expect(await loadAdopted(group)).toEqual(raw);
  const folder = path.join(dir, '_aside', '.photo-materialization');
  await rm(folder, { recursive: true });
  await expect(adoptLuna(options)).rejects.toThrow();
});

it('surfaces mixed efforts and partial coverage without leaking labels or disturbing a writer', async () => {
  const { row } = await native();
  await write(path.join(base, 'jobs.ndjson'), { ...row, output_budget: { model: raw.model, effort: 'xhigh' } });
  await write(path.join(base, '..', '.manifest.json'), { a: {}, b: {}, c: {} });
  await expect(adoptLuna(options)).rejects.toThrow();
  const file = path.join(base, 'flex-writer.lock');
  await write(file, 'running');
  const h = await open(file, 'r');
  try {
    expect(await lock(h, { wait: false })).toBe(true);
    const summary = await auditLuna(options);
    expect(summary).toMatchObject({ state: 'HOLD', active: true, otherTickets: 1, maxTickets: 0 });
    expect(summary.holds).toContain('UNPROVEN_COVERAGE');
    expect(JSON.stringify(summary)).not.toContain('first.jpg');
    expect(await readFile(file, 'utf8')).toBe('running');
  } finally {
    await h.close();
  }
});

async function portable() {
  const jpeg = await sharp({ create: { width: 16, height: 12, channels: 3, background: 'blue' } })
    .jpeg()
    .toBuffer();
  for (const item of options.items) await writeFile(path.join(dir, item.filename), jpeg);
  const inv = await inventory({ dir, noPeople: true });
  const map = new Map(inv.items.map((x) => [x.id, x]));
  const { luna } = await buildGroup({ ids: ref.ids, roster: ['A'] }, map, '');
  const cfg = {
    dir,
    basis: 'adopt-luna',
    'no-people': true,
    'luna-proof': file,
    workspace: path.join(root, 'other'),
    curators: 'A',
  };
  async function save(speaker) {
    const payload = JSON.parse(raw.output_text);
    payload.minutes[0].speaker = speaker;
    const body = {
      ...raw,
      output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(payload) }] }],
    };
    delete body.output_text;
    await write(path.join(path.dirname(file), ref.rawPath), body);
    const group = { ...ref, requestHash: luna.requestHash, rawHash: sha256(body) };
    await write(file, sealLuna({ ...inv, groups: [group] }));
  }
  return { cfg, save };
}

it('previews Meta only when the full Luna request and dialogue agree with all original peers', async () => {
  const { cfg, save } = await portable();
  await save('unknown');
  await expect(planPair(cfg, {})).rejects.toThrow();
  await save('A');
  await expect(planPair({ ...cfg, curators: 'A,B' }, {})).rejects.toThrow();
  const p = await main([
    'plan',
    '--dir',
    dir,
    '--workspace',
    cfg.workspace,
    '--no-people',
    '--curators',
    'A',
    '--basis',
    'adopt-luna',
    '--luna-proof',
    file,
  ]);
  expect(p).toMatchObject({
    reusedLunaGroups: 1,
    reusedLunaPhotos: 2,
    sunkLunaUsd: 0.0007,
    firstLevel: { luna: { requests: 0 }, meta: { requests: 1 } },
  });
});

it('allows an exact native handoff, then holds a modified Flex body without any sends', async () => {
  const jpeg = await sharp({ create: { width: 16, height: 12, channels: 3, background: 'blue' } })
    .jpeg()
    .toBuffer();
  for (const item of options.items) await writeFile(path.join(dir, item.filename), jpeg);
  const inv = await inventory({ dir, noPeople: true });
  options.items = inv.items;
  const map = new Map(inv.items.map((x) => [x.id, x]));
  const { luna } = await buildGroup({ ids: ref.ids, roster: ['A'] }, map, '');
  raw.output = [{ type: 'message', content: [{ type: 'output_text', text: raw.output_text }] }];
  delete raw.output_text;
  const { request } = await native(luna.request);
  await write(path.join(base, '..', '.ok'), '');
  for (const [i, item] of options.items.entries()) {
    await rm(item.path);
    await writeFile(path.join(dir, i ? '_aside' : '_keep', item.filename), jpeg);
    await writeFile(path.join(base, '..', item.filename), jpeg);
  }
  const cfg = {
    dir,
    basis: 'adopt-luna',
    'no-people': true,
    workspace: path.join(root, 'other'),
    curators: 'A',
  };
  const p = await main([
    'plan',
    '--dir',
    dir,
    '--workspace',
    cfg.workspace,
    '--no-people',
    '--curators',
    'A',
    '--basis',
    'adopt-luna',
  ]);
  expect(p).toMatchObject({
    reusedLunaGroups: 1,
    reusedLunaPhotos: 2,
    firstLevel: { luna: { requests: 0 }, meta: { requests: 1 } },
  });
  await write(path.join(base, 'inputs', safeId(request.custom_id) + '.jsonl'), {
    ...request,
    body: { ...request.body, reasoning: { effort: 'xhigh' } },
  });
  await expect(planPair({ ...cfg, workspace: path.join(root, 'changed') }, {})).rejects.toThrow();
});

it('keeps the adopted Luna result through a held Meta request, recovery and a second handoff', async () => {
  const { cfg, save } = await portable();
  await save('A');
  const flags = [
    '--dir',
    dir,
    '--no-people',
    '--curators',
    'A',
    '--basis',
    'adopt-luna',
    '--budget-usd',
    '4',
    '--request-limit',
    '4',
    '--luna-account',
    'test-a',
    '--meta-account',
    'test-b',
    '--no-recurse',
  ];
  const p = await main(['plan', ...flags, '--workspace', cfg.workspace, '--luna-proof', file]);
  const approved = [
    '--workspace',
    cfg.workspace,
    '--accept-private-inputs',
    '--accept-retention',
    '--allow-cold',
    '--allow-repair',
    '--confirm-editorial-review',
    '--approve',
    p.digest,
  ];
  const calls = [];
  const transport = {
    key: 'synthetic-key',
    fetcher: async (url, req) => {
      calls.push({ host: new URL(url).hostname, body: req.body });
      if (calls.length === 1) return new Response('', { status: 520 });
      return Response.json({
        id: 'meta1',
        model: 'muse-ember-1.1',
        choices: [{ finish_reason: 'stop', message: { content: raw.output_text } }],
        usage: { prompt_tokens: 1000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 0 } },
      });
    },
  };
  expect((await main(['run', ...approved], transport)).state).toBe('held');
  const held = await main(['resume', ...approved], transport);
  expect(held.holds).toHaveLength(1);
  expect(calls).toHaveLength(1);
  const done = await main(['resume', ...approved, '--replace', held.holds[0].attempt], transport);
  expect(done).toMatchObject({ state: 'complete', votes: { both: 1, neither: 1 } });
  expect(calls.map((x) => x.host)).toEqual(['api.meta.ai', 'api.meta.ai']);
  expect(calls[0].body).toBe(calls[1].body);
  const second = await main([
    'plan',
    ...flags,
    '--workspace',
    path.join(root, 'third'),
    '--luna-proof',
    path.join(cfg.workspace, 'level-001', 'luna.json'),
  ]);
  expect(second).toMatchObject({
    reusedLunaGroups: 1,
    firstLevel: { luna: { requests: 0 }, meta: { requests: 1 } },
  });
});
