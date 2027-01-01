import { it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import { prepareStudy } from '../src/core/studyAdapters.js';
import { main } from '../src/study/cli.js';
import { seal, save, open } from '../src/study/store.js';
import { googleBatchWidth, googleReadProof, googleReadCoverage } from '../src/core/frontier.js';

it('checks reuse in either return order against metered text, never against fresh images', () => {
  const row = (read, batch = 'one') => ({
    batch,
    state: 'ok',
    usage: { input_tokens: 10000 - read, cache_read_input_tokens: read },
    nativeUsage: {
      promptTokensDetails: [
        { modality: 'TEXT', tokenCount: 8000 },
        { modality: 'IMAGE', tokenCount: 2000 },
      ],
    },
  });
  expect(googleReadProof([row(0), { ...row(0), state: 'held' }])).toBe('miss');
  expect(googleReadProof([row(0), { ...row(7600), state: 'held' }])).toBe('hit');
  expect(googleReadProof([{ state: 'accepted' }])).toBe('unknown');
  expect(googleReadCoverage(row(7600))).toBe(0.95);
  expect(googleReadCoverage({ ...row(7600), nativeUsage: {} })).toBe(0.76);
  expect(googleReadCoverage({ ...row(7600), nativeUsage: { promptTokensDetails: [null] } })).toBe(0.76);
  expect(googleReadCoverage(row(9800))).toBe(0.98);
  expect(googleReadCoverage(row(-20))).toBeNull();
  expect(googleBatchWidth([row(0), { ...row(7600), state: 'held' }], true)).toBe(4);
  expect(googleBatchWidth([])).toBe(2);
  expect(googleBatchWidth([row(7600), row(0)])).toBe(4);
  expect(googleBatchWidth([row(0), row(7599)])).toBe(0);
  expect(googleBatchWidth([row(0), row(0)])).toBe(0);
  expect(googleBatchWidth([row(0), row(7900), row(0, 'two'), row(0, 'two')])).toBe(0);
  expect(googleBatchWidth([row(0), { ...row(9000), state: 'held' }])).toBe(0);
  expect(googleBatchWidth([row(0), { ...row(7900), nativeUsage: {} }])).toBe(0);
});
it('sends two Google requests together, stops on a miss, and reuses exact counts only for remaining groups', async () => {
  const root = fs.mkdtempSync(os.tmpdir() + '/gg-batch-');
  try {
    const p = {
      phase: 'triage',
      files: ['a.jpg'],
      curators: ['A'],
      prefix: 'test'.repeat(5000),
      content: [
        { type: 'input_text', text: JSON.stringify({ filename: 'a.jpg' }) },
        { type: 'input_image', image_url: 'data:image/jpeg;base64,dGVzdA==' },
      ],
    };
    const groups = Array.from({ length: 8 }, (_, i) => ({
      id: 'S' + i,
      frames: ['a.jpg'],
      packet: seal(root, { ...p, prompt: p.prefix + '\nGroup ' + i }),
    }));
    save(root + '/manifest.json', {
      format: 'photo-select-study-v1',
      cohort: seal(root, { replay: true, groups }),
    });
    const matrix = root + '/m.json';
    save(matrix, {
      version: 1,
      settings: [{ provider: 'google', model: 'gemini-helium', transport: 'batch', efforts: ['medium'] }],
    });
    const jobs = [];
    let calls = 0,
      serial = 0;
    const env = {
      key: 'synthetic-key',
      fetcher: async (url, init) => {
        if (url.endsWith(':countTokens')) {
          calls++;
          return Response.json({ totalTokens: 10000 });
        }
        if (url.endsWith('/upload/v1beta/files'))
          return new Response('', { headers: { 'x-goog-upload-url': url + '?upload_id=x' } });
        if (url.endsWith('upload_id=x')) {
          jobs.push(init.body.trim().split('\n').map(JSON.parse));
          return Response.json({ file: { name: 'files/x' } });
        }
        if (url.endsWith(':batchGenerateContent')) return Response.json({ name: 'batches/j' + jobs.length });
        if (url.endsWith('batches/j' + jobs.length))
          return Response.json({
            done: true,
            name: 'batches/j' + jobs.length,
            response: { responsesFile: 'files/out' },
          });
        if (url.endsWith(':download?alt=media'))
          return new Response(
            jobs
              .at(-1)
              .slice()
              .reverse()
              .map(({ key }, i) =>
                JSON.stringify({
                  key,
                  response: {
                    modelVersion: 'gemini-helium',
                    responseId: 'r' + ++serial,
                    usageMetadata: {
                      promptTokenCount: 10000,
                      cachedContentTokenCount: jobs.length === 1 || !i ? 0 : 9800,
                      candidatesTokenCount: 30,
                      totalTokenCount: 10030,
                    },
                    candidates: [
                      {
                        finishReason: 'STOP',
                        content: {
                          parts: [
                            {
                              text: JSON.stringify({
                                minutes: [{ speaker: 'A', text: 'Next?' }],
                                decisions: [{ filename: 'a.jpg', decision: 'keep', reason: 'detail' }],
                              }),
                            },
                          ],
                        },
                      },
                    ],
                  },
                }),
              )
              .join('\n'),
          );
        throw Error('Unknown route');
      },
    };
    const cmd = (op, ...args) => main([op, '--study', root, ...args], env);
    const plan = (account = 'abc', ...extra) =>
      cmd('plan', '--matrix', matrix, '--budget-usd', '8', '--request-limit', '8', '--account', account, ...extra);
    const count = (x, old, account = 'abc') =>
      cmd(
        'count',
        '--operator',
        'test',
        '--account',
        account,
        '--plan',
        x.id,
        '--approve-count',
        x.id,
        ...(old ? ['--reuse-counts', old.id] : []),
      );
    const run = (x) =>
      cmd(
        'run',
        '--operator',
        'test',
        '--account',
        'abc',
        '--plan',
        x.id,
        '--approve',
        x.id,
        '--allow-batch-retention',
      );
    const first = await count(await plan());
    const result = await run(first);
    expect(jobs.map((j) => j.length)).toEqual([2]);
    expect(result.complete).toBe(2);
    expect(result.cacheHolds).toBeTruthy();
    await expect(count(await plan('other'), first, 'other')).rejects.toThrow(/count|account/i);
    const split = await plan('abc', '--split-google-prefix');
    await expect(count(split, first)).rejects.toThrow(/payload mismatch/);
    expect(calls).toBe(8);
    const second = await count(await plan(), first);
    expect(calls).toBe(8);
    expect(second.requests).toBe(6);
    expect(open(root, second.id).countedFrom).toBe(first.id);
    expect((await run(second)).complete).toBe(6);
    expect(jobs.map((j) => j.length)).toEqual([2, 2, 4]);
    expect(new Set(jobs.flat().map((r) => r.key)).size).toBe(8);
    expect(jobs.flat().every((r) => r.request.systemInstruction.parts[0].text.startsWith(p.prefix))).toBe(true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('makes the common system text a stable part, preserving the rest of the request and the legacy format', () => {
  const p = {
    phase: 'triage',
    files: ['a.jpg'],
    curators: ['A'],
    prefix: 'café 🌤\n'.repeat(3500),
    content: [
      { type: 'input_text', text: JSON.stringify({ filename: 'a.jpg' }) },
      { type: 'input_image', image_url: 'data:image/jpeg;base64,dGVzdA==' },
    ],
  };
  p.prompt = p.prefix + 'first';
  const s = { provider: 'google', model: 'gemini-helium', effort: 'medium', max: 64000 };
  const before = prepareStudy(p, s),
    after = prepareStudy(p, s, 'split-v1'),
    next = prepareStudy({ ...p, prompt: p.prefix + 'second' }, s, 'split-v1');
  expect(before.systemInstruction.parts).toHaveLength(1);
  expect(after.systemInstruction.parts).toHaveLength(2);
  expect(after.systemInstruction.parts[0].text).toBe(p.prefix);
  expect(next.systemInstruction.parts[0]).toEqual(after.systemInstruction.parts[0]);
  expect(next.systemInstruction.parts[1]).not.toEqual(after.systemInstruction.parts[1]);
  expect(after.systemInstruction.parts.map((x) => x.text).join('')).toBe(before.systemInstruction.parts[0].text);
  expect({ ...after, systemInstruction: before.systemInstruction }).toEqual(before);
  expect(() => prepareStudy({ ...p, prefix: '' }, s, 'split-v1')).toThrow();
});
