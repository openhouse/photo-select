import { it, expect, describe } from 'vitest';
import { tariff, profile, prepare, normalize, capacity, progress, digest } from '../src/core/anthropic.js';
import { getProvider } from '../src/providers/index.js';
import { transport, reconcile, split } from '../src/providers/anthropic.js';

const model = 'claude-sonnet-5-6',
  s = { model, transport: 'batch', effort: 'medium', geo: 'global', max: 128000 };
const files = Array.from({ length: 10 }, (_, i) => i + '.jpg');
const packet = {
  prefix: 'common',
  prompt: 'common text',
  curators: ['A'],
  files,
  content: files.flatMap((filename) => [
    { type: 'input_text', text: JSON.stringify({ filename }) },
    { type: 'input_image', image_url: 'data:image/jpeg;base64,/9j/' },
  ]),
};
const answer = {
  minutes: [{ speaker: 'A', text: 'What should we try next?' }],
  decisions: files.map((filename) => ({ filename, reason: 'contrast', decision: 'keep' })),
};
const reply = (a = answer) => ({
  id: 'msg_1',
  model,
  stop_reason: 'end_turn',
  content: [{ type: 'thinking' }, { type: 'text', text: JSON.stringify(a) }],
});
const meter = (u, r, w5, w60, o) => ({
  input_tokens: u,
  output_tokens: o,
  cache_read_input_tokens: r,
  cache_creation_input_tokens: w5 + w60,
  cache_creation: { ephemeral_5m_input_tokens: w5, ephemeral_1h_input_tokens: w60 },
});
describe('native provider', () => {
  it('preserves ten frames and one stable breakpoint across efforts and routes', async () => {
    expect((await getProvider('anthropic')).name).toBe('anthropic');
    for (const transport of ['direct', 'batch'])
      for (const effort of ['low', 'medium', 'high', 'xhigh', 'max']) {
        const p = prepare(packet, { ...s, effort, transport });
        expect(p.system[0].cache_control.ttl).toBe('1h');
        expect(p.output_config.effort).toBe(effort);
        expect(JSON.stringify(p.output_config)).not.toContain('.jpg');
        expect(p.messages[0].content.filter((b) => b.type === 'image')).toHaveLength(10);
        expect(
          p.messages[0].content
            .filter((b) => b.type === 'text')
            .slice(-10)
            .map((b) => JSON.parse(b.text).filename),
        ).toEqual(files);
      }
    for (const bad of [{ model: 'other' }, { transport: 'flex' }, { effort: 'auto' }, { geo: 'elsewhere' }])
      expect(() => profile({ ...s, ...bad })).toThrow();
  });
  it('rejects any ambiguous outcome, accepts a single JSON reply and isolates the notebook', () => {
    expect(normalize(reply(), packet)).toEqual(answer);
    for (const a of [
      { ...answer, other: 1 },
      { ...answer, minutes: [{ speaker: 'B', text: 'yes?' }] },
      { ...answer, minutes: [{ speaker: 'A', text: 'no' }] },
      { ...answer, decisions: [...answer.decisions.slice(1), answer.decisions[1]] },
      { ...answer, decisions: [] },
      { field_notes_md: 'test' },
    ])
      expect(() => normalize(reply(a), packet)).toThrow();
    for (const reason of ['refusal', 'max_tokens'])
      expect(() => normalize({ ...reply(), stop_reason: reason }, packet)).toThrow();
    expect(normalize(reply({ field_notes_md: 'ok' }), { ...packet, phase: 'notes' }).field_notes_md).toBe('ok');
  });
  it('matches the tariff examples and exact tier edge', () => {
    const h = { ...s, model: 'claude-haiku-5-5' };
    expect(tariff(h, meter(0, 100000, 0, 0, 0))).toBe(5000000);
    expect(tariff(h, meter(0, 100000, 1, 0, 0))).toBe(25003125);
    expect(() => tariff(h, { ...meter(1, 1, 1, 1, 1), cache_creation_input_tokens: 1 })).toThrow();
    for (const [model, prices] of [
      [h.model, [0.68, 1.45, 4.55]],
      [s.model, [2.31, 5.49, 18.2]],
      ['claude-opus-5-6', [4.62, 10.97, 36.39]],
      ['claude-fable-5-2', [8.42, 21.3, 72.79]],
    ]) {
      expect(
        [1, 4, 16].map(
          (w) =>
            +(
              (tariff({ ...s, model }, meter(20993, 0, 0, 543138, 6000)) * w +
                tariff({ ...s, model }, meter(20993, 543138, 0, 0, 6000)) * (16 - w)) /
              1e10
            ).toFixed(2),
        ),
      ).toEqual(prices);
    }
    expect(capacity(s)).toBeGreaterThan(tariff(s, meter(0, 0, 0, 850000, 128000)));
  });
  it('requires proof before widening and stops on a rewrite', () => {
    const seed = meter(5, 0, 0, 1000, 0),
      read = meter(5, 950, 0, 0, 0);
    expect(
      [[], [seed], [seed, read], [seed, read, read, read], [seed, meter(100, 949, 0, 0, 1)], [seed, seed]].map(
        (ms) => progress(ms, 1000),
      ),
    ).toEqual([1, 1, 2, 4, 0, 0]);
  });
  it('joins shuffled siblings and refuses duplicate, absent or foreign IDs', () => {
    const r = (id) => ({ custom_id: id, result: { type: 'succeeded', message: reply() } });
    expect(reconcile(['a', 'b'], [r('b'), r('a')]).map((x) => x.custom_id)).toEqual(['a', 'b']);
    expect(reconcile(['a', 'b', 'c'], [r('b'), r('a'), r('a')]).map((x) => x?.custom_id)).toEqual([
      undefined,
      'b',
      undefined,
    ]);
    expect(() => reconcile(['a'], [r('x')])).toThrow();
    expect(split([{ custom_id: 'a' }, { custom_id: 'b' }], 38)).toHaveLength(2);
    expect(() => split([{ custom_id: 'x' }], 5)).toThrow();
  });
  it('does not send secrets off origin or follow redirects', async () => {
    let calls = 0;
    const api = transport({
      key: 'test-key',
      fetcher: async (url, init) => {
        calls++;
        expect(init.redirect).toBe('error');
        expect(new URL(url).origin).toBe('https://api.anthropic.com');
        return Response.json({ processing_status: 'ended', id: 'b', results_url: 'https://evil.invalid/result' });
      },
    });
    await expect(api.collect('b')).rejects.toThrow();
    expect(calls).toBe(1);
  });
});
it('reads split JSONL on the registered origin and respects backoff', async () => {
  const calls = [],
    delays = [];
  const api = transport({
    key: 'not_a_real_key',
    sleep: async (ms) => delays.push(ms),
    fetcher: async (url, opts) => {
      calls.push(url);
      expect(opts.headers['anthropic-version']).toBe('2023-06-01');
      if (calls.length === 1) return new Response('', { status: 429, headers: { 'Retry-After': '4' } });
      if (calls.length === 2)
        return Response.json({ id: 'batch_x', processing_status: 'ended', results_url: url + '/results' });
      return new Response(
        new ReadableStream({
          start(c) {
            const encoder = new TextEncoder();
            for (const line of ['{"c', 'ustom_id":"x"}\n{"custom_id"', ':"y"}']) c.enqueue(encoder.encode(line));
            c.close();
          },
        }),
      );
    },
  });
  expect((await api.collect('batch_x')).map((x) => JSON.parse(x).custom_id)).toEqual(['x', 'y']);
  expect(delays).toEqual([4000]);
});
