// Read historical provider receipts without modifying the original writer's
// ledger. Proof of a charge does not make a repaired selection reusable.
import path from 'node:path';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { check, digest } from '../core/anthropic.js';
import { chargeUnits } from '../core/openaiProfiles.js';
import { reconcileDecisionFilenames } from '../core/reconcileDecisionFilenames.js';
import { extractStructured, safeId } from '../providers/openai-batch.js';
import { verifyDecisions } from '../providers/openaiQueue.js';

const assert = (ok) => check(ok, 'Saved recovery evidence is missing, unsafe or inconsistent.');
const namePattern =
  /^(?:inputs\.json|(?:closeout\/)?batch_[\w-]+\.jsonl?|closeout\/pass1\/[a-f0-9]{64}\.(?:claim|input|response))$/;
const model = 'gpt-6-luna';
const privateEntry = (st) => st.uid === process.getuid() && !(st.mode & 0o077);

async function directory(root) {
  assert(typeof root === 'string' && path.isAbsolute(root) && (await realpath(root)) === root);
  const st = await lstat(root);
  assert(st.isDirectory() && privateEntry(st));
}

async function read(root, name) {
  assert(typeof name === 'string' && namePattern.test(name));
  const file = path.join(root, name);
  const st = await lstat(file);
  assert(st.isFile() && st.nlink === 1 && privateEntry(st) && st.size <= 256 * 1024 * 1024);
  assert((await realpath(file)) === file);
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const now = await handle.stat();
    assert(now.dev === st.dev && now.ino === st.ino && now.size === st.size && privateEntry(now));
    const data = await handle.readFile();
    assert(data.length === st.size);
    return data;
  } finally {
    await handle.close();
  }
}

export async function verifyRecovery(root, manifest) {
  await directory(root);
  assert(Array.isArray(manifest) && manifest.length);
  let previous = '';
  for (const entry of manifest) {
    assert(Array.isArray(entry) && entry.length === 2);
    const [name, sha] = entry;
    assert(name > previous && digest(await read(root, name)) === sha);
    previous = name;
  }
}

function verifyRequest(body, used, effort) {
  assert(body.model === model && body.reasoning?.effort === effort && ['max', 'xhigh'].includes(effort));
  assert(used.length > 0 && used.length <= 10 && new Set(used).size === used.length);
  const parts = body.input.at(-1).content.slice(1);
  assert(parts.length === used.length * 2);
  for (const [i, name] of used.entries()) {
    const label = parts[i * 2],
      image = parts[i * 2 + 1];
    assert(label.type === 'input_text' && JSON.parse(label.text).filename === name);
    assert(image.type === 'input_image' && image.image_url.startsWith('data:image/'));
  }
}

function verifyReply(raw, effort, group, evidence) {
  assert(raw.status === 'completed' && !raw.error && !raw.incomplete_details && /^resp_[\w-]+$/.test(raw.id));
  assert(raw.model === model && raw.reasoning?.effort === effort && chargeUnits(model, raw.usage) > 0);
  if (!group) return; // Meter only. No decision from an unassigned ticket is adopted.
  assert(
    group.response === raw.id &&
      group.model === model &&
      group.effort === effort &&
      group.evidence === evidence
  );
  const text = extractStructured(raw).text;
  verifyDecisions({ used: group.used, completedResult: { raw: text } }, false);
  const corrected = reconcileDecisionFilenames(text, group.used);
  assert(digest(JSON.parse(corrected.reply)) === digest(group.reply));
}

