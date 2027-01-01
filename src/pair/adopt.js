// RFC 0024. The planner owns the locks and re-renders every request before any
// dispatch. This module verifies the archived partition and its source receipts.
import path from 'node:path';
import { constants } from 'node:fs';
import { open, realpath, readdir, lstat } from 'node:fs/promises';
import { chargeUnits, unitsPerUSD, verifiedRead } from '../core/openaiProfiles.js';
import { sha256 } from '../core/knowledgeLive.js';
import { checkSeal, hold, requireProof as ensure, format } from '../core/pairAdopt.js';
import { peoplePaths, readPin } from '../selectionPeople.js';
import { extractStructured, safeId } from '../providers/openai-batch.js';
import { responseModelMatches } from '../providers/flexResume.js';
import { lock } from '../storage/native.js';
export { sealLuna } from '../core/pairAdopt.js';

const model = 'gpt-6-luna';
const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const optional = async (promise) =>
  promise.catch((e) => {
    if (e.code !== 'ENOENT') throw e;
  });
function locations(dir, level) {
  ensure(Number.isSafeInteger(level) && level > 0 && level <= 999, 'Invalid level.');
  const source = path.resolve(dir, ...Array(level - 1).fill('_keep'));
  const archive = path.join(source, '_level-' + String(level).padStart(3, '0'));
  return { source, archive, base: path.join(archive, '.batch') };
}

async function text(file, privateOnly = false) {
  ensure((await realpath(file)) === file, 'Unsafe receipt path.');
  const handle = await open(file, flags);
  try {
    const s = await handle.stat();
    ensure(
      s.isFile() &&
        s.nlink === 1 &&
        s.size <= 256 * 1024 * 1024 &&
        (!privateOnly || (s.uid === process.getuid() && !(s.mode & 0o077))),
      'Unsafe receipt.'
    );
    return await handle.readFile('utf8');
  } finally {
    await handle.close();
  }
}
const read = async (...parts) => JSON.parse(await text(path.join(...parts)));
async function busy(file) {
  const h = await optional(open(file, flags));
  if (!h) return false;
  try {
    return !(await lock(h, { wait: false }));
  } finally {
    await h.close();
  }
}
async function ledger(base) {
  return (await text(path.join(base, 'jobs.ndjson')))
    .split('\n')
    .filter(Boolean)
    .map((s) => JSON.parse(s));
}
const validEvent = (e) =>
  e.event === 'completed' &&
  e.status === 'completed' &&
  e.service_tier === 'flex' &&
  e.endpoint === '/v1/responses' &&
  e.output_budget?.model === model &&
  e.output_budget.effort === 'max' &&
  ['seed', 'probe', 'reader'].includes(e.cache_role);

// Public counts only. No prompt, filenames or claims of verified reuse.
// This snapshot can race a writer and never grants permission to dispatch.
export async function auditLuna({ dir, level = 1, proofFile }) {
  const r = { state: 'HOLD', active: false, holds: [] };
  try {
    const people = await peoplePaths(dir);
    const { archive, base } = locations(people.project, level);
    r.active =
      (await busy(people.project)) ||
      (await busy(path.join(people.dir, 'selection.lock'))) ||
      (await busy(path.join(base, 'flex-writer.lock')));
    if (r.active) r.holds.push('ACTIVE_WRITER');
    if (proofFile) {
      const { digest, ...seal } = JSON.parse(await text(path.resolve(proofFile), true));
      ensure(
        seal.format === format &&
          seal.level === level &&
          digest === sha256(seal) &&
          Number.isSafeInteger(seal.photos) &&
          seal.photos >= 0 &&
          Array.isArray(seal.groups) &&
          seal.groups.length === Math.ceil(seal.photos / 10)
      );
      r.orderedPhotos = seal.photos;
      r.primaryGroups = seal.groups.length;
    } else {
      const archiveNames = new Set(Object.keys(await read(archive, '.manifest.json')));
      r.archivePhotos = archiveNames.size;
      const order = await read(base, 'queued-order-v1.json');
      ensure(Array.isArray(order.queue));
      r.orderedPhotos = order.queue.length;
      let unexpected = 0;
      for (const f of order.queue) if (!archiveNames.delete(path.basename(f))) unexpected++;
      r.outsideOrder = archiveNames.size;
      if (
        unexpected ||
        r.outsideOrder ||
        !order.flex ||
        order.orderHash !== sha256(order.queue) ||
        order.batchSize !== 10
      )
        r.holds.push('UNPROVEN_COVERAGE');
      const names = await readdir(base);
      r.settlements = names.filter((n) => n.startsWith('flex-settled-')).length;
      if (r.settlements || names.some((n) => n.startsWith('flex-review-') || n === 'prior-hold-v1.json'))
        r.holds.push('RECONCILED_OR_HELD_GROUPS');
      const events = await ledger(base),
        tickets = events.filter((t) => t.event === 'completed');
      r.maxTickets = tickets.filter(validEvent).length;
      r.otherTickets = tickets.length - r.maxTickets;
      r.primaryGroups = Math.ceil(r.orderedPhotos / 10);
      if (r.otherTickets) r.holds.push('INCOMPATIBLE_RECEIPTS');
      if (r.maxTickets !== r.primaryGroups) r.holds.push('INCOMPLETE_OR_DUPLICATE_RECEIPTS');
      if (events.some((t) => !['completed', 'reused'].includes(t.event))) r.holds.push('REVIEW_LEDGER');
    }
    if (!r.holds.length) r.state = 'CANDIDATE';
  } catch {
    r.holds.push('UNVERIFIED_EVIDENCE');
  }
  return r;
}

