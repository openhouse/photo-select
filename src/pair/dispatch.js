import fs from 'node:fs';
import path from 'node:path';
import { check, digest } from '../core/anthropic.js';
import { CacheWindow, roles, reserve } from '../core/pairedPlan.js';
import { classify429, transientFailure } from '../core/pairRecovery.js';
import { recoveredReply, readReceipt } from '../core/pairReceipt.js';
import { checkDispatch } from '../core/pairWire.js';
import { consistentCompletion, unambiguousPanel } from '../core/pairSalvage.js';
import { labelMap } from '../core/pairLabels.js';
import { verifyCorrection } from './levelRecovery.js';
import { checkPredecessor, missingAttempt } from './routine.js';
import { localBallot } from './localBallot.js';
import { put, readSafe } from './journal.js';
import { sendWire, PAIR_PROFILE } from './wire.js';
import { verifyEdition } from './inputs.js';
import { verifyText, verifyLuna } from './plan.js';

const last = (s) => s.attempts.at(-1);
const fileFor = (ctx, hash) => path.join(ctx.dir, 'replies', hash + '.json');
const metadata = ({ request, ...wire }) => wire;

// v1 pauses the whole group pipeline. v2 can drain a single provider
// without idling the other one. Billing and integrity faults remain global.
function pauseReader(ctx, role, cause) {
  if (ctx.pauses) {
    // A real cache failure always outranks a concurrent transport pause.
    if (cause === 'cache' || !ctx.pauses[role]) ctx.pauses[role] = cause;
  }
  else ctx.stop ??= cause;
}

// Jobs waiting for a reader permit have no dispatch intent. If the window
// closes they are left reserved for the next explicit resume.
export class Lane {
  waiting = [];
  failures = 0;
  sending = 0;
  constructor(role, limit) {
    this.role = role;
    this.gate = new CacheWindow(role, true, limit);
  }
  async enter(wire, ctx) {
    while (!ctx.stop && !ctx.signal?.aborted && !this.gate.closed && !ctx.pauses?.[this.role]) {
      const phase = this.gate.enter(wire, (ctx.now ?? Date.now)());
      if (phase) return phase;
      await new Promise((resolve) => this.waiting.push(resolve));
    }
  }
  finish(ctx, phase, result, interrupted = false, isolated = false) {
    // An isolated transport loss has no cache data. Release just this permit.
    // Neither reopen a closed window nor alter the last proven phase.
    if (isolated) {
      check(interrupted && !result && (phase === 'reader' || phase === 'cold') &&
        this.gate.active > 0, 'Invalid isolated transport.');
      this.gate.active--;
    }
    const ok = isolated || this.gate.leave(phase, result);
    if (!interrupted) {
      if (!ok) pauseReader(ctx, this.role, 'cache');
      if (result) this.failures = 0;
      else if (++this.failures >= 3) pauseReader(ctx, this.role, 'reader-errors');
    }
    for (const wake of this.waiting.splice(0)) wake();
  }
}

function update(ctx, key, r, fn) {
  const row = ctx.j.get(key);
  const state = structuredClone(row[r]);
  fn(state);
  ctx.j.set(key, { ...row, [r]: state });
}

// A recovery upgrade pins the failed attempt, never the group alone. Its
// successor has a new ordinal and can never match this grant on restart.
export function targeted(ctx, s) {
  return !!(s?.held && ctx.recoveryAttempts?.has(last(s)?.hash));
}

