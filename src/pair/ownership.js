// RFC 0024 v2. Source locks serialize local mutations. The private sibling
// record keeps a paused or crashed generation exclusive after OS locks drop.
// It must be discoverable even if the people storage location changes.
import fs from 'node:fs';
import path from 'node:path';
import { open } from 'node:fs/promises';
import { lock } from '../storage/native.js';
import { held, isDigest } from '../core/peopleSnapshot.js';
import { check, digest } from '../core/anthropic.js';
import { readReceipt } from '../core/pairReceipt.js';
import { verifiedFilenameReplacement } from './filename.js';
import { put, readSafe } from './journal.js';

function sourceRoot(dir) {
  // Match fs.promises.realpath in inventory. On APFS the JS implementation
  // can preserve a caller's alternate case, producing a second marker name.
  let source = fs.realpathSync.native(dir);
  for (let p = source; path.dirname(p) !== p; p = path.dirname(p)) {
    if (/^(_keep|_aside|_level-\d+|\.batch)$/i.test(path.basename(p))) source = path.dirname(p);
  }
  return source;
}

function marker(source) {
  return path.join(path.dirname(source), '.photo-select-pair-' + digest(source) + '.json');
}

function evidence(doc) {
  const { plan, digest: id } = doc;
  check(
    plan.version === 2 &&
      isDigest(id) &&
      plan.generation &&
      plan.root &&
      fs.realpathSync(plan.root) === plan.root,
    'Expected a paired ownership generation.'
  );
  return {
    type: 'photo-select-pair-owner-v2',
    generation: plan.generation,
    digest: id,
    workspace: digest(plan.root),
  };
}

const released = (doc) => path.join(doc.plan.root, 'released.json');
const exists = (file) => !!fs.lstatSync(file, { throwIfNoEntry: false });
const same = (file, owner) => digest(readSafe(file)) === digest(owner);

// Called with the source lock held before planning, running or resuming.
export function checkOwner(dir, doc = null) {
  const source = sourceRoot(dir);
  check(!exists(path.join(source, '.pair-working')), 'Use the paired owner to resume this working folder.');
  const file = marker(source);
  if (!doc || doc.plan.version === 1) {
    check(
      !exists(file),
      'A paired owner holds this selection. Resume or release it before starting another writer.'
    );
    return;
  }
  const owner = evidence(doc);
  check(
    source === doc.plan.inv.dir && exists(file) && same(file, owner) && !exists(released(doc)),
    'Missing or different paired owner. Verify the takeover and release records.'
  );
}

// Invoked only under the same locks as paired planning, after explicit
// approval. The same request can be recovered after a lost acknowledgement.
export function claimOwner(doc) {
  const source = sourceRoot(doc.plan.inv.dir);
  const owner = evidence(doc);
  check(source === doc.plan.inv.dir && !exists(released(doc)), 'Cannot revive an old paired owner.');
  const file = marker(source);
  if (!exists(file)) put(file, owner);
  checkOwner(source, doc);
  return { state: 'owned', generation: owner.generation };
}

// A successful replacement never erases its predecessor's billing risk.
// Include earlier levels and superseded intents, even when a vote is sealed.
export function unsettledAttempts(journal) {
  const pending = [];
  for (const [key, row] of journal.rows) {
    if (!/^\d+-\d+$/.test(key)) continue;
    for (const role of ['luna', 'meta']) {
      const lane = row[role];
      if (!lane || lane.adopted) continue;
      for (const a of lane.attempts) {
        if (
          ['verified', 'parse', 'retry_recovered', 'invalid'].includes(a.event) &&
          Number.isSafeInteger(a.micros) &&
          a.micros > 0
        )
          continue;
        pending.push({ key, role, attempt: a.hash, issue: a.event ?? 'in-flight-or-uncertain' });
      }
    }
  }
  return pending;
}

// A locally recovered historical replacement can clear the vote, but
// settlement still requires its original bytes and an independent statement.
function localReplacement(journal, key, role, lane, last) {
  const { receipt, wire } = lane;
  if (!receipt.local || !receipt.recovery || wire.role !== role || receipt.requestHash !== wire.requestHash ||
      receipt.rawHash !== last.rawHash || !isDigest(last.hash)) return false;
  const level = 'level-' + key.split('-')[0].padStart(3, '0');
  const data = readSafe(path.join(path.dirname(journal.file), level, 'replies', last.hash + '.json'));
  if (digest(data) !== last.rawHash || digest([role,data.id]) !== last.responseId) return false;
  const vote = readReceipt(wire, data, receipt);
  return vote.costMicros === last.micros && digest(vote.decisions) === digest(lane.decisions);
}

export function receiptBinding(journal, { key, role, attempt, issue }) {
  const lane = journal.get(key)[role],
    last = lane.attempts.at(-1);
  check(
    issue !== 'in-flight-or-uncertain' &&
      lane.receipt &&
      lane.receipt.hash === last.hash &&
      last.hash !== attempt &&
      (['verified', 'retry_recovered'].includes(last.event) ||
        (last.event === 'invalid' && (localReplacement(journal, key, role, lane, last) ||
          verifiedFilenameReplacement(journal,{key,role,attempt})))) &&
      Number.isSafeInteger(last.micros) &&
      last.micros > 0,
    'Recover the original request and verify its replacement before settling.'
  );
  return digest([key, role, attempt, lane.reserve, lane.attempts, lane.receipt]);
}

