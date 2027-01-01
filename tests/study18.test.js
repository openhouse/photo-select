import { it, expect, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { main } from '../src/study/cli.js';
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'study18-'));
const study = path.join(root, 'study'),
  raw = path.join(root, 'photos');
const call = (cmd, args = [], env = {}) => main([cmd, '--study', study, ...args], env);
afterEach(async () => fs.rm(study, { recursive: true, force: true }));
it('imports the matched edition offline and produces auditable counts and points', async () => {
  const x = await call('import', ['--from', 'evals/model-study']);
  expect(x.frames).toBe(160);
  expect(x.replay).toBe(false);
  for (const [preset, n] of [
    ['claude-first', 64],
    ['claude-all', 320],
  ]) {
    const p = await call('plan', ['--preset', preset, '--budget-usd', '20']);
    expect(p.requests).toBe(n);
    expect(p.blocked).toBeTruthy();
    await expect(call('count', ['--plan', p.id, '--approve-count', p.id])).rejects.toThrow();
  }
  const r = await call('report', ['--view', 'matched160']);
  expect(r).toMatchObject({ complete: 24, reference: 105, frontier: 7 });
});
it('isolates fresh groups, checks authority, reserves once, and recovers a direct receipt', async () => {
  await fs.mkdir(raw, { recursive: true });
  for (let i = 0; i < 3; i++)
    await sharp({ create: { width: 20 + i, height: 10, channels: 3, background: 'red' } })
      .jpeg()
      .toFile(path.join(raw, i + '.jpg'));
  const args = ['--dir', raw, '--batch-size', '1', '--seed', '17', '--curators', 'A'];
  await expect(main(['freeze', '--study', path.join(raw, 'sub'), ...args])).rejects.toThrow();
  const cohort = await call('freeze', args);
  expect(cohort.frames).toBe(3);
  const matrix = path.join(root, 'matrix.json');
  await fs.writeFile(
    matrix,
    JSON.stringify({
      version: 1,
      settings: [{ provider: 'anthropic', model: 'claude-sonnet-5-6', transport: 'direct', efforts: ['medium'] }],
    }),
  );
  const p = await call('plan', ['--budget-usd', '100', '--matrix', matrix, '--account', 'fixture']);
  let calls = 0;
  const env = {
    key: 'fixture-key',
    fetcher: async (url, { body }) => {
      if (url.endsWith('count_tokens')) return Response.json({ input_tokens: 2000 });
      calls++;
      const b = JSON.parse(body),
        filename = JSON.parse(b.messages[0].content.at(-2).text).filename;
      return Response.json({
        id: 'msg_' + calls,
        model: b.model,
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 2000,
          output_tokens: 70,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              minutes: [{ speaker: 'A', text: 'What next?' }],
              decisions: [{ filename, decision: 'keep', reason: 'ok' }],
            }),
          },
        ],
      });
    },
  };
  const auth = ['--operator', 'qa', '--account', 'fixture'];
  await expect(call('count', ['--plan', p.id, '--approve-count', 'wrong', ...auth], env)).rejects.toThrow();
  const c = await call('count', ['--plan', p.id, '--approve-count', p.id, ...auth], env);
  const run = await call('run', ['--plan', c.id, '--approve', c.id, ...auth], env);
  expect(run.complete).toBe(3);
  expect(calls).toBe(3);
  await call('resume', ['--run', run.id, '--collect-only'], env);
  expect(calls).toBe(3);
  expect((await call('plan', ['--budget-usd', '100', '--matrix', matrix, '--account', 'fixture'])).requests).toBe(
    0,
  );
  expect((await call('report')).reference).toBe(3);
  expect(await fs.readdir(raw)).toHaveLength(3);
}, 20000);
it('proves cache reuse before parallel work, preserves a missed read and charges a separately authorized repair', async () => {
  await fs.mkdir(raw, { recursive: true });
  const context = path.join(root, 'brief');
  await fs.writeFile(context, 'Archive '.repeat(2000));
  for (let i = 0; i < 5; i++)
    await sharp({ create: { width: 20 + i, height: 10, channels: 3, background: 'red' } })
      .jpeg()
      .toFile(path.join(raw, i + '.jpg'));
  await call('freeze', [
    '--context',
    context,
    '--dir',
    raw,
    '--batch-size',
    '1',
    '--seed',
    '18',
    '--curators',
    'A',
  ]);
  const matrix = path.join(root, 'one.json');
  await fs.writeFile(
    matrix,
    JSON.stringify({
      version: 1,
      settings: [{ provider: 'anthropic', model: 'claude-sonnet-5-6', transport: 'batch', efforts: ['medium'] }],
    }),
  );
  const p = await call('plan', [
    '--budget-usd',
    '100',
    '--matrix',
    matrix,
    '--account',
    'fixture',
    '--request-limit',
    '6',
  ]);
  let jobs = [],
    sent = 0;
  const env = {
    key: 'fixture-key',
    fetcher: async (url, init) => {
      if (url.endsWith('count_tokens')) return Response.json({ input_tokens: 2000 });
      if (url.endsWith('/batches')) {
        const { requests } = JSON.parse(init.body);
        jobs.push(requests);
        return Response.json({ id: 'job' + jobs.length });
      }
      if (!url.endsWith('results'))
        return Response.json({
          id: 'job' + jobs.length,
          processing_status: 'ended',
          results_url: url + '/results',
        });
      return new Response(
        jobs
          .at(-1)
          .map(({ custom_id, params }) => {
            const filename = JSON.parse(params.messages[0].content.at(-2).text).filename;
            const value = {
              minutes: [{ speaker: 'A', text: 'Where next?' }],
              decisions: [{ filename, decision: 'keep', reason: 'test' }],
            };
            sent++;
            const message = {
              id: 'msg_' + sent,
              model: params.model,
              stop_reason: 'end_turn',
              content: [{ type: 'text', text: sent === 3 ? 'bad' : JSON.stringify(value) }],
              usage: {
                input_tokens: 110,
                output_tokens: 32,
                cache_creation: { ephemeral_1h_input_tokens: sent === 1 ? 2000 : 0, ephemeral_5m_input_tokens: 0 },
                cache_creation_input_tokens: sent === 1 ? 2000 : 0,
                cache_read_input_tokens: sent === 1 ? 0 : sent === 4 ? 1899 : 2000,
              },
            };
            return JSON.stringify({ custom_id, result: { type: 'succeeded', message } });
          })
          .reverse()
          .join('\n'),
      );
    },
  };
  const auth = ['--operator', 'qa', '--account', 'fixture', '--allow-batch-retention'];
  const c = await call('count', ['--plan', p.id, '--approve-count', p.id, ...auth.slice(0, 4)], env);
  const run = await call('run', ['--plan', c.id, '--approve', c.id, ...auth], env);
  expect(jobs.map((rs) => rs.length)).toEqual([1, 1, 2]);
  expect(run.complete).toBe(3);
  expect(run.held).toBe(1);
  await call('resume', ['--run', run.id, '--collect-only'], env);
  expect(sent).toBe(4);
  const after = await call(
    'resume',
    ['--run', run.id, '--continue', '--allow-repair', '--approve', c.id, ...auth],
    env,
  );
  expect(after.complete).toBe(4);
  expect(after.unsent).toBe(1);
  expect(jobs[3][0].params).toEqual(jobs[2][0].params);
  expect((await call('report')).complete).toBe(0);
}, 20000);