export function claim(ctx, key, group, reader, metaWire, lunaWire) {
  const old = ctx.j.get(key) ?? {};
  if (old.joined) return true;
  const prices = {};
  if (ctx.independent) check(roles.includes(reader), 'Expected a single reader.');
  for (const r of roles) {
    if (ctx.independent && r !== reader) continue;
    if (r === 'luna' && group.proof) continue;
    if (r === 'meta' && ctx.deferMeta) continue;
    if (old[r]?.deferred) {
      if (reader === r) prices[r] = PAIR_PROFILE[r].reserveMicros;
      continue;
    }
    if (!old[r] || targeted(ctx, old[r]) || (old[r].held && last(old[r]).hash === ctx.replace))
      prices[r] = PAIR_PROFILE[r].reserveMicros;
  }
  if (Object.keys(prices).length === 0) return true;
  const once = Object.keys(prices).some(r => targeted(ctx, old[r]));
  const slots = reserve(ctx.j.used, ctx.plan.policy.caps, prices, !once);
  if (!slots) return false;
  const row = { ...old };
  const peer = reader === 'luna' ? 'meta' : 'luna';
  if ((ctx.independent || ctx.deferMeta) && !old[peer] && !(peer === 'luna' && group.proof)) {
    // Freeze both inputs in one write, without funding the unsent peer.
    const wire = peer === 'meta' ? metaWire : lunaWire;
    check(wire?.role === peer && (!ctx.deferMeta || peer === 'meta'), 'Missing deferred request.');
    row[peer] = { deferred: true, left: 0, attempts: [], reserve: PAIR_PROFILE[peer].reserveMicros,
      wire: metadata(wire) };
    if (ctx.independent) check((reader === 'luna' ? lunaWire : metaWire)?.role === reader,
      'Missing selected request.');
  }
  for (const r of Object.keys(prices)) {
    const s = old[r];
    row[r] = { left: slots[r].requests, reserve: prices[r], attempts: s?.attempts ?? [] };
    if (ctx.independent && !s) row[r].wire = metadata(r === 'luna' ? lunaWire : metaWire);
    if (s?.deferred) {
      // The first dispatch must match the input frozen by the earlier reader.
      check((ctx.independent || r === 'meta') && s.wire?.role === r && !s.left && !s.attempts.length &&
        !s.receipt && !s.held && s.reserve === prices[r], 'Changed deferred request.');
      row[r].wire = s.wire;
    } else if (s) {
      check(s.reserve === prices[r], 'Prior charge reservation changed.');
      if (s.routineFor) row[r].routineFor = s.routineFor;
      if (s.flexRetries) row[r].flexRetries = s.flexRetries;
      row[r].replacementFor = last(s).hash;
      if (s.wire) row[r].wire = s.wire;
    }
  }
  if (group.proof && !old.luna) row.luna = { adopted: true, attempts: [], left: 0 };
  ctx.j.set(key, row);
  return true;
}

function record(ctx, key, r, raw, late = false) {
  const s = ctx.j.get(key)[r];
  const attempt = last(s);
  let answer, problem, meter;
  try {
    answer = readReceipt(s.wire, raw, {});
    meter = answer;
  } catch (e) {
    problem = e.code === 'PARSE' ? 'parse' : 'invalid';
    meter = e.meter;
    if (problem === 'invalid' && ctx.routine && !s.adopted) {
      answer = localBallot(ctx, s.wire, raw);
      if (answer) meter = answer;
    } else if (problem === 'invalid' && ctx.recoveryAttempts?.has(s.replacementFor)) {
      answer = recoveredReply(s.wire, raw);
      if (answer) meter = answer;
    }
  }
  if (ctx.routine && !s.adopted && (
    (answer && !answer.warning && !unambiguousPanel(s.wire, raw)) ||
    (problem === 'parse' && !consistentCompletion(s.wire, raw))
  )) {
    answer = null;
    problem = 'invalid';
  }
  const responseId = raw?.id ? digest([r, raw.id]) : null;
  const duplicate = responseId && ctx.responseIds.has(responseId);
  if (duplicate) {
    if (ctx.pauses) ctx.stop = 'reconcile';
    problem = 'duplicate';
    answer = null;
  }
  if (responseId) ctx.responseIds.add(responseId);
  const retry = problem === 'parse' && !attempt.repair && s.left > 0;
  const success = !!answer;
  const cacheOK =
    attempt.phase === 'cold' ||
    attempt.phase === 'adopted' ||
    (attempt.phase === 'seed' ? meter?.seedRatio >= 0.95 : meter?.cacheRatio >= 0.95);
  if (!meter) ctx.stop = 'meter';
  else if (!cacheOK) pauseReader(ctx, r, 'cache');
  update(ctx, key, r, (x) => {
    const a = last(x);
    a.rawHash = digest(raw);
    a.responseId = responseId;
    if (meter) {
      a.micros = meter.costMicros;
      a.cacheRatio = meter.cacheRatio;
      a.seedRatio = meter.seedRatio;
    }
    a.event = success ? (a.repair ? 'retry_recovered' : 'verified') : problem;
    if (!retry) x.left = 0;
    if (success) {
      if (late) {
        x.lateRecovered = attempt.event;
        delete x.held;
      }
      x.decisions = answer.decisions;
      x.receipt = { hash: a.hash, rawHash: a.rawHash, requestHash: x.wire.requestHash };
      if (answer.warning) x.receipt.recovery = answer.warning;
      if (answer.restoredFilename) x.receipt.restored = true;
    } else if (retry) x.repair = true;
    else {
      x.held = problem;
      if (problem === 'parse' && a.repair)
        x.suggestion = {
          type: 'repair_suggestion',
          patch:
            '--- invalid-response.json\n+++ response.json\n@@ -1 +1 @@\n-<invalid JSON>\n+<supply one validated JSON response>\n',
        };
    }
  });
  if (!late) ctx.cache?.[r]?.result(last(ctx.j.get(key)[r]), key);
  if (!success && s.adopted) throw Error('Invalid adopted receipt.');
  return meter;
}

