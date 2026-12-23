import { it, expect } from 'vitest';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { expand } from '../src/core/studyPlan.js';
import { prepareStudy, decode, bound } from '../src/core/studyAdapters.js';
import { getStudyTransport } from '../src/providers/index.js';
import { studyTransport } from '../src/providers/study.js';
import { digest, normalize } from '../src/core/anthropic.js';
import { main } from '../src/study/cli.js';
import { ledger } from '../src/study/ledger.js';
import { seal, save } from '../src/study/store.js';
import { promotions } from '../src/core/studyScore.js';
import { trials } from '../src/core/studyPlan.js';
import { readerWidth, validateRoute } from '../src/core/frontier.js';

const rows = [
  ['meta', 'muse-ember-1.1', 'direct', ['high', 'xhigh', 'max']],
  ['google', 'gemini-helium', 'batch', ['medium', 'high', 'xhigh']],
  ['google', 'gemini-4-neon', 'batch', ['medium', 'high', 'xhigh']],
  ['deepseek', 'deepseek-flash', 'direct', ['high', 'max']],
  ['mistral', 'mistral-5-flash', 'direct', ['max']],
  ['mistral', 'mistral-5-nano', 'direct', ['max']],
].map(([provider, model, transport, efforts]) => ({ provider, model, transport, efforts }));
const settings = (row) => expand(null, { version: 1, settings: [row] }).settings;
const packet = () => {
  const files = Array.from({ length: 10 }, (_, i) => i + '.jpg');
  const prefix = ' abc'.repeat(543138);
  const content = files.flatMap((filename, i) => [
    { type: 'input_text', text: JSON.stringify({ filename }) },
    {
      type: 'input_image',
      image_url: 'data:image/jpeg;base64,' + Buffer.from('test' + i).toString('base64'),
    },
  ]);
  return { files, content, prefix, curators: ['A'], prompt: prefix + '\nKeep all names.', phase: 'triage' };
};
const result = (p) =>
  JSON.stringify({
    minutes: [{ speaker: 'A', text: 'Which image next?' }],
    decisions: p.files.map((filename) => ({ filename, decision: 'keep', reason: 'light' })),
  });
