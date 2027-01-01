// RFC 0024. Share the reviewed study codecs and prices, never the study ledger.
import { check, digest, instructions, normalize, schema, validatePacket } from './anthropic.js';
import { bound, capability, decode } from './studyAdapters.js';
import { encode, validateRoute } from './frontier.js';
import { openAIProfile, unitsPerUSD } from './openaiProfiles.js';
import { buildCacheableResponsesPrompt } from './promptCaching.js';
import { sanitizePeople } from '../lib/people.js';

const micros = (units) => Math.ceil(units / (unitsPerUSD / 1e6));
function pin(provider, model, transport, effort) {
  const s = capability({ provider, model, transport }, effort, 'global');
  check(s, 'Unreviewed paired profile.');
  const p = provider === 'openai' ? openAIProfile(model) : s;
  return Object.freeze({
    ...s,
    rates: Object.freeze([...p.rates]),
    tariffDate: p.reviewed ?? s.tariffDate,
    endpoint: s.endpoint ?? 'api.openai.com',
    reserveMicros: micros(bound(s)),
  });
}
export const PAIR_PROFILE = Object.freeze({
  luna: pin('openai', 'gpt-6-luna', 'flex', 'max'),
  meta: pin('meta', 'muse-ember-1.1', 'direct', 'xhigh'),
});
function profile(role) {
  check(Object.hasOwn(PAIR_PROFILE, role), 'Unknown reader.');
  return PAIR_PROFILE[role];
}

const nonempty = (x) => typeof x === 'string' && x.trim();
export function packet(group, prompt, prefix) {
  const { items, roster } = group;
  check(Array.isArray(roster) && roster.every(nonempty), 'Invalid curator registry.');
  const content = [{ type: 'input_text', text: 'Here are the images:\nRespond in json format.' }];
  for (const { filename, people, dataUrl } of items) {
    check(
      nonempty(filename) &&
        !/[\0/]/.test(filename) &&
        Array.isArray(people) &&
        people.every(nonempty) &&
        sanitizePeople(people).length === people.length,
      'Missing or invalid notes.'
    );
    check(
      typeof dataUrl === 'string' &&
        /^data:image\/(jpeg|png|webp|gif);base64,[a-zA-Z0-9+/]+={0,2}$/.test(dataUrl),
      'A prepared local image is required.'
    );
    const text = JSON.stringify(people.length ? { filename, people } : { filename });
    content.push({ type: 'input_text', text }, { type: 'input_image', image_url: dataUrl, detail: 'high' });
  }
  const p = {
    files: items.map((i) => i.filename),
    curators: [...roster],
    prompt,
    prefix,
    content,
    phase: 'triage',
  };
  validatePacket(p);
  return p;
}

// The two services see identical developer instructions and ordered user blocks.
// Only transport fields and decoding constraints differ.
export function pairRequest(role, p, prefixTokens, canonical = false) {
  const s = profile(role);
  if (role === 'meta') {
    validateRoute(s, 'api.meta.ai');
    return encode(p, s);
  }
  const ballot = schema();
  // Replace the entire property. The base schema shares its string descriptor.
  if (canonical) ballot.properties.decisions.items.properties.filename = { type: 'string', enum: [...p.files] };
  const guard = instructions(p);
  const fields = buildCacheableResponsesPrompt({
    model: s.model,
    instructions: p.prompt + '\n' + guard,
    input: [{ role: 'user', content: [{ type: 'input_text', text: guard }, ...p.content] }],
    promptCachePrefix: p.prefix,
    prefixTokens,
  });
  if (fields.prompt_cache_key)
    fields.prompt_cache_key = 'photo-select:pair:v1:' + digest([fields.prompt_cache_key, s]).slice(0, 32);
  return {
    model: s.model,
    ...fields,
    service_tier: 'flex',
    store: false,
    reasoning: { effort: s.effort },
    max_output_tokens: s.max,
    text: { format: { type: 'json_schema', name: 'curation', strict: true, schema: ballot } },
  };
}

export function checkDispatch({ role, request, requestHash, reserveMicros, nativeReceipt }, now) {
  check(!nativeReceipt, 'Historical evidence is ineligible for dispatch.');
  const s = profile(role);
  if (role === 'meta') validateRoute(s, s.endpoint);
  check(now <= Date.parse(s.tariffDate) + 90 * 86400000, 'Review paired pricing before dispatch.');
  check(
    request?.model === s.model &&
      requestHash === digest(request) &&
      reserveMicros === s.reserveMicros &&
      (role === 'luna'
        ? request.reasoning?.effort === s.effort &&
          request.service_tier === s.transport &&
          request.max_output_tokens === s.max &&
          request.store === false
        : request.reasoning_effort === s.effort && request.max_completion_tokens === s.max),
    'Paired request changed before dispatch.'
  );
  return s.provider;
}

// Match only within this request. Titles and a trailing tag description can
// vary in the dialogue. Never split a label at an internal parenthesis.
function speakerName(label) {
  if (!nonempty(label) || /\p{Cc}/u.test(label)) return null;
  const text = label.normalize('NFC').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\p{Zs}+/gu, ' ').trim();
  const start = text.indexOf(' (');
  if (start >= 0) {
    let depth = 1;
    for (const c of text.slice(start + 2)) {
      if (depth === 0) return null;
      if (c === '(') depth++;
      else if (c === ')') depth--;
    }
    if (depth) return null;
  }
  const base = start < 0 ? text : text.slice(0, start);
  const name = base.replace(/^(Prof\.?|Professor) /, '');
  return name && !/[()]/.test(name) ? { name, title: base !== name, tag: start >= 0 } : null;
}

