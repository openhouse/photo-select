import { check, digest, instructions, meter, schema } from './anthropic.js';

// Rates in 1e-10 USD per token: uncached input, cached input, output (including thinking).
const profiles = {
  'muse-ember-1.1': ['meta', 'high xhigh max', [700, 20, 3500]],
  'gemini-helium': ['google', 'medium high xhigh', [7500, 375, 37500]],
  'gemini-4-neon': ['google', 'medium high xhigh', [15000, 750, 75000]],
  'deepseek-flash': ['deepseek', 'high max', [3000, 60, 12000]],
  'mistral-5-flash': ['mistral', 'max', [2100, 250, 6000]],
  'mistral-5-nano': ['mistral', 'max', [1050, 125, 3000]],
};
export const routes = {
  meta: ['api.meta.ai', 'META_API_KEY'],
  google: ['generativelanguage.googleapis.com', 'GEMINI_API_KEY'],
  mistral: ['api.mistral.ai', 'MISTRAL_API_KEY'],
  deepseek: ['api.deepseek.com', 'DEEPSEEK_API_KEY'],
};
export const frontier = (provider) => Object.hasOwn(routes, provider);
export function challenger(common, max = 64000) {
  const { model, provider, effort, transport } = common;
  if (!Object.hasOwn(profiles, model)) return null;
  const [owner, levels, rates] = profiles[model];
  if (
    provider !== owner ||
    !levels.split(' ').includes(effort) ||
    transport !== (owner === 'google' ? 'batch' : 'direct')
  )
    return null;
  check(Number.isSafeInteger(max) && max > 0 && max <= 128000, 'Invalid frontier output cap.');
  return {
    ...common,
    max,
    rates,
    tariffDate: '2026-12-23',
    endpoint: routes[owner][0],
    release: owner === 'deepseek' ? 'DeepSeek-V4.1-Flash-1214' : model,
    window: owner === 'meta' ? 1048576 : 1000000,
    ...(owner === 'mistral' ? { hold: 'Verify hosted Max for this preview before sending.' } : {}),
    cache: 'photo-select/frontier/v1',
  };
}
export function encode(p, s, googlePrefix) {
  const guard = instructions(p),
    system = p.prompt + '\n' + guard;
  const user = [{ type: 'input_text', text: guard + (p.diff ? '\n' + p.diff : '') }, ...p.content];
  const { model, effort, max, provider } = s;
  check(!p.prefix || p.prompt.startsWith(p.prefix), 'Changed source prefix.');
  check(
    googlePrefix === undefined || (provider === 'google' && googlePrefix === 'split-v1' && p.prefix),
    'Google prefix splitting requires a frozen prefix.',
  );
  if (provider === 'google')
    return {
      model: 'models/' + model,
      systemInstruction: {
        parts: googlePrefix ? [{ text: p.prefix }, { text: system.slice(p.prefix.length) }] : [{ text: system }],
      },
      contents: [
        {
          role: 'user',
          parts: user.map((b) => {
            if (b.type === 'input_text') return { text: b.text };
            const [meta, data] = b.image_url.split(',');
            return { inlineData: { mimeType: meta.slice(5, -7), data } };
          }),
        },
      ],
      generationConfig: {
        responseMimeType: 'application/json',
        responseJsonSchema: schema(p.phase),
        maxOutputTokens: max,
        thinkingConfig: { thinkingLevel: effort.toUpperCase() },
      },
    };
  const parts = user.map((b) =>
    b.type === 'input_text'
      ? { type: 'text', text: b.text }
      : { type: 'image_url', image_url: { url: b.image_url } },
  );
  return {
    model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: parts },
    ],
    reasoning_effort: effort,
    response_format: { type: 'json_object' },
    ...(provider === 'meta' ? { max_completion_tokens: max } : { max_tokens: max }),
    ...(provider === 'deepseek' ? { thinking: { type: 'enabled' } } : {}),
    ...(provider === 'mistral' ? { prompt_cache_key: digest([s.cache, model, p.prefix]) } : {}),
  };
}
export const reserve = (s) => s.window * s.rates[0] + s.max * s.rates[2];
// The published DeepSeek calendar excludes PRC public holidays. Hold peak windows
// beyond this reviewed period until the next calendar and tariff review.
function factor(s, created) {
  if (s.provider !== 'deepseek') return 1;
  check(Number.isSafeInteger(created) && created > 0, 'Missing service UTC.');
  const d = new Date(created * 1000),
    h = d.getUTCHours();
  const peak = d.getUTCDay() % 6 !== 0 && ((h >= 1 && h < 4) || (h >= 6 && h < 10));
  if (!peak) return 0.5;
  check(d.toISOString().slice(0, 10) >= '2026-12-23' && d.getUTCFullYear() === 2026, 'Review holiday tariff.');
  return 1;
}
export function unpack(s, raw) {
  const google = s.provider === 'google',
    ds = s.provider === 'deepseek';
  const model = google ? raw.modelVersion : raw.model;
  check(model === s.model || (ds && model === s.release), 'Unverified model revision.');
  const u = google ? raw.usageMetadata : raw.usage;
  const input = google ? u.promptTokenCount : u.prompt_tokens;
  const read = google
    ? (u.cachedContentTokenCount ?? 0)
    : ds
      ? u.prompt_cache_hit_tokens
      : (u.prompt_tokens_details?.cached_tokens ?? (s.provider === 'mistral' ? 0 : undefined));
  const thinking = google ? (u.thoughtsTokenCount ?? 0) : (u.completion_tokens_details?.reasoning_tokens ?? 0);
  const output = google ? (u.candidatesTokenCount ?? 0) + thinking : u.completion_tokens;
  check(
    [input, read, output, thinking].every((n) => Number.isSafeInteger(n) && n >= 0) &&
      input > 0 &&
      read <= input &&
      thinking <= output &&
      output <= s.max &&
      input + output <= s.window &&
      (!ds || u.prompt_cache_miss_tokens === input - read) &&
      (!google || (u.totalTokenCount === input + output && !u.toolUsePromptTokenCount)) &&
      (u.total_tokens === undefined || u.total_tokens === input + output) &&
      !u.prompt_tokens_details?.cache_write_tokens,
    'Unverified token meter.',
  );
  const [cold, warm, out] = s.rates;
  const charge = ((input - read) * cold + read * warm + output * out) * factor(s, raw.created);
  const first = google ? raw.candidates?.[0] : raw.choices?.[0];
  const parts = google ? first?.content?.parts?.filter((x) => !x.thought) : first?.message?.content;
  const text = Array.isArray(parts)
    ? parts
        .filter((x) => google || x.type === 'text')
        .map((x) => x.text)
        .join('')
    : parts;
  const ok = google
    ? raw.candidates?.length === 1 && first.finishReason === 'STOP' && !raw.promptFeedback?.blockReason
    : raw.choices?.length === 1 && first.finish_reason === 'stop' && !first.message?.refusal;
  return {
    charge,
    msg: {
      id: google ? raw.responseId : raw.id,
      model: s.model,
      usage: meter(input - read, read, 0, output),
      stop_reason: ok ? 'end_turn' : 'held',
      content: [{ type: 'text', text }],
    },
  };
}
// Automatic caches do not report creation. The first measured full input
// is a conservative upper bound on the reusable prefix.
export function readerWidth(history) {
  if (history.length < 2) return 1;
  const first = history[0].usage,
    size = first?.input_tokens + first?.cache_read_input_tokens;
  if (
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    history.slice(1).some((a) => !(a.usage?.cache_read_input_tokens >= 0.95 * size))
  )
    return 0;
  return history.length < 4 ? 2 : 4;
}
export function validateRoute(s, destination) {
  const { model, provider, transport, effort, revision, geo, schema } = s;
  const current = challenger({ model, provider, transport, effort, revision, geo, schema }, s.max);
  check(
    current &&
      !current.hold &&
      current.endpoint === destination &&
      geo === 'global' &&
      Object.entries(current).every(([k, v]) => JSON.stringify(v) === JSON.stringify(s[k])),
    'Review held route, revision or tariff and plan again.',
  );
}