export async function recoveryReceipts(root) {
  await directory(root);
  const hashes = new Map();
  const manifest = () => [...hashes].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const load = async (name) => {
    const bytes = await read(root, name),
      hash = digest(bytes);
    assert(!hashes.has(name) || hashes.get(name) === hash);
    hashes.set(name, hash);
    return bytes.toString('utf8');
  };
  const json = async (name) => JSON.parse(await load(name));
  async function batch(ticket, inputLine, group) {
    const { batch_id: id, custom_id: request, model: m, used_images: used, output_budget: budget } = ticket;
    assert(
      typeof id === 'string' &&
        /^batch_[\w-]+$/.test(id) &&
        m === model &&
        ticket.endpoint === '/v1/responses'
    );
    assert(typeof inputLine === 'string' && inputLine.length && !/[\r\n]/.test(inputLine));
    const entries = (await json('inputs.json')).filter((entry) => entry.custom_id === request);
    const index = entries[0],
      hash = digest(inputLine),
      input = JSON.parse(inputLine);
    assert(entries.length === 1 && index.hash === hash && index.effort === budget.effort);
    assert(digest(index.images) === digest(used) && input.custom_id === request);
    assert(
      input.method === 'POST' &&
        input.url === ticket.endpoint &&
        input.body.max_output_tokens === budget.max_output_tokens
    );
    verifyRequest(input.body, used, budget.effort);
    // Some jobs completed after the first capture. Only a missing closeout
    // status permits fallback. Never mix status and rows from different copies.
    let prefix = 'closeout/' + id;
    try {
      await lstat(path.join(root, prefix + '.json'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      prefix = id;
    }
    const status = await json(prefix + '.json');
    assert(status.id === id && status.status === 'completed' && status.output_file_id);
    assert(status.input_file_id && status.input_file_id === ticket.input_file_id);
    const all = (await load(prefix + '.jsonl'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    const counts = status.request_counts;
    assert(counts.total === all.length && counts.completed === all.length && counts.failed === 0);
    const matches = all.filter((r) => r.custom_id === request),
      row = matches[0];
    assert(matches.length === 1 && row.response.status_code === 200 && !row.error);
    assert(['default', 'batch', 'auto'].includes(row.response.body.service_tier));
    if (group)
      assert(group.kind === 'recovered' && group.request === request && digest(group.used) === digest(used));
    verifyReply(row.response.body, budget.effort, group, digest([hash, ticket, row]));
    return { row, status };
  }
  async function replacement(group) {
    const key = group.request;
    assert(group.kind === 'replacement' && typeof key === 'string' && /^[a-f0-9]{64}$/.test(key));
    const prefix = 'closeout/pass1/' + key;
    const body = await json(prefix + '.input'),
      claim = await json(prefix + '.claim'),
      raw = await json(prefix + '.response');
    assert(digest(body) === key && claim.hash === key && digest(group.used) === digest(group.apply));
    assert(body.service_tier === 'flex' && raw.service_tier === 'flex');
    verifyRequest(body, group.used, 'max');
    verifyReply(raw, 'max', group, digest([key, claim, raw]));
    return raw;
  }
  return { batch, replacement, manifest, digest: () => digest(manifest()) };
}

// Ordinary completed events and billing are checked by the ledger importer.
// A v1 packet signs the full cohort, including peers outside the applied subset.
export async function verifySettledFlex({
  ticket,
  group,
  packet,
  inputText,
  resultText,
  statusText,
  jobsText,
  ticketText,
  claimText,
  orderText,
}) {
  const { custom_id: id, batch_id: response, used_images: used } = ticket;
  const input = JSON.parse(inputText),
    result = JSON.parse(resultText),
    raw = result.response.body;
  assert(
    packet.version === 1 && group.kind === 'recovered' && group.request === id && group.response === response
  );
  assert(
    input.custom_id === id && result.custom_id === id && raw.id === response && /^resp_[\w-]+$/.test(response)
  );
  assert(
    input.body.service_tier === 'flex' && raw.service_tier === 'flex' && digest(used) === digest(group.used)
  );
  verifyRequest(input.body, used, group.effort);
  const { addendum: a, ...previous } = packet;
  if (!a || a.request !== id) {
    verifyReply(raw, group.effort, group, digest([digest(inputText.trim()), ticket, result]));
    return group.reply;
  }
  // A single historically reviewed omission. It cannot authorize a new repair.
  assert(
    digest(a) === group.evidence &&
      a.response === response &&
      digest(previous.groups.at(-1)) === digest(group)
  );
  previous.groups = previous.groups.slice(0, -1);
  assert(
    digest(previous) === a.predecessor && group.effort === 'max' && digest(used) === digest(group.apply)
  );
  const order = JSON.parse(orderText),
    claim = JSON.parse(claimText);
  assert(packet.order === digest(order) && order.batchSize === 10 && order.orderHash === digest(order.queue));
  const start = order.queue.findIndex((p) => path.basename(p) === used[0]);
  const peers = order.queue.slice(start, start + 10);
  assert(
    start >= 0 &&
      start % 10 === 0 &&
      used.length === 10 &&
      digest(used) === digest(peers.map((p) => path.basename(p)))
  );
  assert(a.claim === 'flex-v1-' + digest([peers, false]) + '.json');
  assert(
    claim.role === 'reader' && ticket.cache_role === claim.role && claim.digest === digest([id, input.body])
  );
  assert(Object.keys(claim).length === 2 && digest(JSON.parse(ticketText)) === digest(ticket));

  let end = 0;
  for (const line of jobsText.split('\n')) {
    end += line.length + 1;
    if (!line) continue;
    const event = JSON.parse(line);
    if (event.custom_id !== id) continue;
    assert(event.event === 'completed' && event.batch_id === response && jobsText[end - 1] === '\n');
    break;
  }
  assert(end <= jobsText.length);
  const safe = safeId(id);
  const expected = {
    'queued-order-v1.json': digest(orderText),
    ['tickets/' + a.claim]: digest(claimText),
    'jobs.ndjson': digest(jobsText.slice(0, end)),
    ['tickets/' + safe + '.ticket.json']: digest(ticketText),
    ['status/' + safe + '.status.json']: digest(statusText),
    ['inputs/' + safe + '.jsonl']: digest(inputText),
    ['results/' + response + '.jsonl']: digest(resultText),
  };
  assert(Object.keys(a.inputs).length === Object.keys(expected).length);
  assert(Object.entries(expected).every(([k, v]) => a.inputs[k] === v));

  const text = extractStructured(raw).text,
    answer = JSON.parse(text);
  const { index, canonical, returned, basis } = a.correction;
  assert(a.raw === digest(text) && typeof basis === 'string' && basis.trim());
  assert(Number.isInteger(index) && used[index] === canonical && answer.decisions.length === 10);
  assert(answer.decisions.every((d, i) => d.filename === (i === index ? returned : used[i])));
  assert(canonical !== returned && canonical.replace(/_\d+_o(?= \(\d+\)\.jpg$)/, '') === returned);
  const retained = returned.match(/_\d+_o/g);
  assert(retained?.length === 1 && used.filter((n) => n.includes(retained[0])).length === 1);
  assert(
    !order.queue.some((p) => path.basename(p) === returned) &&
      JSON.stringify(answer.minutes).includes(returned)
  );
  answer.decisions[index].filename = canonical;
  assert(digest(answer) === digest(group.reply));
  verifyDecisions({ used, completedResult: { raw: JSON.stringify(answer) } }, false);
  return group.reply;
}