export async function adopt(ctx, key, g, wire) {
  const { raw } = await verifyLuna(g, wire);
  const hash = digest([ctx.id, key, 'adopted', g.proof.rawHash]);
  const file = fileFor(ctx, hash);
  put(file, raw);
  update(ctx, key, 'luna', (x) => {
    x.wire = metadata(wire);
    x.attempts = [{ hash, phase: 'adopted', repair: g.proof.repair }];
  });
  record(ctx, key, 'luna', raw);
}

function fail(ctx, key, r, why, transport, disposition, reason) {
  update(ctx, key, r, (x) => {
    x.left = 0;
    x.held = why;
    last(x).event = why;
    if (transport) last(x).transport = transport;
    if (ctx.onService && why === 'HTTP_429')
      last(x).reason = ['flex_unavailable', 'rate_limit', 'billing', 'retry_veto'].includes(reason)
        ? reason : 'unknown_429';
    if (ctx.routine) last(x).retryAt = disposition?.until ?? null;
    if (disposition?.isolated) last(x).isolated = true;
    if (disposition?.blockedUntil) last(x).blockedUntil = disposition.blockedUntil;
    if (disposition?.phase === 'stopped' && reason === 'flex_unavailable') last(x).flexStop = true;
  });
  ctx.cache?.[r]?.result(last(ctx.j.get(key)[r]), key);
}

// Only accept an intact saved reply before the successor has a send intent.
// Keep the consumed grant and the old failure event for audit and restart.
function lateReply(ctx, key, role, s) {
  const a = last(s);
  if (!ctx.autoLevel || s.adopted || s.attempts.length !== 1 || !missingAttempt(a)) return;
  const file = fileFor(ctx, a.hash);
  if (!fs.lstatSync(file, { throwIfNoEntry: false })) return;
  const raw = readSafe(file), wire = s.wire;
  check(!s.receipt && !s.decisions && !a.repair && wire.role === role &&
    (s.held === a.event || (s.replacementFor === a.hash && s.left === 1)) &&
    a.hash === digest([ctx.id, key, role, wire.requestHash, 0]) &&
    raw?.id && !ctx.responseIds.has(digest([role, raw.id])) &&
    unambiguousPanel(wire, raw) && readReceipt(wire, raw, {}).costMicros <= s.reserve,
    'Unverified late response. Review the saved reply.');
  return record(ctx, key, role, raw, true);
}

