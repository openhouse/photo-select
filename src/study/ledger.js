import { googleReadCoverage } from '../core/frontier.js';
import { bound, decode } from '../core/studyAdapters.js';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { check, digest, normalize, revision } from '../core/anthropic.js';
import { reconcile, split } from '../providers/anthropic.js';
import { save, read, seal } from './store.js';

export const total = (db) => Object.values(db.attempts).reduce((n, a) => n + (a.charge ?? a.reserve), 0);
export function ledger(root) {
  const file = path.join(root, 'ledger.json');
  const db = fs.existsSync(file) ? read(file) : { attempts: {}, plans: {}, runs: {}, counts: {}, settings: {} };
  return { root, db, commit: () => save(file, db) };
}
// A fully metered answer can remain quarantined without blocking other groups.
// No answer, missing usage or uncertain delivery always blocks further spending.
export function blocksStudy(a, plan) {
  if (a.state === 'ok' || a.repaired) return false;
  return !(
    plan.isolateHolds &&
    plan.provider === a.setting?.provider &&
    a.state === 'held' &&
    a.providerId &&
    a.checksum &&
    a.stopReason === 'end_turn' &&
    Number.isSafeInteger(a.charge) &&
    a.charge >= 0 &&
    a.charge <= a.reserve
  );
}
export function admit(store, plan, run, requests) {
  const { db, commit } = store;
  check(
    !run.stop &&
      (!process.env.PHOTO_SELECT_DISABLE_ANTHROPIC || requests.every((r) => r.s.provider !== 'anthropic')) &&
      Date.now() <= Date.parse(revision) + 90 * 86400000,
    'Dispatch disabled or tariff review due.',
  );
  check(
    !Object.values(db.attempts).some((a) => blocksStudy(a, plan) && a.run !== run.id),
    'Resolve earlier work before changing plans.',
  );
  check(
    Object.keys(db.attempts).length + requests.length <= plan.limit &&
      total(db) + requests.reduce((n, r) => n + bound(r.s), 0) <= plan.cap,
    'Insufficient cumulative request or spending allowance.',
  );
  for (const { trial, s, body, id, estimate, count, prefix, repairs } of requests) {
    check(
      !db.attempts[id] && s.revision === revision && !Object.values(db.attempts).some((a) => a.trial === trial),
      'Duplicate attempt or stale setting.',
    );
    db.attempts[id] = {
      id,
      trial,
      run: run.id,
      repairs,
      estimate,
      count,
      prefix,
      setting: s,
      wire: digest(body),
      reserve: bound(s),
      state: 'intent',
      started: Date.now(),
    };
  }
  commit();
}
export const opaque = () => randomUUID().replaceAll('-', '');
function finish(store, a, packet, record) {
  const { root, commit } = store;
  if (a.state === 'ok') return;
  const raw = path.join(root, 'raw-' + a.id + '.json');
  if (record !== undefined && !fs.existsSync(raw)) save(raw, { checksum: digest(record), record });
  if (!fs.existsSync(raw)) return;
  const saved = read(raw);
  check(
    digest(saved.record) === saved.checksum && (!a.checksum || a.checksum === saved.checksum),
    'Receipt checksum mismatch.',
  );
  a.checksum = saved.checksum;
  a.ended ??= Date.now();
  a.state = 'downloaded';
  commit();
  try {
    let result = JSON.parse(saved.record);
    if (a.batch && a.setting.provider === 'openai')
      result = {
        custom_id: result.custom_id,
        result: {
          type: result.response?.status_code === 200 ? 'succeeded' : 'errored',
          message: result.response?.body,
        },
      };
    if (a.batch) {
      check(result.custom_id === a.id, 'Foreign result.');
      a.remoteStatus = result.result.type;
      check(a.remoteStatus === 'succeeded', 'Batch row held.');
    }
    const rawMessage = a.batch ? result.result.message : result;
    a.nativeUsage = rawMessage.usage ?? rawMessage.usageMetadata;
    a.servedVersion = rawMessage.modelVersion ?? rawMessage.model;
    a.serviceCreated = rawMessage.created;
    let msg, charge;
    try {
      ({ msg, charge } = decode(a.setting, rawMessage));
    } catch (err) {
      if (a.setting.provider !== 'anthropic') throw err;
      msg = rawMessage; // An unpriced photograph can still have a valid vote.
    }
    a.providerId = msg.id;
    a.returnedModel = msg.model;
    a.usage = msg.usage;
    a.stopReason = msg.stop_reason;
    check(
      typeof msg.id === 'string' &&
        msg.id &&
        msg.model === a.setting.model &&
        !Object.values(store.db.attempts).some((other) => other !== a && other.providerId === msg.id),
      'Unknown or repeated response identity.',
    );

    if (charge !== undefined) {
      check(charge <= a.reserve && (a.charge === undefined || a.charge === charge), 'Inconsistent charge.');
      a.charge = charge;
      commit();
    }
    if (a.estimate)
      a.coverage =
        a.setting.provider === 'google' ? googleReadCoverage(a) : msg.usage?.cache_read_input_tokens / a.estimate;
    const value = normalize(msg, packet);
    a.answer = seal(root, value);
    a.state = charge === undefined ? 'unpriced' : 'ok';
    if (a.repairs) {
      const original = Object.values(store.db.attempts).find((x) => x.trial === a.repairs);
      check(original.wire === a.wire && original.state === 'parse', 'Repair mismatch.');
      original.repaired = a.id;
      a.event = 'retry_recovered';
    }
    a.decisions =
      packet.phase === 'notes'
        ? ''
        : packet.files
            .map((f) => (value.decisions.find((d) => d.filename === f).decision === 'keep' ? 'K' : 'A'))
            .join('');
  } catch (e) {
    a.state = e instanceof SyntaxError && a.charge !== undefined ? 'parse' : 'held';
    if (a.state === 'parse')
      a.suggestion = {
        type: 'repair_suggestion',
        patch:
          '--- response.json\n+++ response.json\n@@ -1 +1 @@\n-invalid JSON\n+<one valid JSON object matching the requested schema>',
      };
  }
  commit();
}
export async function recover(store, api, items, cancel = false) {
  const { db, commit, root } = store;
  const lookup = new Map(items.map((i) => [i.id, i]));
  const batches = new Set();
  for (const { id, packet } of items) {
    const a = db.attempts[id];
    if (!a || a.state === 'ok') continue;
    if (a.state === 'parse' && a.repaired) continue;
    finish(store, a, packet);
    if (a.batch && !a.checksum) batches.add(a.batch);
  }
  for (const batch of batches) {
    const entries = Object.values(db.attempts).filter((a) => a.batch === batch);
    const file = path.join(root, 'batch-' + digest(batch) + '.json');
    if (fs.existsSync(file) && entries.some((a) => a.state === 'missing')) {
      seal(root, read(file)); // retain the previous, incomplete download
      fs.unlinkSync(file);
    }
    if (!fs.existsSync(file)) {
      if (cancel) await api.cancel(batch).catch(() => {});
      const lines = [];
      const done = await api.collect(batch, (line) => lines.push(line));
      if (!done) continue;
      save(file, { checksum: digest(lines), lines });
    }
    const { checksum, lines } = read(file);
    check(digest(lines) === checksum, 'Batch checksum mismatch.');
    const rows = lines.map((line) => JSON.parse(line));
    const ordered = reconcile(
      entries.map((a) => a.id),
      rows,
    );
    for (const [i, a] of entries.entries()) {
      if (!lookup.has(a.id)) continue;
      if (ordered[i]) finish(store, a, lookup.get(a.id).packet, lines[rows.indexOf(ordered[i])]);
      else if (!a.checksum) {
        a.state = 'missing';
        commit();
      }
    }
  }
}
export async function dispatch(store, api, plan, run, items) {
  const { db, commit } = store;
  const byId = new Map(items.map((r) => [r.id, r]));
  const batch = items[0].s.transport === 'batch';
  const waves = split(
    items.map(({ id, body }) => ({ custom_id: id, params: body })),
    items[0].s.provider === 'openai' ? 199000000 : 256000000,
  );
  for (const wave of waves) {
    const rows = wave.map((r) => byId.get(r.custom_id));
    admit(store, plan, run, rows);
    function failed(a, e) {
      a.state = 'ambiguous';
      a.http = e.status;
      a.remoteErrorId = e.serviceId;
      commit();
    }
    if (batch) {
      let remote;
      try {
        remote = await api.batch(wave);
      } catch (e) {
        for (const r of rows) failed(db.attempts[r.id], e);
        return;
      }
      check(!Object.values(db.attempts).some((a) => a.batch === remote), 'Duplicate batch ID.');
      for (const r of rows)
        Object.assign(db.attempts[r.id], { batch: remote, state: 'accepted', accepted: Date.now() });
      commit();
      await recover(store, api, rows);
    } else {
      await Promise.all(
        rows.map(async (r) => {
          const a = db.attempts[r.id];
          let raw;
          try {
            raw = await api.direct(r.body);
          } catch (e) {
            failed(a, e);
            return;
          }
          finish(store, a, r.packet, raw);
        }),
      );
    }
  }
}
