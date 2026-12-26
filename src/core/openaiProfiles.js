import {ramp, widthFor, proves} from './cacheAdmission.js';
// Capability evidence and review procedure in RFC 0016. Never infer Flex from a version.
// Batch/Flex base rates per million tokens, in ten-thousandths of a dollar.
// https://developers.openai.com/api/docs/pricing — ordinary, output, read, 30m write.
const models = new Map([
  ['gpt-6.3-astra',['batch',[40000,200000,2000,50000]]], ['gpt-6.2-sol',['batch',[10000,50000,500,12500]]],
  ['gpt-6.1-terra',['flex',[5000,25000,250,6250]]], ['gpt-6-luna',['flex',[500,2500,50,625]]],
  // Existing routes without an up-to-date tariff stay outside capped dispatch.
  ['gpt-6.2-astra',['batch']], ['gpt-6.1-sol',['flex']], ['gpt-6-astra',['flex']],
  ['gpt-6-sol',['flex']], ['gpt-5.6-terra',['flex']],
]);

export function openAIProfile(model) {
  const [transport,rates]=models.get(model) ?? [];
  if (transport) return {transport,rates:rates?.slice(),reviewed:rates?'2026-12-22':undefined,
    contextWindow:1050000,maxInput:922000,maxOutputTokens:128000};
}

// Shared by CLI preflight, immediate submissions and deferred preparation.
const batchEfforts = new Set(['auto','minimal','low','medium','high','xhigh']);
const maxEffortModels = new Set(['gpt-6-luna']);

export function checkBatchModel(model, effort) {
  const profile = openAIProfile(model);
  if (!profile && /^gpt-(?:[6-9]|\d{2,})(?:\D|$)/i.test(model)) {
    throw new Error('Unreviewed OpenAI Batch model ' + model + '. Check model limits and service tier before submission.');
  }
  if (effort && !batchEfforts.has(effort) && !(effort === 'max' && maxEffortModels.has(model))) {
    throw Error(profile ? 'Unsupported Batch reasoning effort: ' + effort : 'invalid reasoningEffort: ' + effort);
  }
  if (profile && effort === 'minimal' && model.startsWith('gpt-6')) {
    throw new Error('Unsupported minimal reasoning for ' + model + '. Choose low, medium, high, xhigh' +
      (maxEffortModels.has(model) ? ' or max.' : '.'));
  }
  return profile;
}

export const unitsPerUSD = 1e10;
export function chargeUnits(model, usage) {
  const profile = openAIProfile(model);
  if (!profile?.rates) throw Error('No reviewed Batch/Flex price for '+model);
  const {input_tokens:n,output_tokens:o,input_tokens_details:d} = usage;
  const {cached_tokens:r,cache_write_tokens:w} = d || {};
  if (![n,o,r,w].every(v=>Number.isSafeInteger(v)&&v>=0) || r+w>n ||
      n>profile.maxInput || o>profile.maxOutputTokens || n+o>profile.contextWindow ||
      (d?.cache_write_tokens_details && (d.cache_write_tokens_details.ttl_30m_tokens!==w ||
        d.cache_write_tokens_details.ttl_12h_tokens!==0))) throw Error('Unverifiable billed usage. Keep reservation.');
  const [input,output,read,write]=profile.rates;
  return ((n-r-w)*input+r*read+w*write)*(n>272000?2:1)+o*output*(n>272000?1.5:1);
}

export function chargeUSD(model,usage) { return chargeUnits(model,usage)/unitsPerUSD; }

// The same admission decision for a provisional estimate and a real prepared request.
export function planWave({model,workers,budgetUSD,spent=0,remaining,key,prior,guard,previous=0,now,preview=false}) {
  const profile=openAIProfile(model);
  if (!profile?.rates || !Number.isSafeInteger(workers) || workers<1 ||
      !Number.isSafeInteger(now) || (!preview && now>Date.parse(profile.reviewed)+90*86400000))
    throw Error('Review model, price, workers and profile date before using the shared planner.');
  const cap=preview?Number.MAX_SAFE_INTEGER:Math.round(Number(budgetUSD)*unitsPerUSD);
  if ((!preview && !/^\d+(\.\d{1,6})?$/.test(String(budgetUSD))) || !Number.isSafeInteger(cap) || cap<=0 ||
      !Number.isSafeInteger(spent) || spent<0) throw Error('Invalid OpenAI base budget or spend.');
  const reserve=chargeUnits(model,{input_tokens:profile.maxInput,output_tokens:profile.maxOutputTokens,
    input_tokens_details:{cached_tokens:0,cache_write_tokens:profile.maxInput}});
  const age=now/1000-prior?.created;
  const role=!key?'ordinary':guard && !guard.passed?'recheck':!prior && !guard?'seed'
    : !previous || !(age>=0 && age<1800)?'probe':'reader';
  const limit=role==='reader'?ramp(previous,queuedCachePolicy.longContextReaderLimit):1;
  const width=widthFor(limit,workers,remaining,cap-spent,reserve);
  if (remaining && width<1) throw Error('OpenAI budget cannot reserve the next group. No new submissions.');
  return {transport:profile.transport,profile:profile.reviewed,cap,reserve,width,role};
}

export function verifiedRead(usage, required, seed = false) {
  const { cached_tokens: cached, cache_write_tokens: writes = 0 } = usage?.input_tokens_details || {};
  const detail = usage?.input_tokens_details?.cache_write_tokens_details;
  if (detail !== undefined && (detail?.ttl_30m_tokens !== writes || detail?.ttl_12h_tokens !== 0)) return false;
  return Number.isSafeInteger(usage?.input_tokens) && Number.isSafeInteger(cached)
    && Number.isSafeInteger(writes) && writes >= 0 && cached + writes <= usage.input_tokens
    && cached >= 0 && proves(cached + (seed ? writes : 0), required);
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

export function cachePolicyFor(model, solPairedProbe) {
  if (!solPairedProbe) return queuedCachePolicy;
  if (model !== 'gpt-6.2-sol') throw Error('--sol-paired-probe requires gpt-6.2-sol.');
  return {...queuedCachePolicy, probeLimit:2, readerLimit:2, longContextReaderLimit:2};
}

export function prefixEstimate(model, prefixTokens, estimatedInput, requests) {
  const rates=openAIProfile(model==='gpt-6.2-astra'?'gpt-6.3-astra':model)?.rates;
  if (!rates) return;
  const scale=prefixTokens*(estimatedInput>272000?2:1)/unitsPerUSD;
  const write=scale*rates[3], read=scale*rates[2];
  return {write, read, oneWriteThenReads:requests ? write + (requests-1)*read : 0,
    twoWritesAtRisk:Math.min(requests,2)*write};
}
