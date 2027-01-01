import { describe, expect, it, vi, afterEach } from 'vitest';
import { PAIR_PROFILE, createWire, readWire, sendWire } from '../src/pair/wire.js';
import { digest } from '../src/core/anthropic.js';
import { readReceipt, recoveredReply } from '../src/core/pairReceipt.js';
import { filenameMode } from '../src/core/pairLabels.js';
import { main } from '../src/pair/cli.js';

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

const originals = ['20261215T001234567890Z-DSCF0123 - Meeting “Étage”.JPG',
  '20261215T001234567891Z-DSCF0123 - Meeting “Étage”.JPG', 'P01.jpg',
  'Econo Lodge #1.jpg', 'A & B.jpg', 'keep all.jpg', 'DSC 1.jpg', 'dsc 1.jpg', '2.jpg', '3.jpg'];
const photos = { ...group, canonicalFilenames: true, items: group.items.map((item, i) => ({ ...item, filename: originals[i],
  id: digest(originals[i]), hash: digest(i), preparedHash: digest(i+1) })) };

it.each(['luna', 'meta'])('replays previously assigned full-name requests on %s', async role => {
  const w = await make(role, { group: photos });
  const legacy = await make(role, { group: { ...photos, canonicalFilenames: false, shortLabels: 2 } });
  expect(w.labels).toBeUndefined();
  expect(w.canonicalFilenames).toBe(true);
  expect(w.cacheKey).toBe(legacy.cacheKey);
  const input = w.request.input ?? w.request.messages;
  const system = role === 'luna' ? input[0].content.map(c => c.text).join('') : input[0].content;
  expect(system).toContain('filenames as data');
  expect(system).not.toContain('P02.jpg');
  const content = input[1].content;
  expect(originals.map((_, i) => JSON.parse(content[2 + i * 2].text).filename)).toEqual(originals);
  expect(originals.map((_, i) => content[3 + i * 2].image_url?.url ?? content[3 + i * 2].image_url))
    .toEqual(photos.items.map(item => item.dataUrl));
  for (const file of originals) expect(content[0].text).toContain(file);
  if (role === 'luna') {
    const properties = w.request.text.format.schema.properties.decisions.items.properties;
    expect(properties.filename.enum).toEqual(originals);
    expect(properties.reason.enum).toBeUndefined();
    expect(legacy.request.text.format.schema.properties.decisions.items.properties.filename.enum).toBeUndefined();
    const tail = await make(role, { group: { ...photos, items: photos.items.slice(0, 1) } });
    expect(tail.request.text.format.schema.properties.decisions.items.properties.filename.enum).toEqual(originals.slice(0, 1));
  }
  const data = value();
  data.decisions.forEach((row, i) => { row.filename = originals[i]; });
  const raw = votes => reply(role, JSON.stringify({ ...data, decisions: votes }));
  const ambiguous = reply(role, JSON.stringify(data).replace('"filename":', '"filename":"wrong.jpg","filename":'));
  expect(() => readReceipt(w, ambiguous, {})).toThrow();
  expect(recoveredReply(w, ambiguous)).toBeNull();
  expect(readReceipt(w, raw([...data.decisions].reverse()), {}).decisions.map(d => d.filename).sort())
    .toEqual([...originals].sort());
  for (const votes of [data.decisions.slice(1), [...data.decisions, data.decisions[0]],
    [{...data.decisions[0], filename: 'P02.jpg'}, ...data.decisions.slice(1)],
    [data.decisions[1], ...data.decisions.slice(1)]]) {
    expect(() => readReceipt(w, raw(votes), {})).toThrow();
    expect(recoveredReply(w, raw(votes))).toBeNull();
  }
});

it('replays the assigned format for both readers, including an unsent partner', async () => {
  const old = { ...photos, canonicalFilenames: false };
  const a = await make('luna', { group: { ...old, shortLabels: 2 } });
  const b = await make('meta', { group: photos });
  for (const role of ['luna', 'meta']) {
    const mode = filenameMode({ luna: { wire: a }, meta: { attempts: [] } }, 2);
    const replay = await make(role, { group: { ...old, ...mode } });
    expect(replay.requestHash).toBe((await make(role, { group: { ...old, shortLabels: 2 } })).requestHash);
    expect(filenameMode({ [role]: { wire: b } }, 2)).toEqual({ canonicalFilenames: true });
  }
  expect(filenameMode(undefined, 2)).toEqual({ canonicalFilenames: true, filenameEdition: 2 });
  expect(filenameMode({ meta: {wire:{files: originals}} }, 2)).toEqual({});
  expect(() => filenameMode({ luna:{wire:a}, meta:{wire:b} }, 2)).toThrow();
  expect(() => filenameMode({ luna:{wire:a} }, 3)).toThrow();
  expect(() => filenameMode({ luna:{attempts:[{}]} }, 2)).toThrow();
});

it.each(['luna', 'meta'])('gives %s original names without editorial direction and pins either reader', async role => {
  const fresh = { ...photos, ...filenameMode(undefined, 3) };
  const plain = await make(role, { group:fresh });
  const old = await make(role, { group:photos });
  expect(plain.requestHash).not.toBe(old.requestHash);
  expect(plain.cacheKey).toBe(old.cacheKey);
  expect(plain.filenameEdition).toBe(2);
  expect(JSON.stringify(plain.request)).not.toMatch(/archival clue|filenames as data|when naming a photograph/);
  expect(filenameMode({[role]:{wire:plain}},3)).toEqual({canonicalFilenames:true, filenameEdition:2});
  expect(() => filenameMode({luna:{wire:old},meta:{wire:plain}},3)).toThrow();
  expect(() => filenameMode({luna:{wire:{...plain,filenameEdition:3}}},3)).toThrow();
  await expect(make(role,{group:{...fresh,filenameEdition:3}})).rejects.toThrow();
  const notes=(plain.request.input??plain.request.messages).at(-1).content
    .filter(c=>c.text?.startsWith('{"filename"')).map(c=>JSON.parse(c.text).filename);
  expect(notes).toEqual(originals);
});

it.each(['--canonical-filenames','--plain-filenames'])('requires a separate stopped-tip upgrade without a retry grant %s', async flag => {
  const cmd = ['upgrade','--workspace','/missing','--approve','p','--workers','2000','--release','r',flag];
  await expect(main(cmd)).rejects.toThrow(/stopped tip/);
  const stopped = [...cmd,'--stopped-tip',digest('stopped')];
  await expect(main([...stopped,'--cache-recovery','auto'])).rejects.toThrow(/exactly one/);
  await expect(main([...stopped,'--new-retry-limit','500'])).rejects.toThrow(/retry limit/);
  await expect(main([...stopped,'--accept-preview',digest('preview'),'--dry-run'])).rejects.toThrow(/preview/);
});