// Gemini Batch may finish (and cache) rows out of order. Each distinct job must
// demonstrate reuse on all but at most one row. A miss cannot fund a later job.
export function googleBatchWidth(history, isolateHolds = false) {
  if (!history.length) return 2;
  // The ledger must first verify any isolated hold and its settled charge.
  if (history.some((a) => a.state !== 'ok' && !(isolateHolds && a.state === 'held'))) return 0;
  return googleReadProof(history) === 'hit' ? 4 : 0;
}
export function googleReadCoverage(a) {
  const read = a.usage?.cache_read_input_tokens,
    fresh = a.usage?.input_tokens;
  if (![read, fresh].every((n) => Number.isSafeInteger(n) && n >= 0)) return null;
  const total = read + fresh;
  if (!Number.isSafeInteger(total) || !total) return null;
  const parts = a.nativeUsage?.promptTokensDetails;
  if (
    Array.isArray(parts) &&
    parts.length &&
    parts.every(
      (p) => ['TEXT', 'IMAGE'].includes(p?.modality) && Number.isSafeInteger(p.tokenCount) && p.tokenCount >= 0,
    ) &&
    parts.reduce((n, p) => n + p.tokenCount, 0) === total
  ) {
    const text = parts.filter((p) => p.modality === 'TEXT').reduce((n, p) => n + p.tokenCount, 0);
    if (text && read <= text) return read / text;
  }
  return read / total;
}
// A roster hold and a cache miss can occur on the same paid response.
export function googleReadProof(history) {
  if (!history.length) return 'unknown';
  const jobs = new Map();
  for (const a of history) {
    const coverage = googleReadCoverage(a);
    if (!a.batch || coverage === null) return 'unknown';
    const stats = jobs.get(a.batch) ?? { size: 0, readers: 0 };
    stats.size++;
    if (coverage >= 0.95) stats.readers++;
    jobs.set(a.batch, stats);
  }
  for (const job of jobs.values()) if (job.readers < Math.max(1, job.size - 1)) return 'miss';
  return 'hit';
}
