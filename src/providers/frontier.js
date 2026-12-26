import { setTimeout as wait } from 'node:timers/promises';
import { check } from '../core/anthropic.js';
import { routes, frontier, challenger } from '../core/frontier.js';

function size(text) {
  return Buffer.byteLength(text);
}
const resource = (v, kind) => {
  check(
    typeof v === 'string' && v.startsWith(kind + '/') && /^[a-zA-Z0-9_-]+$/.test(v.slice(kind.length + 1)),
    'Unexpected Google resource.',
  );
  return v;
};

export function newTransport(provider, { key, fetcher = fetch, sleep = wait, polls = 16 } = {}) {
  check(frontier(provider), 'Unknown destination.');
  const [host, variable] = routes[provider];
  key ??= process.env[variable];
  const origin = 'https://' + host;
  const google = provider === 'google';
  async function call(path, body, headers = {}, method = body ? 'POST' : 'GET') {
    check(key?.trim() && !body?.includes(key), 'Check ' + variable + ' privately.');
    const url = new URL(path, origin);
    check(url.origin === origin && !url.username && !url.password, 'Foreign destination.');
    const response = await fetcher(url.href, {
      method,
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(900000),
      headers: {
        ...(google ? { 'x-goog-api-key': key } : { authorization: 'Bearer ' + key }),
        'content-type': 'application/json',
        ...headers,
      },
    });
    if (!response.ok) throw Object.assign(Error('Service error'), { status: response.status });
    return response;
  }
  if (!google)
    return {
      async count(b) {
        const limit = provider === 'deepseek' ? 48 * 1024 * 1024 : 50000000;
        check(size(JSON.stringify(b)) < limit, 'Request too large. Keep the frozen group intact.');
        const text = JSON.stringify(b.messages, (k, v) => (k === 'image_url' ? undefined : v));
        const n =
          Math.ceil(size(text) / 3) + 4096 * b.messages[1].content.filter((x) => x.type === 'image_url').length;
        check(
          n * 1.05 + (b.max_tokens ?? b.max_completion_tokens) < (provider === 'meta' ? 1048576 : 1000000),
          'Uncertain context fit.',
        );
        return n;
      },
      async direct(b) {
        const profile = challenger({
          model: b.model,
          provider,
          effort: b.reasoning_effort,
          transport: 'direct',
        });
        check(profile, 'Unknown model or wrong destination.');
        check(!profile.hold, 'Hosted Mistral Max is unverified.');
        return (await call('/v1/chat/completions', JSON.stringify(b))).text();
      },
    };
  return {
    async count(b) {
      check(['models/gemini-helium', 'models/gemini-4-neon'].includes(b.model), 'Unknown model.');
      const data = JSON.stringify({ generateContentRequest: b });
      check(size(data) < 100000000, 'Google count request too large.');
      const n = (await (await call('/v1beta/' + b.model + ':countTokens', data)).json()).totalTokens;
      check(
        Number.isSafeInteger(n) && n > 0 && n * 1.05 + b.generationConfig.maxOutputTokens <= 1000000,
        'Uncertain Google fit.',
      );
      return n;
    },
    async batch(rows) {
      const model = rows[0].params.model;
      check(
        ['models/gemini-helium', 'models/gemini-4-neon'].includes(model) &&
          rows.every((r) => r.params.model === model),
        'Mixed Google models.',
      );
      const text =
        rows
          .map(({ custom_id: key, params: { model: _, ...request } }) => JSON.stringify({ key, request }))
          .join('\n') + '\n';
      check(size(text) < 2000000000 && !text.includes(key), 'Invalid upload.');
      const start = await call('/upload/v1beta/files', JSON.stringify({ file: { displayName: 'photo-study' } }), {
        'x-goog-upload-protocol': 'resumable',
        'x-goog-upload-command': 'start',
        'x-goog-upload-header-content-length': String(size(text)),
        'x-goog-upload-header-content-type': 'application/jsonl',
      });
      const url = new URL(start.headers.get('x-goog-upload-url'));
      check(url.origin === origin && url.pathname === '/upload/v1beta/files', 'Foreign upload URL.');
      const uploaded = await (
        await call(url.href, text, {
          'x-goog-upload-offset': '0',
          'x-goog-upload-command': 'upload, finalize',
          'content-type': 'application/jsonl',
        })
      ).json();
      const fileName = resource(uploaded.file.name, 'files');
      const batch = { displayName: 'photo-study', inputConfig: { fileName } };
      const job = await (
        await call('/v1beta/' + model + ':batchGenerateContent', JSON.stringify({ batch }))
      ).json();
      return resource(job.name, 'batches');
    },
    async cancel(job) {
      await call('/v1beta/' + resource(job, 'batches') + ':cancel', '{}');
    },
    async collect(job, onRow) {
      const path = '/v1beta/' + resource(job, 'batches');
      for (let i = 0; i < polls; i++) {
        const op = await (await call(path)).json();
        check(op.name === job, 'Foreign job.');
        if (
          op.done ||
          ['JOB_STATE_SUCCEEDED', 'JOB_STATE_FAILED', 'JOB_STATE_EXPIRED', 'JOB_STATE_CANCELLED'].includes(
            op.metadata?.state,
          )
        ) {
          if (!op.response?.responsesFile) return [];
          const dest = resource(op.response.responsesFile, 'files');
          const text = await (await call('/download/v1beta/' + dest + ':download?alt=media')).text();
          for (const line of text.split('\n'))
            if (line.trim()) {
              const r = JSON.parse(line);
              await onRow(
                JSON.stringify({
                  custom_id: r.key,
                  result: {
                    type: r.response && !r.error ? 'succeeded' : 'errored',
                    message: r.response,
                    error: r.error,
                  },
                }),
              );
            }
          return [];
        }
        await sleep(Math.min(60000, 2000 * 2 ** i));
      }
      return null;
    },
  };
}
