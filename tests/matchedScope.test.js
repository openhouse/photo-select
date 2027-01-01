import { it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { main } from '../src/study/cli.js';
import { seal, save } from '../src/study/store.js';
import { ledger, blocksStudy } from '../src/study/ledger.js';
import { digest } from '../src/core/anthropic.js';
it('only isolates finished, charged, verified held responses when explicitly requested', () => {
  const a = {
    state: 'held',
    charge: 200,
    reserve: 210,
    stopReason: 'end_turn',
    providerId: 'x',
    checksum: digest('sample'),
    setting: { provider: 'meta' },
  };
  expect(blocksStudy(a, {})).toBe(true);
  const o = { isolateHolds: true, provider: 'meta' };
  expect(blocksStudy(a, o)).toBe(false);
  for (const patch of [
    { state: 'ambiguous' },
    { charge: undefined },
    { charge: 211 },
    { providerId: null },
    { checksum: null },
    { stopReason: 'refused' },
    { setting: { provider: 'google' } },
  ])
    expect(blocksStudy({ ...a, ...patch }, o)).toBe(true);
});
it('supports an explicit full comparison without replaying or silently accepting bad dialogue', async () => {
  const root = mkdtempSync(tmpdir() + '/matched-');
  try {
    const files = Array.from({ length: 10 }, (_, i) => i + '.jpg');
    const packet = seal(root, {
      files,
      curators: ['A'],
      prompt: 'text',
      prefix: 'text',
      phase: 'triage',
      content: files.flatMap((filename) => [
        { type: 'input_text', text: JSON.stringify({ filename }) },
        { type: 'input_image', image_url: 'data:image/jpeg;base64,dGVzdA==' },
      ]),
    });
    const groups = Array.from({ length: 50 }, (_, i) => ({ id: 'G' + i, frames: files, packet }));
    save(root + '/manifest.json', {
      format: 'photo-select-study-v1',
      cohort: seal(root, { groups, expanded: true, replay: true }),
    });
    const matrix = root + '/test.json';
    save(matrix, {
      version: 1,
      settings: [{ provider: 'meta', model: 'muse-ember-1.1', transport: 'direct', efforts: ['high'] }],
    });
    let n = 0;
    const env = {
      key: 'fake-test-key',
      fetcher: async () =>
        Response.json({
          model: 'muse-ember-1.1',
          id: 'r' + ++n,
          usage: { prompt_tokens: 1000, prompt_tokens_details: { cached_tokens: 0 }, completion_tokens: 10 },
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({
                  minutes: [{ speaker: n === 1 ? 'wrong' : 'A', text: 'Next?' }],
                  decisions: files.map((filename) => ({ filename, decision: 'keep', reason: 'clear' })),
                }),
              },
            },
          ],
        }),
    };
    const cmd = (action, ...args) => main([action, '--study', root, ...args], env);
    const opts = [
      '--matrix',
      matrix,
      '--account',
      'A',
      '--budget-usd',
      '5',
      '--workers',
      '1',
      '--allow-cold',
      '--request-limit',
      '50',
    ];
    const run = async (x) => {
      const auth = ['--account', 'A', '--operator', 'test'];
      const y = await cmd('count', ...auth, '--plan', x.id, '--approve-count', x.id);
      return cmd('run', ...auth, '--plan', y.id, '--approve', y.id);
    };
    const pilot = await cmd('plan', ...opts);
    expect(pilot.requests).toBe(16);
    expect((await run(pilot)).held).toBe(1);
    expect(n).toBe(1);
    expect((await cmd('plan', ...opts, '--all-matched')).blocked).toBeTruthy();
    const full = await cmd('plan', ...opts, '--all-matched', '--isolate-holds');
    expect(full).toMatchObject({
      requests: 49,
      alreadyRecorded: 1,
      allMatched: true,
      isolateHolds: true,
      blocked: null,
    });
    expect((await run(full)).complete).toBe(49);
    expect(n).toBe(50);
    const a = Object.values(ledger(root).db.attempts)[0];
    expect(a.state).toBe('held');
    expect(a.decisions).toBeUndefined();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
