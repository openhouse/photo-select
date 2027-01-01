import { it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { profile, digest, capacity, meter } from '../src/core/anthropic.js';
import { dispatch, recover, ledger, total, admit } from '../src/study/ledger.js';
import { scores, compareVotes } from '../src/core/studyScore.js';
import { expand } from '../src/core/studyPlan.js';
import { prepareStudy, bound, decode } from '../src/core/studyAdapters.js';
import { locked, save } from '../src/study/store.js';
const s = profile({ model: 'claude-haiku-5-5', effort: 'max', transport: 'batch' });
const setup = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rfc18-')),
    store = ledger(root);
  const items = ['a', 'b', 'c'].map((id) => ({
    s,
    id,
    trial: digest(id),
    packet: { files: [], probe: true },
    body: { model: s.model },
  }));
  const plan = { cap: 3 * capacity(s), limit: 3 },
    run = { id: 'one' };
  const result = (id) =>
    JSON.stringify({
      custom_id: id,
      result: {
        type: 'succeeded',
        message: {
          id,
          model: s.model,
          usage: meter(3, 0, 0, 2),
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'yes' }],
        },
      },
    });
  return { store, items, root, plan, run, result };
};
it('resumes an accepted batch with independent partial results and does not settle twice', async () => {
  const { store, items, root, plan, run, result } = setup();
  await dispatch(store, { batch: async () => 'job', collect: async () => null }, plan, run, items);
  const restarted = ledger(root);
  const api = {
    collect: async (id, onRow) => {
      expect(id).toBe('job');
      for (const row of [
        result('c'),
        JSON.stringify({ custom_id: 'b', result: { type: 'expired' } }),
        result('a'),
      ])
        await onRow(row);
      return [];
    },
  };
  await recover(restarted, api, items);
  expect(Object.values(restarted.db.attempts).map((a) => a.state)).toEqual(['ok', 'held', 'ok']);
  const amount = total(restarted.db);
  expect(amount).toBeGreaterThan(capacity(s));
  await recover(restarted, {}, items);
  expect(total(restarted.db)).toBe(amount);
  expect(() => admit(restarted, plan, run, items)).toThrow();
});
it('reserves before dispatch and holds ambiguity even with a larger cap', async () => {
  const { store, items, root, plan, run, result } = setup();
  expect(() => admit(store, { ...plan, cap: 1 }, run, items)).toThrow();
  await dispatch(
    store,
    {
      batch: async () => {
        throw Error('timeout');
      },
    },
    plan,
    run,
    items,
  );
  expect(total(ledger(root).db)).toBe(plan.cap);
  expect(() =>
    admit(ledger(root), { cap: plan.cap * 2, limit: 8 }, { id: 'changed' }, [
      { ...items[0], trial: 'another', id: 'z' },
    ]),
  ).toThrow();
  await locked(root, async () => await expect(locked(root, async () => {})).rejects.toThrow());
});
it('rescores a downloaded direct reply without contacting a provider', async () => {
  const { store, items, root, plan, run, result } = setup();
  const one = { ...items[0], s: { ...s, transport: 'direct' } };
  admit(store, plan, run, [one]);
  const record = JSON.stringify(JSON.parse(result('a')).result.message);
  save(path.join(root, 'raw-a.json'), { checksum: digest(record), record });
  const restarted = ledger(root);
  await recover(restarted, {}, [one]);
  expect(restarted.db.attempts.a.state).toBe('ok');
});
it('keeps missing rows off the frontier and keeps false positives visible', () => {
  expect(compareVotes([...('K'.repeat(105) + 'A'.repeat(55))], [...'K'.repeat(160)])).toMatchObject({
    hits: 105,
    extra: 55,
    recall: 1,
  });
  const ref = { id: 'x', rows: { g: { decisions: 'KK', base_usd: 1 } } },
    candidate = { id: 'y', rows: {} };
  expect(scores([{ id: 'g', frames: ['1', '2'] }], [ref, candidate], ref)[1]).toMatchObject({
    complete: false,
    recall: null,
  });
});
it('prepares historical comparison routes without falling back to other destinations', () => {
  for (const [provider, model, transport, effort] of [
    ['openai', 'gpt-6.3-astra', 'batch', 'max'],
    ['openai', 'gpt-6-luna', 'flex', 'high'],
    ['xiaomi', 'mimo-v2.6-pro', 'direct', 'default'],
  ]) {
    const {
      settings: [setting],
    } = expand(null, { version: 1, settings: [{ provider, model, transport, efforts: [effort] }] });
    const packet = {
      files: ['a.jpg'],
      curators: ['A'],
      prompt: 'fixed',
      content: [
        { type: 'input_text', text: '{"filename":"a.jpg"}' },
        { type: 'input_image', image_url: 'data:image/jpeg;base64,/9j/' },
      ],
    };
    const body = prepareStudy(packet, setting);
    expect(body.model).toBe(model);
    expect(bound(setting)).toBeGreaterThan(0);
    expect(JSON.stringify(body)).toContain('a.jpg');
  }
});
it('keeps an unpriced valid result out of the ranked comparison', async () => {
  const { store, items, plan, run, result } = setup();
  const msg = JSON.parse(result('x')).result.message;
  delete msg.usage;
  const one = { ...items[0], s: { ...s, transport: 'direct' } };
  await dispatch(store, { direct: async () => JSON.stringify(msg) }, plan, run, [one]);
  expect(store.db.attempts.a.state).toBe('unpriced');
  expect(total(store.db)).toBe(capacity(one.s));
});
it('separates probe settings and rejects cross-account plans', () => {
  const p = expand('cache-probe');
  expect(p.settings).toHaveLength(24);
  expect(p.settings.every((x) => x.probe)).toBe(true);
  const rows = [
    { provider: 'anthropic', model: 'claude-haiku-5-5', transport: 'direct', efforts: ['max'] },
    { provider: 'xiaomi', model: 'mimo-v2.6-flash', transport: 'direct', efforts: ['default'] },
  ];
  expect(() => expand(null, { version: 1, settings: rows })).toThrow();
  expect(expand(null, { version: 1, settings: [rows[0], rows[0]] }).settings).toHaveLength(1);
});
it('adapts native metering and stop states on existing routes', () => {
  const s = expand(null, {
    version: 1,
    settings: [{ provider: 'openai', model: 'gpt-6-luna', transport: 'flex', efforts: ['high'] }],
  }).settings[0];
  const raw = {
    id: 'r',
    model: s.model,
    status: 'completed',
    service_tier: 'flex',
    usage: {
      input_tokens: 42,
      output_tokens: 2,
      input_tokens_details: { cached_tokens: 20, cache_write_tokens: 0 },
    },
    output: [{ type: 'message', content: [{ type: 'output_text', text: '{}' }] }],
  };
  expect(decode(s, raw).msg.usage.input_tokens).toBe(22);
  expect(() => decode(s, { ...raw, service_tier: 'default' })).toThrow();
  const mi = expand(null, {
    version: 1,
    settings: [{ provider: 'xiaomi', model: 'mimo-v2.6-flash', transport: 'direct', efforts: ['default'] }],
  }).settings[0];
  const resp = {
    usage: { prompt_tokens: 100, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 40 } },
    choices: [{ finish_reason: 'length', message: { content: '{}' } }],
  };
  expect(decode(mi, resp).msg.stop_reason).toBe('held');
  expect(decode(mi, resp).charge).toBe(60 * 1400 + 7 * 2800 + 40 * 28);
});
