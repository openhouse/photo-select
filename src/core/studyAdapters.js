import { challenger, frontier, encode, reserve, unpack } from './frontier.js';
// Study routes are deliberately independent of production defaults.
import {
  profile,
  prepare,
  validatePacket,
  tariff,
  capacity,
  check,
  revision,
  digest,
  efforts,
  instructions,
  schema,
  meter,
} from './anthropic.js';
import { openAIProfile, chargeUnits } from './openaiProfiles.js';
import { buildCacheableResponsesPrompt } from './promptCaching.js';
import { buildXiaomiRequest, XIAOMI_MODEL, normalizeXiaomiUsage } from './xiaomi.js';

export function capability(row, effort, geo, probe) {
  const { model, transport, provider } = row;
  const max = probe ? 1024 : row.maxOutputTokens;
  if (provider === 'anthropic') return profile({ model, transport, effort, geo, max });
  check(!geo || geo === 'global', 'Geography unsupported by study route.');
  const common = { model, transport, provider, effort, revision, geo: 'global', schema: 'curation-1' };
  if (frontier(provider)) return challenger(common, max);
  if (provider === 'openai' || provider === 'openai-batch') {
    const p = openAIProfile(model);
    const supported =
      efforts.includes(effort) || (effort === 'none' && ['gpt-6-luna', 'gpt-6.1-terra'].includes(model));
    if (!p?.rates || p.transport !== transport || !supported) return null;
    return {
      ...common,
      provider: 'openai',
      thinking: 'reasoning',
      max: max ?? 128000,
      cache: 'photo-select/study/v1/30m',
    };
  }
  if (
    provider === 'xiaomi' &&
    ['mimo-v2.6-flash', XIAOMI_MODEL].includes(model) &&
    transport === 'direct' &&
    effort === 'default'
  ) {
    check(!max || max <= 8192, 'MiMo study output limit exceeded.');
    return { ...common, max: max ?? 8192, thinking: 'default', cache: 'automatic' };
  }
  return null;
}
export function prepareStudy(p, s, googlePrefix) {
  if (s.provider === 'anthropic') return prepare(p, s);
  validatePacket(p);
  if (frontier(s.provider)) return encode(p, s, googlePrefix);
  if (s.provider === 'xiaomi') {
    const messages = [
      { role: 'system', content: p.prompt },
      {
        role: 'user',
        content: p.content.map((b) =>
          b.type === 'input_text'
            ? { type: 'text', text: b.text }
            : { type: 'image_url', image_url: { url: b.image_url } },
        ),
      },
    ];
    return {
      ...buildXiaomiRequest({ messages, filenames: p.files, curators: p.curators, maxOutputTokens: s.max }),
      model: s.model,
    };
  }
  const guard = instructions(p);
  const fields = buildCacheableResponsesPrompt({
    model: s.model,
    instructions: p.prompt + '\n' + guard,
    input: [{ role: 'user', content: [{ type: 'input_text', text: guard }, ...p.content] }],
    promptCachePrefix: p.prefix,
  });
  if (fields.prompt_cache_key)
    fields.prompt_cache_key = 'photo-select:study:v1:' + digest([fields.prompt_cache_key, s]).slice(0, 32);
  return {
    model: s.model,
    ...fields,
    text: { format: { type: 'json_schema', name: 'curation', strict: true, schema: schema() } },
    reasoning: { effort: s.effort },
    max_output_tokens: s.max,
    store: false,
    ...(s.transport === 'flex' ? { service_tier: 'flex' } : {}),
  };
}
export function bound(s) {
  if (frontier(s.provider)) return reserve(s);
  if (s.provider === 'anthropic') return capacity(s);
  if (s.provider === 'openai')
    return chargeUnits(s.model, {
      input_tokens: 922000,
      output_tokens: s.max,
      input_tokens_details: { cached_tokens: 0, cache_write_tokens: 922000 },
    });
  return xiaomiCost(s, 1048576, 0, s.max);
}
function xiaomiCost(s, n, r, o) {
  check(
    [n, r, o].every((x) => Number.isSafeInteger(x) && x >= 0) && r <= n && n <= 1048576 && o <= s.max,
    'MiMo meter unavailable.',
  );
  const [input, read, output] = s.model === XIAOMI_MODEL ? [4350, 36, 8700] : [1400, 28, 2800];
  return (n - r) * input + r * read + o * output;
}
export function decode(s, raw) {
  if (frontier(s.provider)) return unpack(s, raw);
  const { usage: u } = raw;
  if (s.provider === 'anthropic') return { msg: raw, charge: tariff(s, u) };
  let charge, usage, text, ok;
  if (s.provider === 'openai') {
    const { cached_tokens: r, cache_write_tokens: w } = u.input_tokens_details;
    charge = chargeUnits(s.model, u);
    usage = meter(u.input_tokens - r - w, r, w, u.output_tokens);
    check(
      s.transport === 'flex'
        ? raw.service_tier === 'flex'
        : ['default', 'auto', 'batch'].includes(raw.service_tier),
      'Unexpected OpenAI tier.',
    );
    const parts = raw.output.filter((b) => b.type !== 'reasoning').flatMap((b) => b.content || []);
    ok = raw.status === 'completed' && parts.length === 1 && parts[0].type === 'output_text';
    text = parts[0]?.text;
  } else {
    const m = normalizeXiaomiUsage(u);
    check(!m.cacheWriteTokens, 'Unknown MiMo write charge.');
    charge = xiaomiCost(s, m.inputTokens, m.cachedInputTokens, m.outputTokens);
    usage = meter(m.inputTokens - m.cachedInputTokens, m.cachedInputTokens, 0, m.outputTokens);
    ok = raw.choices.length === 1 && raw.choices[0].finish_reason === 'stop' && !raw.choices[0].message.refusal;
    text = raw.choices[0]?.message?.content;
  }
  return {
    charge,
    msg: {
      id: raw.id,
      model: raw.model,
      usage,
      stop_reason: ok ? 'end_turn' : 'held',
      content: [{ type: 'text', text }],
    },
  };
}