function readPanel(msg, files, roster) {
  const policy = { files, curators: roster, phase: 'triage' };
  try {
    return normalize(msg, policy);
  } catch (error) {
    // Only retry after the original bytes passed block, key and credential checks.
    if (error.message !== 'Invalid minutes or speaker.') throw error;
  }
  const block = msg.content.find(b => b.type === 'text');
  const value = JSON.parse(block.text);
  const names = roster.map(speakerName);
  const speakerMatches = [];
  const minutes = value.minutes.map((m, turn) => {
    if (roster.includes(m.speaker)) return m;
    const label = speakerName(m.speaker);
    check(label, 'Missing speaker name.');
    const surname = label.title && !label.name.includes(' ');
    const hits = names.flatMap((n, i) =>
      n && (n.name === label.name || (surname && n.name.endsWith(' ' + label.name))) ? [i] : []
    );
    const [index] = hits;
    check(hits.length === 1 && (!label.tag || names[index].tag), 'Unknown or ambiguous speaker.');
    speakerMatches.push({ turn, index });
    return { ...m, speaker: roster[index] };
  });
  const text = JSON.stringify({ ...value, minutes });
  const content = msg.content.map(b => b === block ? { ...b, text } : b);
  const vote = normalize({ ...msg, content }, policy);
  return { ...vote, minutes: value.minutes, speakerMatches };
}

// Strict reading and local ballot recovery must verify the same provider envelope.
export function readEnvelope(wire, raw) {
  const { role, prefixTokens, cacheKey } = wire;
  const s = profile(role);
  const luna = role === 'luna';
  check(typeof raw?.id === 'string' && raw.id.trim() && !raw.error, 'Missing response identity.');
  check(
    [raw.reasoning?.effort, raw.reasoning_effort].every((x) => x === undefined || x === s.effort),
    'Returned reasoning effort differs from plan.'
  );
  if (luna) {
    check(
      /^resp_[A-Za-z0-9_-]+$/.test(raw.id) &&
        (raw.model === s.model ||
          (raw.model?.startsWith(s.model) && /^-\d{4}-\d{2}-\d{2}$/.test(raw.model.slice(s.model.length)))) &&
        raw.usage?.input_tokens > 0 &&
        (raw.usage.total_tokens === undefined ||
          raw.usage.total_tokens === raw.usage.input_tokens + raw.usage.output_tokens),
      'Unverified Flex response.'
    );
  }
  const { charge, msg } = decode(s, raw);
  const costMicros = micros(charge);
  check(costMicros > 0 && costMicros <= s.reserveMicros, 'Price outside reservation.');
  const u = msg.usage;
  const read = u.cache_read_input_tokens;
  // Meta has no explicit breakpoint. Treat the entire measured input as the denominator.
  const fraction = (n) => (cacheKey ? Math.min(1, n / (luna ? prefixTokens : read + u.input_tokens)) : null);
  const meter = {
    id: raw.id,
    costMicros,
    usage: raw.usage,
    cacheRatio: fraction(read),
    seedRatio: fraction(read + u.cache_creation_input_tokens),
  };
  try {
    const message = raw.choices?.[0]?.message;
    const blocks = message?.content;
    const valid = luna
      ? !raw.incomplete_details &&
        raw.output.every((x) => ['message', 'reasoning'].includes(x.type)) &&
        raw.output.filter((x) => x.type === 'message').length === 1
      : !message?.function_call &&
        (message?.tool_calls == null || (Array.isArray(message.tool_calls) && !message.tool_calls.length)) &&
        (typeof blocks === 'string' ||
          (Array.isArray(blocks) &&
            blocks.length === 1 &&
            blocks[0]?.type === 'text' &&
            typeof blocks[0].text === 'string'));
    check(valid, 'Unexpected response blocks.');
    return { meter, msg };
  } catch (error) {
    throw heldAnswer(error, meter);
  }
}

function heldAnswer(error, meter) {
  // Only a malformed *model answer* may use the pre-reserved parse repair.
  return Object.assign(Error('Paired answer held.'), {
    code: error instanceof SyntaxError ? 'PARSE' : 'INVALID_REPLY',
    meter,
  });
}

export function readWire(wire, raw) {
  const { meter, msg } = readEnvelope(wire, raw);
  const { files, roster } = wire;
  const luna = wire.role === 'luna';
  try {
    // Ordinary selection accepted free-text speaker fields. Only a bound
    // historical receipt can carry those labels forward, for dialogue review.
    const historical = wire.nativeReceipt;
    if (historical) {
      check(
        luna &&
          historical.adapter === 'ordinary-flex-panel-v1' &&
          historical.rawHash === digest(raw) &&
          /^[0-9a-f]{64}$/.test(wire.requestHash) &&
          historical.requestHash === wire.requestHash &&
          (!wire.request || digest(wire.request) === wire.requestHash),
        'Different historical evidence.'
      );
      const labels = JSON.parse(msg.content.find((b) => b.type === 'text').text).minutes.map(
        (m) => m.speaker
      );
      check(
        labels.every((label) => typeof label === 'string' && label.trim()),
        'Empty historical speaker.'
      );
      const vote = normalize(msg, { files, curators: labels, phase: 'triage' });
      return { ...meter, ...vote, dialogueReview: labels.some((label) => !roster.includes(label)) };
    }
    return { ...meter, ...readPanel(msg, files, roster) };
  } catch (error) {
    throw heldAnswer(error, meter);
  }
}
