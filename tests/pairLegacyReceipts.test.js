import { afterEach, beforeEach, expect, it } from 'vitest';
import { chmod, link, mkdir, mkdtemp, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { digest } from '../src/core/anthropic.js';
import { safeId } from '../src/providers/openai-batch.js';
import { recoveryReceipts, verifyRecovery, verifySettledFlex } from '../src/pair/legacyReceipts.js';

const model = 'gpt-6-luna',
  effort = 'max',
  used = ['one.jpg'],
  id = 'batch_test';
const reply = {
  minutes: [{ speaker: 'A', text: 'Next?' }],
  decisions: [{ filename: used[0], decision: 'keep', reason: 'clear' }],
};
const input = [
  {
    role: 'user',
    content: [
      { type: 'input_text', text: 'Intro' },
      { type: 'input_text', text: JSON.stringify({ filename: used[0] }) },
      { type: 'input_image', image_url: 'data:image/jpeg;base64,QQ==' },
    ],
  },
];
const body = { model, input, reasoning: { effort }, max_output_tokens: 512 };
const ticket = {
  batch_id: id,
  input_file_id: 'file_x',
  custom_id: 'a',
  used_images: used,
  model,
  endpoint: '/v1/responses',
  status: 'in_progress',
  output_budget: { effort, max_output_tokens: 512 },
};
const line = JSON.stringify({ custom_id: 'a', method: 'POST', url: ticket.endpoint, body });
const status = {
  id,
  input_file_id: 'file_x',
  status: 'completed',
  output_file_id: 'file_y',
  request_counts: { total: 1, completed: 1, failed: 0 },
};
const raw = {
  model,
  id: 'resp_a',
  status: 'completed',
  reasoning: { effort },
  service_tier: 'default',
  usage: {
    input_tokens: 100,
    input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
    output_tokens: 10,
  },
  output_text: JSON.stringify(reply),
};
const row = { custom_id: 'a', response: { status_code: 200, body: raw } };
const group = {
  kind: 'recovered',
  model,
  effort,
  request: ticket.custom_id,
  response: raw.id,
  used,
  apply: used,
  reply,
  evidence: digest([digest(line), ticket, row]),
};
const flex = { ...body, service_tier: 'flex' },
  key = digest(flex),
  file = 'closeout/pass1/' + key;
const claim = { hash: key, reserved: 1632500000 },
  response = { ...raw, id: 'resp_b', service_tier: 'flex' };
const replacement = {
  ...group,
  kind: 'replacement',
  request: key,
  response: response.id,
  evidence: digest([key, claim, response]),
};
let root;
const save = (name, x) =>
  writeFile(path.join(root, name), typeof x === 'string' ? x : JSON.stringify(x), { mode: 0o600 });
beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), 'private-readback-')));
  await mkdir(path.join(root, 'closeout/pass1'), { recursive: true, mode: 0o700 });
  await save('inputs.json', [
    { custom_id: 'a', images: used, effort, hash: digest(line), file: 'batch.jsonl' },
  ]);
  await save(id + '.json', status);
  await save(id + '.jsonl', row);
  await save(file + '.claim', claim);
  await save(file + '.response', response);
  await save(file + '.input', flex);
});
afterEach(() => rm(root, { force: true, recursive: true }));
it('binds a Batch settlement and a separate Flex receipt to their exact files', async () => {
  const r = await recoveryReceipts(root);
  expect(await r.batch(ticket, line, group)).toEqual({ row, status });
  expect(await r.replacement(replacement)).toEqual(response);
  const manifest = r.manifest();
  expect(manifest).toHaveLength(6);
  expect(r.digest()).toBe(digest(manifest));
  await verifyRecovery(root, manifest);
  await save(file + '.response', JSON.stringify(response) + '\n');
  await expect(verifyRecovery(root, manifest)).rejects.toThrow();
});
it('uses the completed closeout when the earlier status is still in progress', async () => {
  await unlink(path.join(root, id + '.jsonl'));
  await save(id + '.json', { ...status, status: 'in_progress' });
  await save('closeout/' + id + '.json', status);
  await save('closeout/' + id + '.jsonl', row);
  const r = await recoveryReceipts(root);
  expect(await r.batch(ticket, line, null)).toEqual({ row, status });
  await expect(r.batch(ticket, line + ' ', null)).rejects.toThrow();
  await expect(r.batch({ ...ticket, used_images: ['two.jpg'] }, line, null)).rejects.toThrow();
});
it('rejects drift in the ticket, the assigned reply, the status or result multiplicity', async () => {
  const r = await recoveryReceipts(root);
  await expect(r.batch({ ...ticket, extra: true }, line, group)).rejects.toThrow();
  await expect(r.batch(ticket, line, { ...group, reply: {} })).rejects.toThrow();
  await save(id + '.json', { ...status, input_file_id: 'file_other' });
  await expect((await recoveryReceipts(root)).batch(ticket, line, null)).rejects.toThrow();
  await save(id + '.json', status);
  await save(id + '.jsonl', [row, row].map((x) => JSON.stringify(x)).join('\n'));
  await expect((await recoveryReceipts(root)).batch(ticket, line, null)).rejects.toThrow();
});
it('refuses changed repair input, claim, response and unverified usage', async () => {
  await expect(
    (await recoveryReceipts(root)).replacement({ ...replacement, request: '../other' })
  ).rejects.toThrow();
  for (const [ext, x] of [
    ['input', flex],
    ['claim', claim],
    ['response', response],
  ]) {
    await save(file + '.' + ext, { ...x, extra: true });
    await expect((await recoveryReceipts(root)).replacement(replacement)).rejects.toThrow();
    await save(file + '.' + ext, x);
  }
  await save(id + '.jsonl', { ...row, response: { ...row.response, body: { ...raw, usage: {} } } });
  await expect((await recoveryReceipts(root)).batch(ticket, line, null)).rejects.toThrow();
});
it('rejects traversal, links, changed permissions and an ambiguous replay manifest', async () => {
  const r = await recoveryReceipts(root);
  await r.replacement(replacement);
  const m = r.manifest();
  await expect(verifyRecovery(root, [['../inputs.json', digest('')]])).rejects.toThrow();
  await expect(verifyRecovery(root, [...m, m[0]])).rejects.toThrow();
  await symlink(root, path.join(root, 'alias'));
  await expect(recoveryReceipts(path.join(root, 'alias'))).rejects.toThrow();
  await link(path.join(root, file + '.claim'), path.join(root, 'link'));
  await expect(verifyRecovery(root, m)).rejects.toThrow();
  await chmod(root, 0o755);
  await expect(recoveryReceipts(root)).rejects.toThrow();
});
it('never joins a stale status with a newer result or vice versa', async () => {
  await save('closeout/' + id + '.json', { ...status, status: 'in_progress' });
  const r = await recoveryReceipts(root);
  await expect(r.batch(ticket, line, null)).rejects.toThrow();
  await save('closeout/' + id + '.json', status);
  await expect((await recoveryReceipts(root)).batch(ticket, line, null)).rejects.toThrow();
});
it('requires original names, effort and tier even when an altered repair is rehashed', async () => {
  for (const data of [
    { ...response, service_tier: 'default' },
    { ...response, reasoning: { effort: 'xhigh' } },
  ]) {
    await save(file + '.response', data);
    const edited = { ...replacement, evidence: digest([key, claim, data]) };
    await expect((await recoveryReceipts(root)).replacement(edited)).rejects.toThrow();
  }
  await save(file + '.response', response);
  const other = { ...replacement, used: ['other.jpg'], apply: ['other.jpg'] };
  await expect((await recoveryReceipts(root)).replacement(other)).rejects.toThrow();
});

