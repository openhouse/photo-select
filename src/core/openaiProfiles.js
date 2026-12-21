// Capability evidence and review procedure in RFC 0016. Never infer Flex from a version.
const transports = new Map([
  ['gpt-6.3-astra', 'batch'], ['gpt-6.2-astra', 'batch'], ['gpt-6.2-sol', 'batch'],
  ['gpt-6.1-terra', 'flex'], ['gpt-6.1-sol', 'flex'], ['gpt-6-astra', 'flex'],
  ['gpt-6-sol', 'flex'], ['gpt-6-luna', 'flex'], ['gpt-5.6-terra', 'flex'],
]);

export function openAIProfile(model) {
  const transport = transports.get(model);
  if (transport) return { transport, contextWindow: 1050000, maxInput: 922000, maxOutputTokens: 128000 };
}

export function checkBatchModel(model, effort) {
  const profile = openAIProfile(model);
  if (!profile && /^gpt-(?:[6-9]|\d{2,})(?:\D|$)/i.test(model)) {
    throw new Error('Unreviewed OpenAI Batch model ' + model + '. Check model limits and service tier before submission.');
  }
  if (profile && effort && !['minimal','auto','low','medium','high','xhigh'].includes(effort)) {
    throw Error('Unsupported Batch reasoning effort: ' + effort);
  }
  if (profile && effort === 'minimal' && model.startsWith('gpt-6')) {
    throw new Error('Unsupported minimal reasoning for ' + model + '. Choose low, medium, high or xhigh.');
  }
  return profile;
}

export function verifiedRead(usage, required, seed = false) {
  const { cached_tokens: cached, cache_write_tokens: writes = 0 } = usage?.input_tokens_details || {};
  const detail = usage?.input_tokens_details?.cache_write_tokens_details;
  if (detail !== undefined && (detail?.ttl_30m_tokens !== writes || detail?.ttl_12h_tokens !== 0)) return false;
  return Number.isSafeInteger(usage?.input_tokens) && Number.isSafeInteger(cached)
    && Number.isSafeInteger(writes) && writes >= 0 && cached + writes <= usage.input_tokens
    && cached >= 0 && cached + (seed ? writes : 0) >= Math.max(1, required);
}

// A write can preserve finished work but cannot prove that another request
// will read it. Only a warm first read followed by the same full, short-lived
// write qualifies for a single fresh probe. Never infer a hit from diagnostics.
export function canRecheckRewrite(seed, current, required) {
  const d = current.usage?.input_tokens_details;
  const ttl = d?.cache_write_tokens_details;
  return seed?.role === 'seed' && seed.id && current.id && current.id !== seed.id
    && typeof current.id === 'string' && typeof seed.id === 'string'
    && current.model === seed.model && current.tier === seed.tier
    && Number.isSafeInteger(seed.created) && Number.isSafeInteger(current.created)
    && current.created >= seed.created && current.created - seed.created < 1800
    && current.diagnostic?.type !== 'cache_miss'
    && verifiedRead(seed.usage, required) && seed.usage.input_tokens_details.cache_write_tokens === 0
    && verifiedRead(current.usage, required, true) && d.cached_tokens === 0
    && d.cache_write_tokens === seed.usage.input_tokens_details.cached_tokens
    && ttl?.ttl_30m_tokens === d.cache_write_tokens && ttl.ttl_12h_tokens === 0;
}

export const queuedCachePolicy = Object.freeze({
  ttl:'30m', minimumReadFraction:0.95, maxWarmStartRewritesPerLevelAndKey:1, longContextReaderLimit:4,
});

export function prefixEstimate(model, prefixTokens, estimatedInput, requests) {
  if (!['gpt-6.3-astra','gpt-6.2-astra','gpt-6.2-sol'].includes(model)) return;
  const rate = (model === 'gpt-6.2-sol' ? 1 : 4) * (estimatedInput > 272000 ? 2 : 1);
  const write = prefixTokens * rate * 1.25 / 1e6, read = prefixTokens * rate * 0.05 / 1e6;
  return {write, read, oneWriteThenReads:requests ? write + (requests-1)*read : 0,
    twoWritesAtRisk:Math.min(requests,2)*write};
}