function charge(raw) {
  ensure(
    /^resp_[a-zA-Z0-9_-]+$/.test(raw?.id) &&
      raw.status === 'completed' &&
      raw.service_tier === 'flex' &&
      responseModelMatches(raw.model, model) &&
      !raw.error &&
      !raw.incomplete_details &&
      (!raw.reasoning?.effort || raw.reasoning.effort === 'max'),
    'Unexpected Luna response.'
  );
  return Math.ceil(chargeUnits(model, raw.usage) / (unitsPerUSD / 1e6));
}

export async function loadAdopted(g) {
  try {
    const value = JSON.parse(await text(g.rawPath, !g.native));
    const raw = g.native ? value.response?.body : value;
    ensure(sha256(raw) === g.rawHash, 'Changed Luna reply.');
    const billed = charge(raw);
    ensure(
      billed > 0 && (g.repair ? g.spentMicros >= billed : g.spentMicros === billed),
      'Changed Luna charge.'
    );
    return raw;
  } catch (e) {
    if (e.code === 'LUNA_ADOPTION_HELD') throw e;
    throw hold('Cannot verify the saved Luna reply.');
  }
}

async function filed(source, items, raw) {
  const { decisions } = JSON.parse(extractStructured(raw).text);
  const votes = new Map(decisions.map((d) => [d.filename, d.decision]));
  ensure(votes.size === items.length && decisions.length === items.length);
  for (const { filename, hash } of items) {
    const vote = votes.get(filename);
    ensure(['keep', 'aside'].includes(vote));
    const key = sha256(filename);
    const record = (role) =>
      path.join(source, '_' + role, '.photo-materialization', key.slice(0, 2), key + '.json');
    const state = await read(record(vote)),
      move = state.current;
    ensure(
      state.name === filename &&
        !state.pending &&
        move?.role === '_' + vote &&
        move.outcome === 'moved' &&
        move.sha256 === hash &&
        move.sourcePath === path.join(source, filename) &&
        !(await optional(lstat(record(vote === 'keep' ? 'aside' : 'keep')))),
      'Missing or conflicting original move.'
    );
  }
}

