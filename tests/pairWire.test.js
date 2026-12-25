import { describe, expect, it, vi, afterEach } from 'vitest';
import { PAIR_PROFILE, createWire, readWire, sendWire } from '../src/pair/wire.js';
import { digest } from '../src/core/anthropic.js';

afterEach(() => vi.restoreAllMocks());
const context = 'One quiet meeting. '.repeat(350);
const group = {
  roster: ['A', 'B'],
  items: Array.from({ length: 10 }, (_, i) => ({
    filename: i + '.jpg',
    people: i ? [] : ['C'],
    dataUrl: 'data:image/jpeg;base64,' + Buffer.from('photo' + i).toString('base64'),
  })),
};
const make = (role, options = {}) => createWire({ role, group, context, ...options });
const value = () => ({
  decisions: group.items.map(({ filename }) => ({ filename, decision: 'keep', reason: 'Gestures' })),
  minutes: [{ speaker: 'A', text: 'What should follow?' }],
});
const reply = (role, content = JSON.stringify(value())) =>
  role === 'luna'
    ? {
        id: 'resp_1',
        model: 'gpt-6-luna',
        status: 'completed',
        service_tier: 'flex',
        output: [{ type: 'message', content: [{ type: 'output_text', text: content }] }],
        usage: {
          input_tokens: 600000,
          output_tokens: 400,
          input_tokens_details: { cached_tokens: 0, cache_write_tokens: 550000 },
        },
      }
    : {
        id: 'meta1',
        model: 'muse-ember-1.1',
        choices: [{ finish_reason: 'stop', message: { content } }],
        usage: {
          prompt_tokens: 600000,
          completion_tokens: 400,
          prompt_tokens_details: { cached_tokens: 540000 },
        },
      };

it('uses the same prompt, names, notes, whitelist, order and bytes across wire formats', async () => {
  const a = await make('luna'),
    b = await make('meta');
  expect(a.request.service_tier).toBe('flex');
  expect(a.request.reasoning.effort).toBe('max');
  expect(b.request.reasoning_effort).toBe('xhigh');
  expect(a.request.prompt_cache_options).toEqual({ mode: 'explicit', ttl: '30m' });
  const system = a.request.input[0].content.map((c) => c.text).join('');
  expect(system).toBe(b.request.messages[0].content);
  expect(system).toContain(context);
  expect(a.promptHash).toBe(b.promptHash);
  const parts = a.request.input[1].content.map((c) => c.text ?? c.image_url);
  expect(parts).toEqual(b.request.messages[1].content.map((c) => c.text ?? c.image_url.url));
  expect(parts[0]).toContain(JSON.stringify(group.roster));
  expect(parts[0]).toContain('minutes, decisions');
  expect(parts.at(-1)).toBe(group.items.at(-1).dataUrl);
  expect(JSON.parse(parts[2])).toEqual({ filename: '0.jpg', people: ['C'] });
  expect(a.requestHash).toBe(digest(a.request));
  expect(a.requestHash).not.toBe(b.requestHash);
  const changed = await make('luna', { group: { ...group, items: group.items.slice(1) } });
  expect(changed.cacheKey).toBe(a.cacheKey);
  expect(changed.requestHash).not.toBe(a.requestHash);
});

it('rejects unreviewed destinations, duplicate filenames, missing metadata and remote images', async () => {
  await expect(make('elsewhere')).rejects.toThrow();
  const f = group.items[0];
  for (const items of [[], [f, f], [{ ...f, people: undefined }], [{ ...f, dataUrl: 'https://example.org' }]])
    await expect(make('meta', { group: { ...group, items } })).rejects.toThrow();
});

