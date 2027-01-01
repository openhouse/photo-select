// RFC 0024 v2. Inputs are local operator declarations. No provider or filesystem access.
import { check, digest } from './anthropic.js';
import { roles } from './pairedPlan.js';
import { ALLOCATION_DEFAULTS } from './pairAllocation.js';

export const MAX_PAIR_WORKERS = 2000;

function fields(row, allowed) {
  check(
    row &&
      Object.getPrototypeOf(row) === Object.prototype &&
      Object.keys(row).every((key) => allowed.split(' ').includes(key)),
    'Unexpected or missing policy fields.'
  );
}
function integer(n, max = 1e9, min = 1) {
  check(Number.isSafeInteger(n) && n >= min && n <= max, 'Invalid policy count.');
  return n;
}
function money(n, zero = false) {
  check(
    typeof n === 'number' && /^\d+(\.\d{1,6})?$/.test(String(n)),
    'Use numeric base USD with up to six decimals.'
  );
  return integer(Math.round(n * 1e6), Number.MAX_SAFE_INTEGER, zero ? 0 : 1);
}
function cap(row, parent) {
  const c = { micros: money(row.budgetUsd), requests: integer(row.requestLimit) };
  check(!parent || (c.micros <= parent.micros && c.requests <= parent.requests), 'Sub-limit exceeds total.');
  return c;
}

const evidence = (id) => typeof id === 'string' && /^[0-9a-f]{64}$/.test(id);
// Only use operator-reviewed traces for adaptation. Sparse data always falls back to lending.
export function approvedComparison(c) {
  if (c === undefined) return false;
  fields(
    c,
    'evidenceSha256 trials lendingMedianMs adaptiveMedianMs lendingP95Ms adaptiveP95Ms withinCost noLosses'
  );
  check(evidence(c.evidenceSha256), 'Missing comparison evidence.');
  for (const k of ['trials', 'lendingMedianMs', 'adaptiveMedianMs', 'lendingP95Ms', 'adaptiveP95Ms'])
    integer(c[k], Number.MAX_SAFE_INTEGER);
  return (
    c.trials >= 3 &&
    c.adaptiveMedianMs <= c.lendingMedianMs * (1 - ALLOCATION_DEFAULTS.gain) &&
    c.adaptiveP95Ms <= c.lendingP95Ms &&
    c.noLosses === true &&
    c.withinCost === true
  );
}

export function readTerms(raw, schedule) {
  fields(
    raw,
    'version accounts priorAccount budgetUsd requestLimit luna meta workers pilot editorial rounds targetLevelSize compare reserveBytes recovery pilotFirst'
  );
  check(
    raw.version === 2 && ['auto', 'fixed', 'lend'].includes(schedule),
    'Expected v2 policy and auto, lend or fixed.'
  );
  fields(raw.accounts, 'luna meta');
  fields(raw.workers, 'luna meta shared');
  fields(raw.pilot, 'groups budgetUsd requestLimit');
  fields(raw.editorial, 'minGain maxExtraUsd maxReviews');
  check(raw.pilotFirst === undefined || raw.pilotFirst === true, 'Use pilotFirst only to defer full verification.');
  const caps = { total: cap(raw) },
    workers = {};
  for (const r of roles) {
    const name = raw.accounts[r];
    check(
      typeof name === 'string' && /^[a-zA-Z0-9_.@-]{1,80}$/.test(name) && !/^(sk-|LLM_)/.test(name),
      'Use both account labels, never credentials.'
    );
    workers[r] = integer(raw.workers[r], MAX_PAIR_WORKERS);
    if (raw[r] !== undefined) fields(raw[r], 'budgetUsd requestLimit');
    caps[r] = raw[r] === undefined ? caps.total : cap(raw[r], caps.total);
  }
  check(
    raw.priorAccount === undefined || raw.priorAccount === raw.accounts.luna,
    'Confirm the previous Luna account.'
  );
  if (raw.recovery !== undefined) {
    const r = raw.recovery;
    fields(r, 'directory settlements maxOverlapPhotos maxUncertainRequests');
    check(
      raw.priorAccount &&
        typeof r.directory === 'string' &&
        r.directory.startsWith('/') &&
        Array.isArray(r.settlements) &&
        r.settlements.length &&
        r.settlements.every(evidence) &&
        new Set(r.settlements).size === r.settlements.length,
      'Expected a private receipt directory and exact settlement digests.'
    );
    integer(r.maxOverlapPhotos, Number.MAX_SAFE_INTEGER, 0);
    integer(r.maxUncertainRequests, Number.MAX_SAFE_INTEGER, 0);
  }
  const pilot = { groups: integer(raw.pilot.groups, 100), cap: cap(raw.pilot, caps.total) };
  const editorial = {
    minGain: integer(raw.editorial.minGain),
    maxReviews: integer(raw.editorial.maxReviews),
    maxExtraMicros: money(raw.editorial.maxExtraUsd, true),
  };
  return {
    schedule,
    ...(raw.pilotFirst && { pilotFirst: true }),
    ...(raw.recovery && { recovery: raw.recovery }),
    workers,
    sharedWorkers: integer(raw.workers.shared, Math.min(MAX_PAIR_WORKERS, workers.luna + workers.meta)),
    caps,
    accounts: raw.accounts,
    priorAccount: raw.priorAccount ?? null,
    editorial,
    pilot,
    reserveBytes: integer(raw.reserveBytes ?? 67108864, Number.MAX_SAFE_INTEGER),
    adaptiveApproved: approvedComparison(raw.compare),
    allocation: ALLOCATION_DEFAULTS,
    rounds: integer(raw.rounds, 100),
    recurse: raw.rounds > 1,
    target: raw.targetLevelSize === undefined ? null : integer(raw.targetLevelSize),
    approval: 'pair-v2/pilot-and-reviewed-successor',
  };
}