// Only a one-to-one rolling ledger is eligible. Older mixed runs, split
// recoveries and receipts without an exact request binding remain holds.
async function nativeGroups({ dir, level, items, peopleEdition }) {
  const { source, base } = locations(await realpath(dir), level);
  const names = await readdir(base);
  ensure(
    !names.some((n) => /^(flex-(settled|review)-|prior-hold|billing-pause)/.test(n)),
    'Review earlier holds, settlements or billing before handoff.'
  );
  ensure((await readPin((await peoplePaths(dir)).pin)) === peopleEdition, 'Different people edition.');
  const order = await read(base, 'queued-order-v1.json');
  ensure(
    order.flex &&
      order.batchSize === 10 &&
      order.orderHash === sha256(order.queue) &&
      order.queue.length === items.length,
    'Missing original order or incomplete coverage.'
  );
  const events = new Map(),
    byId = new Map(),
    copies = [];
  for (const e of await ledger(base)) {
    if (e.event === 'reused') {
      copies.push(e);
      continue;
    }
    ensure(
      validEvent(e) &&
        !events.has(e.custom_id) &&
        !byId.has(e.batch_id) &&
        e.custom_id?.startsWith('ps:') &&
        /^resp_[a-zA-Z0-9_-]+$/.test(e.batch_id),
      'Unresolved, duplicated or incompatible Luna request.'
    );
    events.set(e.custom_id, e);
    byId.set(e.batch_id, e);
  }
  ensure(copies.every((e) => e.batch_id && events.get(e.custom_id)?.batch_id === e.batch_id));
  const count = Math.ceil(items.length / 10);
  ensure(events.size === count, 'Missing original group receipts.');
  for (const sub of ['inputs', 'tickets', 'status', 'results']) {
    const size = (await readdir(path.join(base, sub))).length;
    ensure(size === (sub === 'tickets' ? 2 : 1) * count, 'Missing or extra request evidence.');
  }
  const groups = [];
  const remaining = new Map(items.map((item) => [path.join(source, item.filename), item]));
  for (let i = 0; i < items.length; i += 10) {
    const paths = order.queue.slice(i, i + 10);
    const batch = paths.map((file) => {
      const item = remaining.get(file);
      ensure(remaining.delete(file), 'Duplicate or missing original peer.');
      return item;
    });
    const names = batch.map((b) => b.filename);
    const claim = await read(base, 'tickets', 'flex-v1-' + sha256([paths, false]) + '.json');
    const e = byId.get(claim.id);
    ensure(e && e.cache_role === claim.role && byId.delete(claim.id), 'Changed writer claim.');
    const safe = safeId(e.custom_id);
    const req = await read(base, 'inputs', safe + '.jsonl');
    const ticket = await read(base, 'tickets', safe + '.ticket.json');
    const status = await read(base, 'status', safe + '.status.json');
    const rawPath = path.join(base, 'results', claim.id + '.jsonl');
    const line = await text(rawPath),
      result = JSON.parse(line),
      raw = result.response?.body;
    ensure(
      req.custom_id === e.custom_id &&
        req.method === 'POST' &&
        req.url === e.endpoint &&
        req.body.model === model &&
        req.body.reasoning?.effort === 'max' &&
        req.body.service_tier === 'flex' &&
        sha256([req.custom_id, req.body]) === claim.digest &&
        sha256(line) === claim.result &&
        ticket.custom_id === req.custom_id &&
        ticket.batch_id === claim.id &&
        ticket.model === model &&
        ticket.cache_role === claim.role &&
        ticket.service_tier === 'flex' &&
        ticket.status === 'completed' &&
        ticket.endpoint === e.endpoint &&
        sha256(ticket.used_images) === sha256(names) &&
        Number.isSafeInteger(ticket.required_cached_tokens) &&
        ticket.required_cached_tokens > 0 &&
        verifiedRead(e.usage, ticket.required_cached_tokens, claim.role === 'seed') &&
        result.response.status_code === 200 &&
        result.custom_id === req.custom_id &&
        [status, raw].every(
          (v) =>
            v.id === claim.id &&
            v.service_tier === 'flex' &&
            v.status === 'completed' &&
            sha256(v.usage) === sha256(e.usage)
        ),
      'Conflicting Flex receipt.'
    );
    await filed(source, batch, raw);
    groups.push({
      ids: batch.map((b) => b.id),
      requestHash: sha256(req.body),
      rawHash: sha256(raw),
      rawPath,
      repair: false,
      spentMicros: charge(raw),
      native: true,
    });
  }
  return groups;
}

// Caller holds source locks throughout handoff. The planner also verifies exact
// wire equality, decisions and roster for ALL groups ahead of the first send.
export async function adoptLuna(options) {
  try {
    const { proofFile } = options;
    if (!proofFile) return await nativeGroups(options);
    const file = path.resolve(proofFile);
    const seal = JSON.parse(await text(file, true));
    const groups = checkSeal(seal, options);
    const ids = new Set();
    for (const group of groups) {
      group.rawPath = path.join(path.dirname(file), group.rawPath);
      const { id } = await loadAdopted(group);
      ensure(!ids.has(id), 'Duplicate Luna response ID.');
      ids.add(id);
    }
    return groups;
  } catch (e) {
    if (e.code === 'LUNA_ADOPTION_HELD') throw e;
    throw hold('Cannot verify the closed Luna level. Inspect the read-only audit.');
  }
}
