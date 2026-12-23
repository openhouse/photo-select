import { frontier } from '../core/frontier.js';
import { newTransport } from './frontier.js';
import { setTimeout as wait } from 'node:timers/promises';
import { check } from '../core/anthropic.js';
import { transport } from './anthropic.js';
import { XIAOMI_BASE_URL } from '../core/xiaomi.js';

export function studyTransport(provider, env = {}) {
  if (provider === 'anthropic') return transport(env);
  if (frontier(provider)) return newTransport(provider, env);
  check(['openai', 'xiaomi'].includes(provider), 'Unknown study route.');
  const mi = provider === 'xiaomi';
  const base = mi ? XIAOMI_BASE_URL : 'https://api.openai.com/v1';
  const key = env.key || process.env[mi ? 'MIMO_API_KEY' : 'OPENAI_API_KEY'];
  const id = (x) => {
    check(typeof x === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(x), 'Invalid service identifier.');
    return x;
  };
  async function call(path, data) {
    check(key?.trim() && !JSON.stringify(data || {}).includes(key), 'Check provider credential.');
    const form = data instanceof FormData;
    const response = await (env.fetcher || fetch)(base + path, {
      method: data ? 'POST' : 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(900000),
      headers: { authorization: 'Bearer ' + key, ...(form ? {} : { 'content-type': 'application/json' }) },
      body: form ? data : JSON.stringify(data),
    });
    if (!response.ok)
      throw Object.assign(Error('Service error'), {
        status: response.status,
        serviceId: response.headers.get('x-request-id'),
      });
    return response;
  }
  return {
    async count(b) {
      if (mi) {
        // A local estimate only. Reserve the full model envelope, regardless of the estimate.
        const n =
          Math.ceil(JSON.stringify(b.messages, (k, v) => (k === 'image_url' ? undefined : v)).length / 3) +
          b.messages[1].content.filter((x) => x.type === 'image_url').length * 4096;
        check(n + b.max_completion_tokens < 1000000, 'Uncertain MiMo fit.');
        return n;
      }
      const { model, input, instructions, reasoning, text } = b;
      const n = (
        await (await call('/responses/input_tokens', { model, input, instructions, reasoning, text })).json()
      ).input_tokens;
      check(Number.isSafeInteger(n) && n > 0 && n * 1.05 <= 922000, 'Uncertain Responses fit.');
      return n;
    },
    async direct(body) {
      return (await call(mi ? '/chat/completions' : '/responses', body)).text();
    },
    async batch(requests) {
      const text =
        requests
          .map((r) =>
            JSON.stringify({ custom_id: r.custom_id, url: '/v1/responses', method: 'POST', body: r.params }),
          )
          .join('\n') + '\n';
      check(!text.includes(key) && Buffer.byteLength(text) < 200000000, 'Unsafe or oversized upload.');
      const form = new FormData();
      form.append('purpose', 'batch');
      form.append('file', new Blob([text], { type: 'application/jsonl' }), 'requests.jsonl');
      const file = id((await (await call('/files', form)).json()).id);
      return id(
        (
          await (
            await call('/batches', {
              input_file_id: file,
              endpoint: '/v1/responses',
              completion_window: '24h',
            })
          ).json()
        ).id,
      );
    },
    async cancel(job) {
      await call('/batches/' + id(job) + '/cancel', {});
    },
    async collect(job, onRow) {
      for (let i = 0; i < 16; i++) {
        const result = await (await call('/batches/' + id(job))).json();
        check(result.id === job, 'Wrong Batch ID.');
        if (['completed', 'expired', 'cancelled', 'failed'].includes(result.status)) {
          for (const file of [result.output_file_id, result.error_file_id].filter(Boolean)) {
            const text = await (await call('/files/' + id(file) + '/content')).text();
            for (const line of text.split('\n')) if (line.trim()) await onRow(line);
          }
          return [];
        }
        await (env.sleep || wait)(Math.min(60000, 1000 * 2 ** i));
      }
      return null;
    },
  };
}