export function checkReview(review, id, criteria) {
  fields(
    review,
    'blind untouched independent evidenceSha256 reviewed extraUsd baseline random paired reviewDigest'
  );
  check(
    review.reviewDigest === id &&
      evidence(id) &&
      evidence(review.evidenceSha256) &&
      review.blind === true &&
      review.untouched === true &&
      review.independent === true,
    'Missing a bound blind review on untouched samples.'
  );
  const n = integer(review.reviewed, criteria.maxReviews);
  const matched = integer(review.paired, n);
  check(
    matched >= Math.max(integer(review.random, n, 0), integer(review.baseline, n, 0)) + criteria.minGain &&
      money(review.extraUsd, true) <= criteria.maxExtraMicros,
    'Editorial gain or cost criterion unmet.'
  );
  return digest(review);
}

export function pilotSelection(groups, policy, cached = false) {
  // Prefer one group needing both readers and one with a saved Luna decision.
  const fresh = [],
    saved = [];
  groups.forEach((g, i) => (g.proof ? saved : fresh).push(i));
  check(
    !policy.recurse || fresh.length,
    'A recursive plan needs a new Luna pilot. Plan one level for an all-reuse handoff.'
  );
  check(
    !policy.recurse || !cached || fresh.length >= 2,
    'Recursive long-context plans need a seed and probe. Choose one round.'
  );
  const pick = [];
  if (cached && fresh.length >= 2) {
    check(policy.pilot.groups >= 2, 'Include a fresh Flex seed and probe in this pilot.');
    pick.push(fresh.shift(), fresh.shift());
  } else if (fresh.length) pick.push(fresh.shift());
  if (saved.length) pick.push(saved.shift());
  return pick.concat(fresh, saved).slice(0, policy.pilot.groups);
}

export function pilotBound(groups, policy, pilot) {
  const caps = pilotCaps(policy);
  const total = { requests: 0, micros: 0 };
  for (const r of roles) {
    const requests = 2 * pilot.filter((i) => r !== 'luna' || !groups[i].proof).length;
    const micros = requests * policy.profile[r].reserveMicros;
    total.requests += requests;
    total.micros += micros;
    check(
      requests <= caps[r].requests &&
        micros <= caps[r].micros &&
        total.requests <= caps.total.requests &&
        total.micros <= caps.total.micros,
      'Cannot reserve the complete pilot with one repair per request.'
    );
  }
  return total;
}

export function partition(inv, groups) {
  const remaining = new Set(inv.items.map((x) => x.id));
  check(remaining.size === inv.items.length && remaining.size > 0, 'Invalid or empty inventory.');
  for (const g of groups) {
    check(
      g.ids.length > 0 && g.ids.length <= 10 && g.ids.every((id) => remaining.delete(id)),
      'Repeated or unbound assignment.'
    );
    check(!g.proof || g.legacy === 'reuse' || inv.basis !== 'catch-up', 'Unverified proof classification.');
  }
  check(!remaining.size, 'Missing assignment.');
}

export function pilotCaps(policy) {
  const { caps, pilot } = policy;
  return {
    total: pilot.cap,
    ...Object.fromEntries(
      roles.map((r) => [
        r,
        {
          micros: Math.min(caps[r].micros, pilot.cap.micros),
          requests: Math.min(caps[r].requests, pilot.cap.requests),
        },
      ])
    ),
  };
}

// Allow a cold request and one repair for each reader being admitted.
export function fits(group, policy, caps, used, deferMeta = false, reader) {
  let price = 0,
    count = 0;
  for (const r of roles) {
    const n = (reader && r !== reader) || (r === 'luna' ? group.proof : deferMeta) ? 0 : 2;
    const micros = (used?.[r].micros ?? 0) + n * policy.profile[r].reserveMicros;
    const requests = (used?.[r].requests ?? 0) + n;
    if (micros > caps[r].micros || requests > caps[r].requests) return false;
    price += micros;
    count += requests;
  }
  return price <= caps.total.micros && count <= caps.total.requests;
}