const baseUsage = {
  prompt_tokens: 600000,
  prompt_tokens_details: { cached_tokens: 540000 },
  completion_tokens: 2000,
};
const reply = (model, p) => ({
  model,
  id: 'reply',
  usage: baseUsage,
  choices: [{ finish_reason: 'stop', message: { content: result(p) } }],
});
it('plans the 13 requested profiles with two Mistral holds and no fallback', () => {
  const all = rows.flatMap(settings);
  expect(all).toHaveLength(13);
  expect(all.filter((s) => s.hold).map((s) => s.provider)).toEqual(['mistral', 'mistral']);
  for (const row of rows) {
    expect(settings({ ...row, efforts: ['unknown'] })).toEqual([]);
    expect(settings({ ...row, transport: 'flex' })).toEqual([]);
    expect(settings({ ...row, model: 'wrong' })).toEqual([]);
  }
  for (const provider of new Set(rows.map((r) => r.provider))) {
    const matrix = JSON.parse(readFileSync('evals/model-study/matrices/' + provider + '.json'));
    expect(expand(null, matrix).settings).toEqual(all.filter((s) => s.provider === provider));
  }
  expect(() => studyTransport('foreign')).toThrow();
});
it('retains the entire long prefix and all ten images with exact effort and names', () => {
  const p = packet();
  for (const row of rows)
    for (const s of settings(row)) {
      const b = prepareStudy(p, s);
      const google = s.provider === 'google';
      expect(google ? b.generationConfig.thinkingConfig.thinkingLevel.toLowerCase() : b.reasoning_effort).toBe(
        s.effort,
      );
      const parts = google ? b.contents[0].parts : b.messages[1].content;
      expect(google ? b.systemInstruction.parts[0].text : b.messages[0].content).toContain(p.prompt);
      expect(
        parts
          .filter((x) => x.inlineData || x.image_url)
          .map((x) => x.inlineData?.data ?? x.image_url.url.split(',')[1]),
      ).toEqual(p.content.filter((x) => x.image_url).map((x) => x.image_url.split(',')[1]));
      for (const file of p.files) expect(parts[0].text).toContain(file);
      expect(bound(s)).toBeGreaterThan(0);
      expect(() => prepareStudy({ ...p, files: p.files.slice(1) }, s)).toThrow();
    }
});
it('uses the correct direct host, guardrails, response and cache meter', async () => {
  const p = packet(),
    s = settings(rows[0])[0],
    b = prepareStudy(p, s);
  const env = {
    key: 'mock-key',
    fetcher: async (url, init) => {
      expect(url).toBe('https://api.meta.ai/v1/chat/completions');
      expect(init.redirect).toBe('error');
      expect(init.headers.authorization).toBe('Bearer mock-key');
      return Response.json(reply(s.model, p));
    },
  };
  const api = await getStudyTransport('meta', env);
  expect(await api.count(b)).toBeGreaterThan(500000);
  const raw = JSON.parse(await api.direct(b));
  const { charge, msg } = decode(s, raw);
  expect(charge).toBe(60000 * 700 + 540000 * 20 + 2000 * 3500);
  expect(normalize(msg, p).decisions).toHaveLength(10);
  expect(() => decode(s, { ...raw, model: 'different' })).toThrow();
  expect(() => decode(s, { ...raw, usage: { ...baseUsage, prompt_tokens: 45 } })).toThrow();
  expect(() => decode(s, { ...raw, usage: { ...baseUsage, completion_tokens: 999999 } })).toThrow();
  await expect(api.count({ ...b, messages: [{ content: 'x'.repeat(5000000) }, b.messages[1]] })).rejects.toThrow();
});
it('exposes the public expansion as report-only, preserving both historical charts', async () => {
  const dir = mkdtempSync(tmpdir() + '/' + 'study19-');
  try {
    const root = dir + '/study';
    expect(await main(['import', '--study', root, '--from', 'evals/model-study/expanded'])).toMatchObject({
      frames: 500,
      replay: false,
    });
    const q = await main(['report', '--study', root]);
    expect(q).toMatchObject({ complete: 10, reference: 304, frontier: 7 });
    expect(existsSync(q.entry)).toBe(true);
    const plan = await main([
      'plan',
      '--study',
      root,
      '--matrix',
      'evals/model-study/matrices/meta.json',
      '--account',
      'a',
      '--budget-usd',
      '10',
    ]);
    expect(plan.requests).toBe(48);
    expect(plan.blocked).toBeTruthy();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
it('holds DeepSeek revision drift and charges peak and off-peak independently', () => {
  const s = settings(rows[3])[0];
  const raw = {
    ...reply(s.model, packet()),
    created: Date.parse('2026-12-23T01:30:00Z') / 1000,
    usage: { ...baseUsage, prompt_cache_hit_tokens: 540000, prompt_cache_miss_tokens: 60000 },
  };
  expect(decode(s, raw).charge).toBe(60000 * 3000 + 540000 * 60 + 2000 * 12000);
  expect(decode(s, { ...raw, created: raw.created + 4 * 3600 }).charge).toBe(decode(s, raw).charge / 2);
  expect(() => decode(s, { ...raw, model: 'deepseek-chat' })).toThrow();
});
it('charges Google thinking once, uploads JSONL to the bound origin and matches reversed keys', async () => {
  const s = settings(rows[1])[0],
    p = packet(),
    b = prepareStudy(p, s),
    urls = [];
  const res = {
    responseId: 'g1',
    modelVersion: s.model,
    candidates: [
      { finishReason: 'STOP', content: { parts: [{ thought: true, text: 'ignore' }, { text: result(p) }] } },
    ],
    usageMetadata: {
      promptTokenCount: 550000,
      cachedContentTokenCount: 540000,
      candidatesTokenCount: 1200,
      thoughtsTokenCount: 800,
      totalTokenCount: 552000,
    },
  };
  const key = 'test-credential';
  const fetcher = async (url, init) => {
    urls.push(url);
    expect(init.redirect).toBe('error');
    expect(url.startsWith('https://generativelanguage.googleapis.com/')).toBe(true);
    expect(url.includes(key)).toBe(false);
    if (url.endsWith(':countTokens')) return Response.json({ totalTokens: 550000 });
    if (url.endsWith('/upload/v1beta/files'))
      return new Response('', {
        headers: {
          'x-goog-upload-url': 'https://generativelanguage.googleapis.com/upload/v1beta/files?upload_id=1',
        },
      });
    if (url.endsWith('upload_id=1')) {
      const lines = init.body
        .trim()
        .split('\n')
        .map((x) => JSON.parse(x));
      expect(lines.map((x) => x.key)).toEqual(['a', 'b']);
      expect(lines[1].request.contents).toEqual(b.contents);
      return Response.json({ file: { name: 'files/source' } });
    }
    if (url.endsWith(':batchGenerateContent')) return Response.json({ name: 'batches/job' });
    if (url.endsWith('/batches/job'))
      return Response.json({ name: 'batches/job', done: true, response: { responsesFile: 'files/out' } });
    if (url.endsWith(':download?alt=media'))
      return new Response(['b', 'a'].map((k) => JSON.stringify({ key: k, response: res })).join('\n'));
    throw Error(url);
  };
  const api = await getStudyTransport('google', { key, fetcher });
  expect(await api.count(b)).toBe(550000);
  const rows2 = ['a', 'b'].map((custom_id) => ({ custom_id, params: b }));
  const job = await api.batch(rows2),
    out = [];
  await api.collect(job, (r) => out.push(JSON.parse(r)));
  expect(out.map((r) => r.custom_id)).toEqual(['b', 'a']);
  const { charge, msg } = decode(s, out[0].result.message);
  expect(charge).toBe(10000 * 7500 + 540000 * 375 + 2000 * 37500);
  expect(normalize(msg, p).decisions).toHaveLength(10);
  const evil = await getStudyTransport('google', {
    key,
    fetcher: async () =>
      new Response('', { headers: { 'x-goog-upload-url': 'https://attacker.invalid/upload/v1beta/files' } }),
  });
  await expect(evil.batch(rows2)).rejects.toThrow();
});
it('screens complete candidates before extensions without comparing to the reference itself', () => {
  const row = { complete: true, usd: 1, hits: 81, legacy: true };
  expect(
    promotions([
      row,
      { ...row, id: 'ref', same: true, hits: 105 },
      { ...row, id: 'near', legacy: false, hits: 80 },
      { ...row, id: 'no', legacy: false, hits: 79 },
      { ...row, id: 'partial', legacy: false, hits: 100, complete: false },
    ]),
  ).toEqual(['near']);
});
it('routes the existing CLI through a cold seed, one reader, then a cache hold', async () => {
  const root = mkdtempSync(tmpdir() + '/rfc19-');
  try {
    const p = packet(),
      hash = seal(root, p);
    const groups = [1, 2, 3, 4].map((i) => ({
      id: 'F' + i,
      packet: hash,
      frames: p.files.map((x) => i + x),
    }));
    save(root + '/manifest.json', {
      format: 'photo-select-study-v1',
      cohort: seal(root, { groups, replay: true }),
    });
    const run = (cmd, x = [], env = {}) => main([cmd, '--study', root, ...x], env);
    const args = ['--budget-usd', '50', '--account', 'test', '--request-limit', '4', '--matrix'];
    const held = await run('plan', [...args, 'evals/model-study/matrices/mistral.json']);
    expect(held.blocked).toMatch(/Max/);
    const matrix = root + '/one.json';
    writeFileSync(matrix, JSON.stringify({ version: 1, settings: [rows[0]] }));
    const x = await run('plan', [...args, matrix]);
    expect(x.destination).toBe('api.meta.ai');
    const auth = ['--account', 'test', '--operator', 'operator'];
    const q = await run('count', [...auth, '--plan', x.id, '--approve-count', x.id]);
    let calls = 0;
    const env = {
      key: 'secret-test-credential',
      fetcher: async () =>
        Response.json({
          ...reply(rows[0].model, p),
          id: 'reply' + ++calls,
          usage: { ...baseUsage, prompt_tokens_details: { cached_tokens: 0 } },
        }),
    };
    const summary = await run('run', [...auth, '--plan', q.id, '--approve', q.id], env);
    expect(summary.complete).toBe(2);
    expect(calls).toBe(2);
    await run('resume', ['--run', q.id, '--collect-only'], env);
    expect(calls).toBe(2);
    expect(Object.keys(ledger(root).db.attempts)).toHaveLength(2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
it('freezes eligibility after the first 16 groups and admits exactly the other 34', async () => {
  const root = mkdtempSync(tmpdir() + '/frontier-stage-');
  try {
    const p = packet();
    p.prompt = p.prefix = 'text';
    const hash = seal(root, p),
      groups = Array.from({ length: 50 }, (_, i) => ({
        id: 'F' + i,
        packet: hash,
        frames: p.files.map((_, j) => i + ':' + j),
      }));
    const frame = { decisions: 'KKKKKKKAAA', base_usd: 1, status: 'ok' };
    const historical = {
      id: 'ref',
      label: 'reference',
      effort: 'max',
      rows: Object.fromEntries(groups.map((g) => [g.id, frame])),
    };
    const archive = seal(root, { settings: [historical], reference: 'ref', extension: [], repeats: [] });
    const cohort = seal(root, { groups, replay: true, expanded: true, archive });
    save(root + '/manifest.json', { format: 'photo-select-study-v1', cohort });
    const run = (cmd, x = []) => main([cmd, '--study', root, ...x]);
    const matrix = root + '/matrix.json',
      opts = ['--account', 'team', '--budget-usd', '100', '--matrix', matrix];
    writeFileSync(matrix, JSON.stringify({ version: 1, settings: [{ ...rows[0], efforts: ['high'] }] }));
    const first = await run('plan', opts);
    const db = ledger(root),
      setting = db.db.settings[Object.keys(db.db.settings)[0]];
    expect(first.requests).toBe(16);
    for (const [i, t] of trials(cohort, setting, groups.slice(0, 16)).entries()) {
      db.db.attempts[i] = {
        trial: t.trial,
        setting,
        state: 'ok',
        decisions: frame.decisions,
        charge: 1000,
        usage: { input_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      };
    }
    db.commit();
    const { promotion } = await run('promote');
    expect(promotion).toHaveLength(64);
    expect((await run('plan', [...opts, '--promotion', promotion])).requests).toBe(34);
    expect((await run('report', ['--view', 'matched160'])).complete).toBe(2);
    expect((await run('report', ['--view', 'matched500'])).complete).toBe(1);
    expect((await run('report', ['--view', 'extension340'])).reference).toBe(238);
    writeFileSync(matrix, JSON.stringify({ version: 1, settings: [rows[0]] }));
    await expect(run('plan', [...opts, '--promotion', promotion])).rejects.toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
it('blocks route and tariff changes and malformed answers', async () => {
  const s = settings(rows[0])[0],
    p = packet(),
    raw = reply(s.model, p);
  expect(() => validateRoute({ ...s, rates: [1, 2, 3] }, s.endpoint)).toThrow();
  expect(() => validateRoute(s, 'wrong.api')).toThrow();
  expect(() => decode(s, { ...raw, usage: { ...baseUsage, prompt_tokens_details: {} } })).toThrow();
  const bad = { ...raw, choices: [{ finish_reason: 'stop', message: { content: '{' } }] };
  expect(() => normalize(decode(s, bad).msg, p)).toThrow(SyntaxError);
  expect(
    readerWidth([
      { usage: { input_tokens: 100, cache_read_input_tokens: 0 } },
      { usage: { cache_read_input_tokens: 94 } },
    ]),
  ).toBe(0);
  expect(
    readerWidth([
      { usage: { input_tokens: 100, cache_read_input_tokens: 0 } },
      { usage: { cache_read_input_tokens: 95 } },
    ]),
  ).toBe(2);
  const m = settings(rows[4])[0];
  const api = await getStudyTransport('mistral', {
    key: 'unused-fixture',
    fetcher: () => {
      throw Error('network');
    },
  });
  await expect(api.direct(prepareStudy(p, m))).rejects.toThrow(/unverified/);
  const ds = await getStudyTransport('deepseek', {
    key: 'test-credential',
    fetcher: () => {
      throw Error('network');
    },
  });
  await expect(ds.direct(prepareStudy(p, s))).rejects.toThrow(/destination/);
});
it('shows key presence locally, never the value', async () => {
  const status = await main(['credentials'], { variables: { META_API_KEY: 'private-fixture' } });
  expect(status.map((x) => x.present)).toEqual([true, false, false, false]);
  expect(JSON.stringify(status)).not.toContain('private-fixture');
});
it('validates each of the 13 meters, normalized replies and frozen curator rules offline', () => {
  const p = packet();
  for (const s of rows.flatMap(settings)) {
    const u = { ...baseUsage, prompt_cache_hit_tokens: 540000, prompt_cache_miss_tokens: 60000 };
    const raw =
      s.provider === 'google'
        ? {
            modelVersion: s.model,
            responseId: 'g',
            candidates: [{ finishReason: 'STOP', content: { parts: [{ text: result(p) }] } }],
            usageMetadata: {
              totalTokenCount: 602000,
              promptTokenCount: 600000,
              candidatesTokenCount: 2000,
              cachedContentTokenCount: 540000,
            },
          }
        : { ...reply(s.model, p), usage: u, created: Date.parse('2026-12-23T05:00:00Z') / 1000 };
    const { msg, charge } = decode(s, raw);
    expect(charge).toBeLessThanOrEqual(bound(s));
    expect(normalize(msg, p).minutes[0].speaker).toBe('A');
    expect(() => normalize(msg, { ...p, curators: ['B'] })).toThrow();
  }
});
it('runs 16 groups per enabled setting with synthetic responses, including keyed reverse-order Batch delivery', async () => {
  const root = mkdtempSync(tmpdir() + '/frontier-matrix-');
  try {
    const p = packet();
    p.prefix = p.prompt = 'Synthetic prefix';
    const hash = seal(root, p);
    const groups = Array.from({ length: 16 }, (_, i) => ({
      id: 'F' + i,
      frames: p.files.map((_, j) => i + ':' + j),
      packet: hash,
    }));
    save(root + '/manifest.json', {
      format: 'photo-select-study-v1',
      cohort: seal(root, { groups, replay: true }),
    });
    let serial = 0,
      counts = 0,
      jobs = 0,
      rows = [],
      version;
    const replyGoogle = () => ({
      modelVersion: version,
      responseId: 'test-' + ++serial,
      candidates: [{ finishReason: 'STOP', content: { parts: [{ text: result(p) }] } }],
      usageMetadata: {
        promptTokenCount: 1000,
        cachedContentTokenCount: 980,
        candidatesTokenCount: 250,
        totalTokenCount: 1250,
      },
    });
    const env = {
      key: 'synthetic-provider-key',
      fetcher: async (url, init) => {
        if (url.endsWith(':countTokens')) {
          counts++;
          return Response.json({ totalTokens: 1000 });
        }
        if (url.endsWith('/upload/v1beta/files'))
          return new Response('', { headers: { 'x-goog-upload-url': url + '?upload_id=1' } });
        if (url.endsWith('upload_id=1')) {
          rows = init.body
            .trim()
            .split('\n')
            .map((x) => JSON.parse(x))
            .reverse();
          return Response.json({ file: { name: 'files/test' } });
        }
        if (url.endsWith(':batchGenerateContent')) {
          version = url.split('/models/')[1].split(':')[0];
          return Response.json({ name: 'batches/g' + ++jobs });
        }
        if (url.endsWith('/batches/g' + jobs))
          return Response.json({
            done: true,
            name: 'batches/g' + jobs,
            response: { responsesFile: 'files/result' },
          });
        if (url.endsWith(':download?alt=media'))
          return new Response(rows.map((r) => JSON.stringify({ key: r.key, response: replyGoogle() })).join('\n'));
        if (!url.endsWith('/chat/completions')) throw Error('Unexpected destination');
        const body = JSON.parse(init.body);
        return Response.json({
          ...reply(body.model, p),
          id: 'test-' + ++serial,
          created: 1798020000,
          usage: {
            prompt_tokens: 1000,
            prompt_cache_hit_tokens: 980,
            prompt_cache_miss_tokens: 20,
            prompt_tokens_details: { cached_tokens: 980 },
            completion_tokens: 250,
          },
        });
      },
    };
    const cmd = (...args) => main([args.shift(), '--study', root, ...args], env);
    for (const [provider, n] of [
      ['meta', 48],
      ['google', 96],
      ['deepseek', 32],
    ]) {
      const account = ['--account', 'fixture'];
      const x = await cmd(
        'plan',
        ...account,
        '--matrix',
        'evals/model-study/matrices/' + provider + '.json',
        '--budget-usd',
        '20',
        '--request-limit',
        '176',
      );
      expect(x.requests).toBe(n);
      const auth = [...account, '--operator', 'test'];
      const q = await cmd('count', ...auth, '--plan', x.id, '--approve-count', x.id);
      const args = ['run', ...auth, '--plan', q.id, '--approve', q.id];
      if (provider === 'google') await expect(cmd(...args)).rejects.toThrow(/retention/);
      const r = await cmd(...args, '--allow-batch-retention');
      expect(r).toMatchObject({ complete: n, held: 0, unsent: 0 });
      await cmd('resume', '--run', q.id, '--collect-only');
      expect(
        (
          await cmd(
            'plan',
            ...account,
            '--matrix',
            'evals/model-study/matrices/' + provider + '.json',
            '--budget-usd',
            '20',
            '--request-limit',
            '176',
          )
        ).requests,
      ).toBe(0);
    }
    expect(counts).toBe(96);
    expect(serial).toBe(176);
    expect((await cmd('report')).complete).toBe(11);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120000);
it('refuses partial transfers when a requested destination matrix includes an invalid effort', async () => {
  const root = mkdtempSync(tmpdir() + '/frontier-mixed-');
  try {
    const p = packet();
    p.prefix = p.prompt = 'test';
    const groups = [{ id: 'F1', frames: p.files, packet: seal(root, p) }];
    save(root + '/manifest.json', {
      format: 'photo-select-study-v1',
      cohort: seal(root, { groups, replay: true }),
    });
    const matrix = root + '/matrix.json';
    writeFileSync(
      matrix,
      JSON.stringify({ version: 1, settings: [{ ...rows[0], efforts: ['high', 'impossible'] }] }),
    );
    const x = await main(['plan', '--study', root, '--account', 'test', '--budget-usd', '4', '--matrix', matrix]);
    expect(x.blocked).toBeTruthy();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
it('holds unsupported values before treating a Google response as an observed zero', () => {
  const s = settings(rows[1])[0];
  const bad = {
    modelVersion: s.model,
    responseId: 'bad',
    usageMetadata: {
      promptTokenCount: 1000,
      candidatesTokenCount: 50,
      cachedContentTokenCount: -5,
      totalTokenCount: 1050,
    },
  };
  expect(() => decode(s, bad)).toThrow();
  expect(() =>
    decode(s, { ...bad, usageMetadata: { ...bad.usageMetadata, cachedContentTokenCount: 1001 } }),
  ).toThrow();
});
