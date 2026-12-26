import { it, expect, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import { execFileSync } from 'node:child_process';
import { getProvider } from '../src/providers/index.js';
import { profile } from '../src/core/anthropic.js';
import { createHostedJournal } from '../src/hostedRun.js';
import { triageDirectory } from '../src/orchestrator.js';
import { DEFAULT_PROMPT_PATH } from '../src/templates.js';
vi.mock('../src/chatClient.js', async () => ({
  ...(await vi.importActual('../src/chatClient.js')),
  prefetchPeople: async () => ({ mode: 'disabled' }),
  getPeople: async () => ['Recurring Guest', 'Once #' + Math.random()],
}));
it('preflights offline, recovers malformed JSON once, then commits a notebook before moves', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-test-')),
    dir = path.join(tmp, 'photos'),
    base = path.join(tmp, 'audit');
  await fs.mkdir(dir);
  const model = 'claude-sonnet-5-6',
    s = profile({ model, effort: 'medium', transport: 'direct' });
  for (let i = 0; i < 2; i++)
    await sharp({ create: { width: 32 + i, height: 18, channels: 3, background: 'red' } })
      .jpeg()
      .toFile(path.join(dir, i + '.jpg'));
  const args = [
    'src/index.js',
    '--dir',
    dir,
    '--provider',
    'anthropic',
    '--model',
    model,
    '--reasoning-effort',
    'medium',
    '--transport',
    'direct',
    '--budget-usd',
    '40',
    '--preflight',
  ];
  const stdout = execFileSync(process.execPath, args, {
    encoding: 'utf8',
    env: { ...process.env, ANTHROPIC_API_KEY: '' },
  });
  expect(stdout).toContain('api.anthropic.com');
  expect(await fs.readdir(dir)).toHaveLength(2);
  const journal = await createHostedJournal({ source: dir, base, provider: 'anthropic' });
  let seen = [];
  const fetcher = async (url, init) => {
    if (url.endsWith('count_tokens')) return Response.json({ input_tokens: 400 });
    expect((await fs.readdir(dir)).filter((x) => x.endsWith('.jpg'))).toHaveLength(2);
    seen.push(init.body);
    const json = {
      minutes: [{ speaker: 'Recurring Guest', text: 'What next?' }],
      decisions: ['0.jpg', '1.jpg'].map((filename, i) => ({
        filename,
        decision: i ? 'keep' : 'aside',
        reason: 'contrast',
      })),
      field_notes_diff: 'Add the sequence.',
    };
    const text =
      seen.length === 1 ? 'bad' : JSON.stringify(seen.length === 2 ? json : { field_notes_md: '# Complete.' });
    return Response.json({
      model,
      id: 'msg_' + seen.length,
      stop_reason: 'end_turn',
      content: [{ type: 'text', text }],
      usage: { input_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 100 },
    });
  };
  const config = { setting: s, repair: true, account: 'test', cap: 40e10, limit: 5, cold: true };
  const driver = await getProvider('anthropic', { journal, config, env: { fetcher, key: 'fake-test-key' } });
  await triageDirectory({
    dir,
    promptPath: DEFAULT_PROMPT_PATH,
    provider: driver,
    model,
    reasoningEffort: s.effort,
    curators: ['A'],
    batchSize: 2,
    fieldNotes: true,
    recurse: false,
  });
  expect(seen).toHaveLength(3);
  expect(seen[0]).toEqual(seen[1]);
  expect(await fs.readFile(path.join(journal.root, 'field-notes.md'), 'utf8')).toContain('# Complete.');
  expect((await fs.readdir(path.join(dir, '_level-001'))).filter((n) => n.endsWith('.jpg'))).toHaveLength(2);
  await fs.rm(tmp, { recursive: true, force: true });
}, 20000);
