// RFC 0029. Caller owns the project and Finder locks. No network operations.
import fs from 'node:fs';
import path from 'node:path';
import { check, digest } from '../core/anthropic.js';
import { PAIR_PROFILE } from '../core/pairWire.js';
import { damagedLabel } from '../core/pairSalvage.js';
import { possibleOriginal } from '../core/pairLabels.js';
import { readSafe } from './journal.js';
import { receiptBinding, unresolvedAttempts } from './ownership.js';

const sha = x => /^[a-f0-9]{64}$/.test(x);

// Check every admitted original, including asides from previous rounds.
// A second filename with identical bytes is still a separate photo.
export function eligibleLabel(ctx, wire, raw) {
  if (!ctx.autoLevel) return null;
  const vote = damagedLabel(wire, raw);
  if (!vote) return null;
  const { target, observed } = vote.correction;
  const originals = ctx.originals ?? ctx.map;
  const image = originals.get(digest(target));
  if (image?.filename !== target || !sha(image.hash)) return null;
  for (const item of originals.values()) {
    if (item.filename === observed || (possibleOriginal(item.filename, observed) && item.hash !== image.hash)) return null;
  }
  if (ctx.pendingIntake?.some(x => x.filename === observed || possibleOriginal(x.filename, observed))) return null;
  return vote;
}

export function corroborate(ctx, key, role, s) {
  if (!ctx.autoLevel || s.adopted || s.attempts.length !== 2 || s.left) return null;
  const w = s.wire, [prior,last] = s.attempts;
  if (s.replacementFor !== prior.hash || prior.responseId === last.responseId ||
      w.role !== role || w.labels || w.reserveMicros !== s.reserve) return null;
  let vote;
  const evidence = [];
  for (const [index,a] of s.attempts.entries()) {
    if (a.event !== 'invalid' || a.repair || !sha(a.rawHash) ||
        a.hash !== digest([ctx.id,key,role,w.requestHash,index])) return null;
    const raw = readSafe(path.join(ctx.dir,'replies',a.hash+'.json'));
    check(digest(raw) === a.rawHash && a.responseId === digest([role,raw.id]), 'Changed corroborating response.');
    const result = eligibleLabel(ctx, w, raw);
    if (!result || result.costMicros !== a.micros ||
        (vote && digest(result.correction) !== digest(vote.correction))) return null;
    vote = result;
    evidence.push([a.hash, a.rawHash]);
  }
  const image = ctx.originals.get(digest(vote.correction.target));
  const proof = digest(['paired-correction-v1',ctx.id,ctx.j.get('account').binding,
    key,role,w,evidence,image.id,image.hash,vote.correction]);
  return { ...vote, proof };
}

export function verifyCorrection(ctx, key, role, lane) {
  const receipt = lane.receipt;
  if (!receipt?.correction) return;
  const vote = corroborate(ctx, key, role, lane);
  check(vote && receipt.proof === vote.proof && receipt.hash === lane.attempts[1].hash &&
    digest(vote.decisions) === digest(lane.decisions), 'Changed or ambiguous corroborated decision.');
}

// Capture a single historical snapshot before publishing either seal file.
// Later settlement never changes this record, a past ballot or the live debit.
// Only explicit, unserved Flex attempts can extend a routine retry.
// A stopped predecessor release recorded its final server delay as blockedUntil.
export function flexRefusal(a) {
  return a.event === 'HTTP_429' && a.reason === 'flex_unavailable' && !a.flexStop &&
    !a.rawHash && !a.responseId && a.micros == null && !a.repair &&
    (Number.isSafeInteger(a.retryAt) || (a.retryAt === null && Number.isSafeInteger(a.blockedUntil) &&
      a.blockedUntil >= a.time && a.blockedUntil - a.time <= 3600000));
}

// Only allow intermediate attempts on a fully bound, metered successor chain.
function predecessor(lane,role,attempt) {
  if (!lane.flexRetries) return [lane.routineFor,lane.replacementFor].includes(attempt);
  const history = lane.attempts.slice(0,-1);
  return role === 'luna' && Number.isSafeInteger(lane.flexRetries) && lane.flexRetries > 0 &&
    history.length === 1 + lane.flexRetries && history.every(flexRefusal) &&
    lane.routineFor === history[0].hash && lane.replacementFor === history.at(-1).hash &&
    history.some(a => a.hash === attempt);
}

export function levelBilling(ctx, groups, closed) {
  const { j, level } = ctx;
  const key = 'level-billing-' + level;
  const saved = j.get(key);
  if (closed && !saved) {
    check(!readSafe(path.join(ctx.dir,'seal.json')).billing, 'Missing level billing checkpoint.');
    return null; // earlier, already closed v2 level
  }
  const open = [];
  const pending = unresolvedAttempts(j).filter(item => item.key.startsWith(level + '-'));
  const byHash = new Set();
  for (const item of pending) {
    const lane = j.get(item.key)[item.role], last = lane.attempts.at(-1);
    const i = lane.attempts.findIndex(a => a.hash === item.attempt);
    const a = lane.attempts[i];
    if (!j.get(item.key).joined || !a?.event || !sha(a.hash) || i >= lane.attempts.length - 1 ||
        lane.left || lane.held || lane.adopted || a.micros != null ||
        !['uncertain','HTTP_408','HTTP_429','HTTP_402'].includes(a.event) && !/^HTTP_5\d\d$/.test(a.event) ||
        lane.reserve !== PAIR_PROFILE[item.role].reserveMicros || lane.wire.reserveMicros !== lane.reserve ||
        !predecessor(lane,item.role,a.hash) ||
        byHash.has(a.hash) || !Number.isSafeInteger(last.micros) || last.micros <= 0 ||
        last.micros > lane.reserve || !sha(last.rawHash) || !sha(last.responseId)) return null;
    check(!fs.lstatSync(path.join(ctx.dir,'replies',a.hash+'.json'), {throwIfNoEntry:false}),
      'Late response after replacement. Compare both replies before closing the level.');
    byHash.add(a.hash);
    open.push({ ...item, bound:lane.reserve, successor:last.hash, evidence:receiptBinding(j,item) });
  }
  for (const i of groups.keys()) {
    const key = level+'-'+i, row = j.get(key);
    check(row?.joined, 'Incomplete paired level.');
    for (const role of ['luna','meta']) verifyCorrection(ctx,key,role,row[role]);
  }
  if (saved) {
    const pendingById = new Map(saved.open.map(x => [x.attempt, digest(x)]));
    const settled = new Map((j.get('settlements')?.records ?? []).map(({entry}) => [entry.attempt, entry.micros]));
    check(saved.open.every(x => byHash.has(x.attempt) || settled.get(x.attempt) <= x.bound) &&
      saved.settled.every(([id,amount]) => settled.get(id) === amount), 'Missing or changed charge evidence.');
    check(saved.plan === ctx.id && saved.level === level &&
      open.every(x => pendingById.get(x.attempt) === digest(x)), 'Changed outstanding charge.');
    return saved;
  }
  const record = { version:1, plan:ctx.id, level, ledger:j.hash, open,
    settled:(j.get('settlements')?.records ?? []).map(({entry}) => [entry.attempt,entry.micros]) };
  j.set(key,record);
  return record;
}