const stored = (journal) => journal.get('settlements')?.records ?? [];
export function unresolvedAttempts(journal) {
  const settled = new Map(stored(journal).map((record) => [record.entry.attempt, record]));
  const open = unsettledAttempts(journal).filter((item) => {
    const record = settled.get(item.attempt);
    if (!record) return true;
    check(
      record.entry.role === item.role && record.binding === receiptBinding(journal, item),
      'Receipt changed after settlement.'
    );
    settled.delete(item.attempt);
    return false;
  });
  check(!settled.size, 'Missing previously settled attempt.');
  return open;
}

// Publish the entire approved statement at once. Never credit the live budget
// or change an intent, receipt, original reservation or photographer's limit.
export function settleOwner(doc, journal, file) {
  checkOwner(doc.plan.inv.dir, doc);
  check(
    file && journal.file === path.join(doc.plan.root, 'events.ndjson') && !journal.broken,
    'Use the active journal and a private settlement file.'
  );
  const pending = unresolvedAttempts(journal);
  const entries = confirmations(doc, pending, file);
  const rows = entries.map((entry, index) => {
    const item = pending[index];
    const lane = journal.get(item.key)[item.role];
    const debit = lane.attempts.find((a) => a.hash === entry.attempt);
    check(
      entry.micros <= (debit.micros ?? lane.reserve),
      'Confirmed charge exceeds the reserved amount. Review funding before continuing.'
    );
    return { entry, binding: receiptBinding(journal, item) };
  });
  journal.set('settlements', { records: [...stored(journal), ...rows] });
  return { state: 'settled', settled: entries.length };
}

// A private operator statement binds each unresolved debit to the digest
// of a provider confirmation. No network lookup, credit or new authority.
// The original journal retains its conservative reservation and raw events.
function confirmations(doc, pending, file, prior) {
  check(
    pending.every((item) => item.issue !== 'in-flight-or-uncertain'),
    'Reconcile in-flight attempts before settlement.'
  );
  if (!pending.length) {
    check(!file, 'No outstanding requests require settlement.');
    return [];
  }
  const problem = 'Reconcile every outstanding request with provider billing evidence before release.';
  const data = file ? readSafe(file) : { version: 1, plan: doc.digest, entries: prior?.entries };
  check(
    data?.version === 1 &&
      data.plan === doc.digest &&
      Array.isArray(data.entries) &&
      data.entries.length === pending.length &&
      Object.keys(data).length === 3,
    problem
  );
  const byID = new Map(data.entries.map((e) => [e?.attempt, e]));
  return pending.map(({ role, attempt }) => {
    const e = byID.get(attempt);
    check(
      isDigest(attempt) &&
        e &&
        byID.delete(attempt) &&
        Object.keys(e).length === 6 &&
        e.role === role &&
        e.account === doc.plan.policy.accounts[role] &&
        isDigest(e.evidence) &&
        Number.isSafeInteger(e.micros) &&
        ((e.outcome === 'charged' && e.micros > 0) || (e.outcome === 'not-billed' && e.micros === 0)),
      problem
    );
    return { role, attempt, account: e.account, outcome: e.outcome, micros: e.micros, evidence: e.evidence };
  });
}

// The caller verifies the plan and release authority under both locks.
export function releaseOwner(doc, journal, settlementFile) {
  const source = sourceRoot(doc.plan.inv.dir);
  const owner = evidence(doc);
  const file = marker(source),
    tombstone = released(doc);
  check(
    source === doc.plan.inv.dir &&
      journal.file === path.join(doc.plan.root, 'events.ndjson') &&
      !journal.broken,
    'Missing paired journal or incomplete release.'
  );
  const prior = exists(tombstone) ? readSafe(tombstone) : null;
  check(
    exists(file) ? same(file, owner) : prior && digest(prior.owner) === digest(owner),
    'Cannot release another paired owner.'
  );
  const existing = stored(journal).map((r) => r.entry);
  const pending = unresolvedAttempts(journal);
  const remaining = confirmations(
    doc,
    pending,
    settlementFile,
    prior && { entries: prior.entries.slice(existing.length) }
  );
  if (doc.plan.policy?.levelRecovery || journal.get('level-upgrade')) {
    for (const [i, entry] of remaining.entries()) {
      const lane = journal.get(pending[i].key)[entry.role];
      check(entry.micros <= lane.reserve, 'Charge exceeds its reserved amount.');
      receiptBinding(journal, pending[i]);
    }
  }
  const entries = [...existing, ...remaining];
  // Durable before unlocking the source. A crash in between leaves a
  // released generation that can only repeat this release, never resume.
  put(tombstone, { owner, journal: journal.hash, entries });
  if (exists(file)) fs.unlinkSync(file);
  const parent = fs.openSync(path.dirname(file), 'r');
  try {
    fs.fsyncSync(parent);
  } finally {
    fs.closeSync(parent);
  }
  return { state: 'released', generation: owner.generation, settled: entries.length };
}

export async function withSourceFence(dir, run) {
  const source = sourceRoot(dir);
  const fh = await open(source, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  try {
    if (!(await lock(fh, { wait: false })))
      throw held('This selection already has an active writer or reader.');
    checkOwner(source);
    return await run();
  } finally {
    await fh.close();
  }
}