// Verify all old raw responses before sending anything. The only unacknowledged
// request safe to finish automatically is one with an intact local response.
export function reconcile(ctx, key) {
  const row = ctx.j.get(key);
  if (!row) return;
  for (const r of roles) {
    const s = row[r];
    if (s.wire?.labels) {
      check(ctx.autoLevel && digest(s.wire.labels) === digest(labelMap(ctx.level,
        s.wire.filenameHashes.map(id => ctx.map.get(id)))), 'Changed image in short label map.');
    }
    verifyCorrection(ctx,key,r,s);
    for (const a of s.attempts) {
      const file = fileFor(ctx, a.hash);
      if (a.rawHash) {
        const raw = readSafe(file);
        check(digest(raw) === a.rawHash, 'Saved response changed.');
        check(!raw?.id || digest([r, raw.id]) === a.responseId, 'Changed response identity.');
        if (s.receipt?.hash === a.hash) {
          const result = readReceipt(s.wire, raw, s.receipt);
          if (s.receipt.restored)
            check(localBallot(ctx, s.wire, raw)?.restoredFilename === result.restoredFilename,
              'Filename recovery now conflicts with the inventory.');
          check(
            digest(result.decisions) === digest(s.decisions) && result.costMicros === a.micros,
            'Saved votes changed.'
          );
        }
      } else if (ctx.pauses && a.event && fs.lstatSync(file, { throwIfNoEntry: false })) {
        check(lateReply(ctx, key, r, s), 'Late response for an earlier attempt. Reconcile before sending again.');
      } else if (!a.event) {
        if (fs.existsSync(file)) record(ctx, key, r, readSafe(file));
        else if (!s.adopted) fail(ctx, key, r, 'uncertain', null,
          ctx.routine ? { until: (ctx.now ?? Date.now)() + 30000 } : undefined);
      }
    }
  }
}

// Only after reconcile verified every stored reply. Keep the original
// invalid event and meter intact. A local vote spends no new slot.
export function recoverHeld(ctx, key, group) {
  const row = ctx.j.get(key);
  for (const r of roles) {
    const s = row?.[r];
    if (!targeted(ctx, s)) continue;
    const a = last(s), w = s.wire;
    const peer = row[r === 'luna' ? 'meta' : 'luna'];
    check(!row.joined && peer?.receipt && !peer.held && !s.adopted && !s.receipt &&
      !s.left && s.attempts.length === 1 && a.event === s.held &&
      ['invalid', 'uncertain', 'HTTP_504'].includes(a.event) &&
      w.role === r && digest(w.filenameHashes) === digest(group.ids) &&
      digest(w.roster) === digest(group.roster) &&
      (!group.hashes || group.hashes[roles.indexOf(r)] === w.requestHash) &&
      a.hash === digest([ctx.id, key, r, w.requestHash, 0]), 'Unbound recovery attempt.');
    if (s.held !== 'invalid') {
      check(!a.rawHash && !a.responseId && !a.micros, 'Unexpected prior response.');
      continue;
    }
    const raw = readSafe(fileFor(ctx, a.hash));
    check(a.rawHash === digest(raw) && a.responseId === digest([r, raw.id]) && a.micros > 0,
      'Invalid recovery evidence.');
    const answer = recoveredReply(w, raw);
    if (!answer) continue;
    check(answer.costMicros === a.micros, 'Changed recovery cost.');
    update(ctx, key, r, x => {
      delete x.held;
      x.decisions = answer.decisions;
      x.receipt = { hash: a.hash, rawHash: a.rawHash, requestHash: w.requestHash, recovery: answer.warning };
    });
  }
}

// Intercept 429 before the transports discard the error body. Retain only
// an allowlisted reason. Unknown quota failures stop both readers.
async function checkedFetch(fetcher, url, init, mark, flex) {
  let response;
  if (fetcher) {
    mark?.('request');
    response = await fetcher(url, init);
  }
  else {
    const { getGlobalDispatcher } = await import('undici');
    const timeout = 1800000;
    const dispatcher = {
      dispatch(opts, handler) {
        return getGlobalDispatcher().dispatch(
          { ...opts, headersTimeout: timeout, bodyTimeout: timeout },
          handler
        );
      },
    };
    mark?.('request');
    response = await fetch(url, { ...init, dispatcher, signal: AbortSignal.timeout(timeout) });
  }
  const retryAfter = response.headers?.get('retry-after');
  if (response.status === 408 || response.status >= 500) {
    await response.body?.cancel().catch(() => {});
    throw Object.assign(Error('Provider unavailable.'), { status: response.status, retryAfter });
  }
  if (response.status === 429) {
    let reason = 'unknown_429';
    try {
      reason = classify429(await response.json(), flex, response.headers?.get('x-should-retry'));
    } catch {}
    const throttle = reason === 'rate_limit' || reason === 'flex_unavailable';
    const retryAfterMs = flex ? response.headers?.get('retry-after-ms') : null;
    throw Object.assign(Error('Provider capacity or account hold.'), {
      status: 429, reason, throttle, retryAfter, retryAfterMs,
    });
  }
  // The direct adapters only consume ok and text() on success. Retain
  // the failed stage, never error text, credentials or unreadable bodies.
  if (mark && response.ok) {
    mark('body');
    return { ok: true, status: response.status, async text() {
      const text = await response.text();
      mark('envelope');
      return text;
    } };
  }
  return response;
}