describe.each(['luna', 'meta'])('%s', (role) => {
  it('verifies the local request before a single direct attempt and surfaces HTTP holds', async () => {
    const w = await make(role);
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-24'));
    const fetcher = vi.fn(async (url, init) => {
      expect(url).toBe(
        role === 'luna' ? 'https://api.openai.com/v1/responses' : 'https://api.meta.ai/v1/chat/completions'
      );
      expect(init.redirect).toBe('error');
      expect(digest(init.body)).toEqual(w.requestHash);
      return new Response('private body', { status: 520 });
    });
    const opts = { key: 'synthetic-key', fetcher };
    await expect(sendWire(w, opts)).rejects.toMatchObject({ status: 520 });
    await expect(sendWire({ ...w, request: { ...w.request, model: 'changed' } }, opts)).rejects.toThrow();
    now.mockReturnValue(Date.parse('2027-12-24'));
    await expect(sendWire(w, opts)).rejects.toThrow(/pricing/);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('prices the cold envelope separately from paid usage and replays without image data', async () => {
    const { request, ...w } = await make(role);
    const answer = readWire(w, reply(role));
    expect(answer).toMatchObject(value());
    expect(w.reserveMicros).toBe(PAIR_PROFILE[role].reserveMicros);
    expect(w.reserveMicros).toBe(role === 'luna' ? 163250 : 95801);
    expect(answer.costMicros).toBe(role === 'luna' ? 73900 : 5420);
    expect(answer.cacheRatio).toBe(role === 'luna' ? 0 : 0.9);
    expect(answer.seedRatio).toBe(role === 'luna' ? 1 : 0.9);
    expect(readWire(await make(role, { context: '' }), reply(role)).cacheRatio).toBeNull();
    expect((await make(role, { repair: true })).requestHash).toBe(w.requestHash);
    expect(request.model).toBe(PAIR_PROFILE[role].model);
  });

  it('allows parse repair only for a completed, metered, malformed answer', async () => {
    const w = await make(role);
    expect(() => readWire(w, reply(role, '{'))).toThrow(
      expect.objectContaining({ code: 'PARSE', meter: expect.objectContaining({ id: reply(role).id }) })
    );
    for (const raw of [
      { ...reply(role), model: 'other' },
      { ...reply(role), usage: {} },
      role === 'luna' ? { ...reply(role), service_tier: 'default' } : { ...reply(role), choices: [] },
    ])
      expect(() => readWire(w, raw)).toThrow();
    for (const patch of [
      { extra: 1 },
      { minutes: [{ speaker: 'Unlisted', text: 'Now?' }] },
      { minutes: [{ speaker: 'A', text: 'No question' }] },
      { decisions: value().decisions.slice(1) },
      { decisions: [...value().decisions, value().decisions[0]] },
    ])
      expect(() => readWire(w, reply(role, JSON.stringify({ ...value(), ...patch })))).toThrow(
        expect.objectContaining({ code: 'INVALID_REPLY' })
      );
  });
});

it('preserves punctuation and diacritics and keeps a malformed transport outside parse repair', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-24'));
  const roster = ['Prof. Example', 'L. Éxample / B (one, two?)'];
  const item = { ...group.items[0], people: roster };
  const w = await make('meta', { group: { items: [item], roster } });
  expect(JSON.parse(w.request.messages[1].content[2].text).people).toEqual(roster);
  const http = { key: 'synthetic-key', fetcher: async () => new Response('{') };
  await expect(sendWire(w, http)).rejects.toThrow(/transport envelope/);
});

it('never credits a Flex rewrite as a read and holds unverifiable tiers or write fees', async () => {
  const w = await make('luna');
  const bad = reply('luna');
  bad.usage.input_tokens_details.cache_write_tokens_details = { ttl_30m_tokens: 0, ttl_12h_tokens: 550000 };
  expect(() => readWire(w, bad)).toThrow(/usage/);
  expect(() => readWire(w, { ...reply('luna'), service_tier: 'default' })).toThrow(/tier/);
  const hit = reply('luna');
  hit.usage.input_tokens_details = { cached_tokens: w.prefixTokens, cache_write_tokens: 0 };
  expect(readWire(w, hit).cacheRatio).toBe(1);
  expect(readWire(w, reply('luna')).cacheRatio).toBe(0);
});

it('accepts a single Meta text block and rejects parallel actions or ambiguous replies', async () => {
  const w = await make('meta');
  const raw = reply('meta');
  const message = raw.choices[0].message;
  message.tool_calls = [];
  message.content = [{ type: 'text', text: message.content }];
  expect(readWire(w, raw)).toMatchObject(value());
  message.tool_calls.push({ type: 'function' });
  expect(() => readWire(w, raw)).toThrow(/held/);
  message.tool_calls = [];
  message.content.push({ type: 'text', text: ' ' });
  expect(() => readWire(w, raw)).toThrow(/held/);
});

it('keeps long Flex deliberations out of the five-minute HTTP header timeout', async () => {
  const { getGlobalDispatcher } = await import('undici');
  const spy = vi.spyOn(getGlobalDispatcher(), 'dispatch').mockReturnValue(true);
  vi.stubGlobal('fetch', async (url, init) => {
    expect(init.redirect).toBe('error');
    init.dispatcher.dispatch({ headersTimeout: 300000, bodyTimeout: 300000 }, {});
    return Response.json(reply('luna'));
  });
  try {
    await sendWire(await make('luna'), { key: 'synthetic-key' });
    expect(spy.mock.calls[0][0]).toMatchObject({ headersTimeout: 1800000, bodyTimeout: 1800000 });
  } finally {
    spy.mockRestore();
    vi.unstubAllGlobals();
  }
});

it.each(['luna', 'meta'])('rejects contradictory effort in a %s envelope', async (role) => {
  const wire = await make(role);
  const response = { ...reply(role), reasoning: { effort: 'medium' }, reasoning_effort: 'medium' };
  expect(() => readWire(wire, response)).toThrow();
});

it('preserves free-text speaker evidence on pinned ordinary receipts only', async () => {
  const wire = await make('luna');
  const old = value();
  old.minutes[0].speaker = 'A (simulated)';
  const raw = reply('luna', JSON.stringify(old));
  const nativeReceipt = {
    adapter: 'ordinary-flex-panel-v1',
    rawHash: digest(raw),
    requestHash: wire.requestHash,
  };
  const imported = { ...wire, nativeReceipt };
  expect(() => readWire(wire, raw)).toThrow();
  expect(readWire(imported, raw)).toMatchObject({ minutes: old.minutes, dialogueReview: true });
  expect(() => readWire({ ...imported, role: 'meta' }, raw)).toThrow();
  expect(() => readWire({ ...imported, requestHash: 'a'.repeat(64) }, raw)).toThrow();
  expect(() => readWire(imported, { ...raw, id: 'resp_2' })).toThrow();
  await expect(
    sendWire(imported, {
      fetcher: async () => {
        throw Error('unexpected');
      },
    })
  ).rejects.toThrow(/dispatch/);
  old.decisions.pop();
  const invalid = reply('luna', JSON.stringify(old));
  expect(() =>
    readWire({ ...wire, nativeReceipt: { ...nativeReceipt, rawHash: digest(invalid) } }, invalid)
  ).toThrow();
});

it.each(['luna', 'meta'])('maps unique %s aliases without changing speaker text, votes or the request', async role => {
  const roster = ['Prof. Ana Nord', 'Lee Hart (director)', 'Éva “E” O’Neil (east hall)', 'Bo (bo@example.org)'];
  const wire = await make(role, { group: { ...group, roster } });
  const labels = [
    'Prof. Nord', 'Lee Hart', roster[1], 'Professor Lee Hart', 'Ana Nord',
    'E\u0301va  "E" O\'Neil (gallery (east))', 'Bo', 'Lee Hart',
  ];
  const body = { ...value(), minutes: labels.map(speaker => ({ speaker, text: 'Next?' })) };
  const raw = reply(role, JSON.stringify(body));
  const before = digest([wire, raw]);
  const result = readWire(wire, raw);
  expect(result.speakerMatches).toEqual([
    { turn: 0, index: 0 }, { turn: 1, index: 1 }, { turn: 3, index: 1 }, { turn: 4, index: 0 },
    { turn: 5, index: 2 }, { turn: 6, index: 3 }, { turn: 7, index: 1 },
  ]);
  expect(result.minutes).toEqual(body.minutes);
  expect(result.decisions).toEqual(body.decisions);
  expect(digest([wire, raw])).toBe(before);
  const exact = readWire(wire, reply(role, JSON.stringify({ ...value(), minutes: [body.minutes[2]] })));
  expect(exact.speakerMatches).toBeUndefined();
  expect(exact.costMicros).toBe(result.costMicros);
});

it('holds ambiguous, partial, invented or unsafe aliases and still checks all votes and minutes', async () => {
  const roster = ['Prof. Ana Nord', 'Bo Nord', 'Lee Hart (writer)', 'Lee Hart (singer)', 'Jae Diaz (artist)'];
  const wire = await make('luna', { group: { ...group, roster } });
  const alias = { speaker: 'Jae Diaz', text: 'Next?' };
  for (const patch of [
    ...['Prof. Nord', 'Lee Hart', 'Lee Hart (studio)', 'Diaz', 'Jae', 'Jae D', 'May Noon', null, '  ',
      'Jae Diaz (artist) and Lee Hart (writer)', 'Jae Diaz (sk-' + 'x'.repeat(28) + ')']
      .map(speaker => ({ minutes: [alias, { ...alias, speaker }] })),
    { minutes: [{ ...alias, text: 'No question' }] },
    { minutes: [{ ...alias, other: true }] },
    { decisions: value().decisions.slice(1) },
    { decisions: [...value().decisions, value().decisions[0]] },
    { speakerMatches: [] },
  ]) {
    const raw = reply('luna', JSON.stringify({ ...value(), minutes: [alias], ...patch }));
    expect(() => readWire(wire, raw)).toThrow(expect.objectContaining({ code: 'INVALID_REPLY' }));
  }
});