function settled(addendum) {
  const request = 'legacy:request|digest';
  const names = addendum
    ? Array.from(
        { length: 10 },
        (_, i) => '20261224T000000000000Z-' + i + '_1234567890' + i + '_o_7890123456' + i + '_o (1).jpg'
      )
    : used;
  const photos = names.flatMap((filename) => [
    { type: 'input_text', text: JSON.stringify({ filename }) },
    { type: 'input_image', image_url: 'data:image/png;base64,QA==' },
  ]);
  const b = { ...flex, input: [{ role: 'user', content: [input[0].content[0], ...photos] }] };
  const t = {
    ...ticket,
    status: 'completed',
    service_tier: 'flex',
    cache_role: 'reader',
    custom_id: request,
    batch_id: response.id,
    used_images: names,
  };
  const canonical = names[4],
    returned = canonical?.replace('_78901234564_o', '');
  const answer = {
    minutes: [{ speaker: 'A', text: returned || 'Next?' }],
    decisions: names.map((filename) => ({ filename, decision: 'keep', reason: 'clear' })),
  };
  const corrected = structuredClone(answer);
  if (addendum) answer.decisions[4].filename = returned;
  const text = JSON.stringify(answer);
  const result = {
    custom_id: request,
    response: { status_code: 200, body: { ...response, output_text: text } },
  };
  const queue = names.map((n) => '/collection/' + n),
    order = { queue, batchSize: 10, orderHash: digest(queue) };
  const event = JSON.stringify({ custom_id: request, event: 'completed', batch_id: t.batch_id });
  const args = {
    ticket: t,
    ticketText: JSON.stringify(t),
    orderText: JSON.stringify(order),
    inputText: JSON.stringify({ custom_id: request, body: b }) + '\n',
    resultText: JSON.stringify(result),
    jobsText: '{"event":"prior"}\n' + event + '\n',
    statusText: '{}',
    claimText: addendum ? JSON.stringify({ digest: digest([request, b]), role: 'reader' }) : null,
    packet: { version: 1, order: digest(order), groups: [] },
  };
  const g = {
    ...group,
    request,
    response: t.batch_id,
    reply: corrected,
    used: names,
    apply: names,
    evidence: digest([digest(args.inputText.trim()), t, result]),
  };
  if (addendum) {
    const claim = 'flex-v1-' + digest([queue, false]) + '.json',
      name = safeId(request);
    const inputs = {
      'queued-order-v1.json': digest(args.orderText),
      ['tickets/' + claim]: digest(args.claimText),
      'jobs.ndjson': digest(args.jobsText),
      ['tickets/' + name + '.ticket.json']: digest(args.ticketText),
      ['status/' + name + '.status.json']: digest(args.statusText),
      ['inputs/' + name + '.jsonl']: digest(args.inputText),
      ['results/' + t.batch_id + '.jsonl']: digest(args.resultText),
    };
    args.packet.addendum = {
      predecessor: digest(args.packet),
      claim,
      inputs,
      correction: { index: 4, canonical, returned, basis: 'Single omitted export suffix' },
      raw: digest(text),
      request,
      response: t.batch_id,
    };
    g.evidence = digest(args.packet.addendum);
  }
  args.jobsText += '{"event":"later"}\n';
  args.packet.groups.push(g);
  args.group = g;
  return args;
}
it('matches ordinary v1 Flex evidence and rejects edited decisions', async () => {
  const a = settled(false);
  expect(await verifySettledFlex(a)).toEqual(a.group.reply);
  a.group.reply.decisions[0].decision = 'aside';
  await expect(verifySettledFlex(a)).rejects.toThrow();
});
it('binds the reviewed correction and only the original ledger prefix', async () => {
  const a = settled(true);
  expect(await verifySettledFlex(a)).toEqual(a.group.reply);
  for (const key of [
    'ticketText',
    'claimText',
    'inputText',
    'resultText',
    'orderText',
    'statusText',
    'jobsText',
  ])
    await expect(verifySettledFlex({ ...a, [key]: ' ' + a[key] })).rejects.toThrow();
  a.packet.groups.unshift({ ...a.group, request: 'prior' });
  await expect(verifySettledFlex(a)).rejects.toThrow();
});
it('rejects fabricated or swapped addendum data even with a new hash', async () => {
  for (const change of [
    (a) => {
      a.correction.index = 3;
    },
    (a) => {
      a.inputs['../other'] = digest('');
    },
    (a) => {
      a.claim = 'other.json';
    },
  ]) {
    const a = settled(true);
    change(a.packet.addendum);
    a.group.evidence = digest(a.packet.addendum);
    await expect(verifySettledFlex(a)).rejects.toThrow();
  }
});
