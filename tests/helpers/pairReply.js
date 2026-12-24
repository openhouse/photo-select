let serial = 0;
export function reply(luna, files, override) {
  const content =
    override ??
    JSON.stringify({
      minutes: [{ speaker: 'A', text: 'Who appears next?' }],
      decisions: files.map((filename, i) => ({
        filename,
        decision: i === (luna ? 0 : 1) ? 'keep' : 'aside',
        reason: 'Spacing',
      })),
    });
  return Response.json(
    luna
      ? {
          id: 'resp_' + ++serial,
          model: 'gpt-6-luna',
          status: 'completed',
          service_tier: 'flex',
          output: [{ type: 'message', content: [{ type: 'output_text', text: content }] }],
          usage: {
            input_tokens: 1000,
            output_tokens: 100,
            input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
          },
        }
      : {
          id: 'm' + ++serial,
          model: 'muse-ember-1.1',
          choices: [{ finish_reason: 'stop', message: { content } }],
          usage: { prompt_tokens: 1000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 0 } },
        }
  );
}
