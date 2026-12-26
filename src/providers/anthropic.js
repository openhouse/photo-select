import { setTimeout as wait } from 'node:timers/promises';
import { check, prepare, normalize, capacity } from '../core/anthropic.js';

const base = 'https://api.anthropic.com/v1/messages';
const valid = (id) =>
  check(typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id), 'Invalid remote identity.');
export function split(rows, limit = 256000000) {
  const waves = [];
  let size = 14,
    wave = [];
  for (const row of rows) {
    const n = Buffer.byteLength(JSON.stringify(row)) + 1;
    check(n + 14 <= limit, 'One group exceeds the Batch limit.');
    if (size + n > limit || wave.length === 100000) {
      waves.push(wave);
      wave = [];
      size = 14;
    }
    wave.push(row);
    size += n;
  }
  if (wave.length) waves.push(wave);
  return waves;
}
export function reconcile(ids, rows) {
  const allowed = new Set(ids),
    seen = new Map();
  for (const row of rows) {
    check(allowed.has(row?.custom_id), 'Unrecognized result ID.');
    seen.set(row.custom_id, seen.has(row.custom_id) ? null : row);
  }
  return ids.map((id) => seen.get(id));
}
export function transport({
  key = process.env.ANTHROPIC_API_KEY,
  fetcher = globalThis.fetch,
  sleep = wait,
  polls = 16,
} = {}) {
  async function send(path, body) {
    check(key?.trim(), 'Missing ANTHROPIC_API_KEY.');
    const payload = body && JSON.stringify(body);
    check(!payload?.includes(key), 'Credential in prompt.');
    const res = await fetcher(base + path, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(900000),
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: payload,
    });
    if (!res.ok) {
      const retry = res.headers.get('retry-after');
      const e = Error('Claude HTTP ' + res.status);
      e.status = res.status;
      e.retry = retry && (Number(retry) * 1000 || Date.parse(retry) - Date.now());
      e.serviceId = res.headers.get('request-id');
      throw e;
    }
    return res;
  }
  return {
    async count(body) {
      const { max_tokens, ...request } = body;
      const n = (await (await send('/count_tokens', request)).json()).input_tokens;
      check(
        Number.isSafeInteger(n) && n > 0 && n + Math.ceil(n * 0.05) + max_tokens <= 1000000,
        'Token estimate leaves insufficient headroom.',
      );
      return n;
    },
    async direct(params) {
      return (await send('', params)).text();
    },
    async batch(requests) {
      const { id } = await (await send('/batches', { requests })).json();
      valid(id);
      return id;
    },
    async cancel(id) {
      valid(id);
      await send('/batches/' + id + '/cancel', {});
    },
    async collect(id, onRow) {
      valid(id);
      const path = '/batches/' + id;
      let delay = 1000;
      for (let attempt = 0; attempt < polls; attempt++) {
        try {
          const job = await (await send(path)).json();
          check(job.id === id, 'Wrong batch returned.');
          if (job.processing_status === 'ended') {
            check(job.results_url === base + path + '/results', 'Unexpected result location.');
            const response = await send(path + '/results');
            let pending = '';
            const lines = [];
            const consume = async (line) => {
              if (line.trim()) {
                if (onRow) await onRow(line);
                else lines.push(line);
              }
            };
            for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
              const parts = (pending + chunk).split('\n');
              pending = parts.pop();
              for (const line of parts) await consume(line);
            }
            await consume(pending);
            return lines;
          }
        } catch (e) {
          if (e.status !== 429 && !(e.status >= 500)) throw e;
          delay = Math.max(delay, e.retry || 0);
          if (delay > 60000) throw e;
        }
        if (attempt + 1 < polls) await sleep(delay);
        delay = Math.min(60000, delay * 2);
      }
      return null;
    },
  };
}
export default class Anthropic {
  constructor({ journal, config, env } = {}) {
    this.name = 'anthropic';
    this.journal = journal;
    this.config = config;
    this.env = env;
    this.preventAutomaticResubmit = true;
    this.hostedCuration = {
      provider: this.name,
      profile: config?.setting,
      label: 'Claude',
      credentialEnv: 'ANTHROPIC_API_KEY',
      maxImages: 10,
      freezeInputs: true,
    };
  }
  prepare = prepare;
  estimate = capacity;
  normalize = normalize;
  recover(id) {
    return transport(this.env).collect(id);
  }
  async submit(request) {
    return request;
  }
  async collect(request) {
    const { production } = await import('../study/production.js');
    return production(this, request);
  }
}
