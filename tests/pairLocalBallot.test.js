import { describe, expect, it } from 'vitest';
import { digest } from '../src/core/anthropic.js';
import { readReceipt } from '../src/core/pairReceipt.js';
import { PAIR_PROFILE, readWire } from '../src/core/pairWire.js';
import { localBallot, retryableBallot } from '../src/pair/localBallot.js';
import { reply } from './helpers/pairReply.js';

const date = '20260428T174234123456Z-';
const uuid = 'AB123456-AAAA-BBBB-CCCC-FF123ABCDEF0';
const camera = date + 'IMG_1234.jpg';
const padded = camera.replace('Z-', '000Z-');
const cases = [
  [date + uuid + '-123-123456789ABCDEF0.jpg', date + uuid + '.jpg', uuid.toLowerCase() + '.png'],
  [date + 'test_12345678901_o_98765432109_o.jpg', date + 'test_12345678901_o.jpg', 'x123456789012.jpg'],
  [camera, padded, padded.toLowerCase()],
];
const item = (filename) => ({ id: digest(filename), filename });
const minutes = [{ speaker: 'A', text: 'Which one?' }];

describe.each(['luna', 'meta'])('routine %s recovery', (role) => {
  const { model, reserveMicros } = PAIR_PROFILE[role];
  function fixture(first = 'first.jpg') {
    const files = [first, ...Array.from({ length: 9 }, (_, i) => i + '.jpg')];
    const wire = {
      files,
      role,
      roster: ['A'],
      reserveMicros,
      requestHash: digest('request'),
      model_sha256: digest(model),
      filenameHashes: files.map(digest),
    };
    const decisions = files.map((filename) => ({ filename, decision: 'keep', reason: 'Focus' }));
    const raw = (body) =>
      reply(role === 'luna', files, typeof body === 'string' ? body : JSON.stringify(body)).json();
    const items = files.map(item);
    const map = new Map(items.map((x) => [x.id, x]));
    return { wire, decisions, raw, ctx: { plan: { inv: { items } }, map } };
  }

  it('keeps strict and locally usable results out of paid repair', async () => {
    const { wire, decisions, raw, ctx } = fixture();
    const strict = await raw({ minutes, decisions });
    expect(localBallot(ctx, wire, strict)).toBeNull();
    expect(retryableBallot(wire, strict)).toBe(false);
    for (const body of [
      { decisions },
      { minutes, decisions: [...decisions, decisions[0]] },
      { minutes, 'decisions ordinarily': decisions },
    ]) {
      const data = await raw(body);
      const vote = localBallot(ctx, wire, data);
      expect(vote.decisions).toEqual(decisions);
      expect(vote).toStrictEqual(readReceipt(wire, data, { recovery: vote.warning }));
      expect(retryableBallot(wire, data)).toBe(false);
    }
  });

  it.each(cases)(
    'restores %s only with one match in the entire known project',
    async (full, short, collision) => {
      const { wire, decisions, raw, ctx } = fixture(full);
      const data = await raw({
        minutes,
        decisions: [{ ...decisions[0], filename: short }, ...decisions.slice(1)],
      });
      const before = structuredClone(data);
      const vote = localBallot(ctx, wire, data);
      expect(vote).toMatchObject({ decisions, restoredFilename: full });
      expect(vote.costMicros).toBeGreaterThan(0);
      expect(vote).toStrictEqual(readReceipt(wire, data, { recovery: vote.warning }));
      expect(retryableBallot(wire, data)).toBe(false);
      const [main, ...rest] = ctx.plan.inv.items;
      const late = { ...item(collision), late: true };
      expect(localBallot({ ...ctx, pendingIntake: [late] }, wire, data)).toBeNull();
      ctx.originals = new Map(ctx.map);
      ctx.originals.set(late.id, late);
      expect(localBallot(ctx, wire, data)).toBeNull();
      ctx.originals.delete(late.id);
      ctx.plan.inv.items = [...rest, late];
      expect(localBallot(ctx, wire, data)).toBeNull();
      ctx.plan.inv.items = rest;
      expect(localBallot(ctx, wire, data)).toBeNull(); // no registered late addition
      ctx.originals.set(main.id, { ...main, late: true });
      expect(localBallot(ctx, wire, data)).toStrictEqual(vote);
      ctx.originals.delete(main.id);
      ctx.map.delete(main.id);
      expect(localBallot(ctx, wire, data)).toBeNull();
      ctx.plan.inv.items = [...rest, { ...main, id: digest('wrong') }];
      expect(localBallot(ctx, wire, data)).toBeNull();
      expect(data).toEqual(before);
    }
  );

  it('allows only unrepairable incomplete or conflicting decisions on known files', async () => {
    const { wire, decisions, raw, ctx } = fixture();
    for (const body of [
      { minutes },
      { minutes, decisions: [] },
      { minutes, decisions: decisions.slice(1) },
      { minutes, decisions: [...decisions, { ...decisions[0], decision: 'aside' }] },
      { minutes, decisions: [{ ...decisions[0], reason: '' }, ...decisions.slice(1)] },
      { minutes, decisions: [{ ...decisions[0], decision: 'maybe' }, ...decisions.slice(1)] },
    ]) {
      const data = await raw(body);
      expect(() => readWire(wire, data)).toThrow(expect.objectContaining({ code: 'INVALID_REPLY' }));
      expect(localBallot(ctx, wire, data)).toBeNull();
      expect(retryableBallot(wire, data)).toBe(true);
    }
    const first = decisions[0];
    for (const body of [
      '{',
      {},
      null,
      { minutes, decisions: [{ ...first, filename: 'unknown.jpg' }] },
      { minutes, decisions: [first], extra: true },
      { minutes, decisions: [{ ...first, extra: true }] },
      { minutes, decisions: [{ ...first, reason: 'sk-' + 'x'.repeat(40) }] },
      '{"decisions":[ ],"decis\\u0069ons":[]}',
    ]) {
      expect(retryableBallot(wire, await raw(body))).toBe(false);
    }
  });

  it('requires a consistent completion and a nonzero output meter for a text answer', async () => {
    const { wire, raw, ctx, decisions } = fixture();
    for (const patch of [
      (data) => {
        data.usage[role === 'luna' ? 'output_tokens' : 'completion_tokens'] = 0;
      },
      (data) => {
        data[role === 'luna' ? 'output' : 'choices'][0].status = 'incomplete';
      },
      (data) => {
        data.refusal = 'Declined';
      },
    ]) {
      for (const body of [{ decisions }, { minutes, decisions: [] }]) {
        const data = await raw(body);
        patch(data);
        expect(localBallot(ctx, wire, data)).toBeNull();
        expect(retryableBallot(wire, data)).toBe(false);
      }
    }
  });

  it('keeps unsafe, unbound, unmetered or unfinished evidence held', async () => {
    const { wire, raw } = fixture();
    const data = await raw({ minutes, decisions: [] });
    for (const change of [{ reserveMicros: 1 }, { nativeReceipt: {} }, { request: {} }, { filenameHashes: [] }])
      expect(retryableBallot({ ...wire, ...change }, data)).toBe(false);
    const refused = structuredClone(data),
      tools = structuredClone(data);
    if (role === 'luna') {
      refused.output[0].content = [{ type: 'refusal', refusal: 'No' }];
      tools.output.push({ type: 'function_call' });
    } else {
      refused.choices[0].message.refusal = 'No';
      tools.choices[0].message.tool_calls = [{}];
    }
    for (const change of [
      refused,
      tools,
      { id: '' },
      { model: 'wrong' },
      { usage: {} },
      { usage: { ...data.usage, total_tokens: 0 } },
      role === 'luna'
        ? { status: 'incomplete' }
        : { choices: [{ ...data.choices[0], finish_reason: 'length' }] },
    ])
      expect(retryableBallot(wire, { ...data, ...change })).toBe(false);
  });
});