export async function dispatch(ctx, key, r, wire) {
  check(!ctx.deferMeta || r !== 'meta', 'Meta is deferred for this resume.');
  const lane = ctx.lanes[r];
  while (true) {
    const s = ctx.j.get(key)[r];
    if (s.held || s.receipt || !s.left) return;
    const phase = await lane.enter(wire, ctx);
    if (!phase) return;
    let result, interrupted = true, isolated = false;
    const preflightStart=performance.now();
    try {
      await verifyEdition(
        ctx.plan.inv,
        wire.filenameHashes.map((id) => (ctx.originals ?? ctx.map).get(id)).filter(x=>!x.late)
      );
      await ctx.validateOwnership?.();
      ctx.physical?.verify(wire.filenameHashes);
      verifyText(ctx.plan);
      if (ctx.stop || ctx.signal?.aborted || ctx.pauses?.[r]) return;
      checkDispatch(wire, Date.now());
      result = lateReply(ctx, key, r, s);
      if (result) {
        interrupted = false;
        return;
      }
      checkPredecessor(ctx, s);
      const hash = digest([ctx.id, key, r, wire.requestHash, s.attempts.length]);
      const file = fileFor(ctx, hash);
      check(
        !fs.existsSync(file) && (!s.wire || digest(s.wire) === digest(metadata(wire))),
        'Unbound reply or different retry bytes.'
      );
      const cache = ctx.cache?.[r]?.intent(key,s,wire,phase);
      if (cache === false) return;
      update(ctx, key, r, (x) => {
        x.wire = metadata(wire);
        x.left--;
        x.attempts.push({ hash, phase, repair: !!x.repair, time: Date.now(), ...(cache && { cache }) });
        delete x.repair;
      });
      ctx.cache?.[r]?.sent(last(ctx.j.get(key)[r]),key);
      let raw, inflight, stage = 'preflight';
      const mark = ctx.onService ? value => { stage = value; } : null;
      const flex = !!ctx.onService && r === 'luna' && wire.request.service_tier === 'flex';
      const sendStart=performance.now();
      ctx.performance?.record('preflight',sendStart-preflightStart);
      ctx.performance?.sent();
      lane.sending++;
      try {
        ctx.onSending?.(r);
        raw = await sendWire(wire, {
          key: ctx.keys[r],
          fetcher: ctx.pauses ? (url, init) => checkedFetch(ctx.fetcher, url, init, mark, flex) : ctx.fetcher,
        });
      } catch (e) {
        let disposition;
        if (ctx.onService && transientFailure(e, stage)) {
          disposition = ctx.onService(r, e, phase);
          isolated = !!disposition?.isolated;
        }
        else if (ctx.pauses && (e.throttle || e.status === 408 || e.status >= 500 || !e.status)) {
          if (ctx.onService) ctx.stop = 'reconcile';
          else pauseReader(ctx, r, 'service');
        } else if (ctx.onService || [400, 401, 402, 403, 404, 413, 429].includes(e.status)) ctx.stop = 'service';
        fail(ctx, key, r, e.status ? 'HTTP_' + e.status : 'uncertain', mark && !e.status ? stage : null,
          disposition, e.reason);
        return;
      } finally {
        ctx.performance?.record(r,performance.now()-sendStart);
        inflight = lane.sending--;
      }
      put(file, raw);
      result = record(ctx, key, r, raw);
      interrupted = false;
      if (ctx.j.get(key)[r].receipt && !ctx.stop && !ctx.pauses?.[r] && phase !== 'seed' && cache?.step !== 'probe')
        ctx.onVerified?.(r, inflight);
    } catch (e) {
      ctx.stop = 'reconcile';
      throw e;
    } finally {
      lane.finish(ctx, phase, result, interrupted && !!ctx.onService, isolated);
    }
  }
}
