// RFC 0024 v2. Resolve ownership from saved peer lists, never mtime or directory order.
import { check, digest } from './anthropic.js';
import { finalizeCurators } from './finalizeCurators.js';
import { buildCacheableResponsesPrompt, stabilizeResponseSchemaForPromptCache } from './promptCaching.js';
import { PAIR_PROFILE, packet } from './pairWire.js';

export const nativeAdapter = 'ordinary-flex-panel-v1';
const model = PAIR_PROFILE.luna.model;

// Reconstruct the *original* wire independently of saved prompt or label fields.
// This adapter is import-only. It cannot produce a paired Luna dispatch.
export function ordinaryWire({ items, roster }, rendered, prefixTokens, limits, panel) {
  const { prompt, promptCachePrefix } = rendered;
  const p = packet({ items, roster }, prompt, promptCachePrefix);
  check(
    prefixTokens >= 1024 &&
      promptCachePrefix &&
      prompt.startsWith(promptCachePrefix) &&
      limits.adapter === nativeAdapter &&
      ['high', undefined].includes(limits.verbosity) &&
      limits.max === limits.computed &&
      Number.isSafeInteger(limits.max) &&
      limits.max > 0 &&
      limits.max <= PAIR_PROFILE.luna.max,
    'Unsupported original Luna profile.'
  );
  const fields = buildCacheableResponsesPrompt({
    model,
    instructions: prompt,
    input: [{ role: 'user', content: p.content }],
    promptCachePrefix,
    prefixTokens,
  });
  check(fields.prompt_cache_key && panel.name === 'PhotoSelectPanelV1', 'Unknown native request.');
  return {
    model,
    ...fields,
    text: {
      verbosity: limits.verbosity,
      format: {
        type: 'json_schema',
        name: panel.name,
        schema: stabilizeResponseSchemaForPromptCache(panel.schema),
        strict: true,
      },
    },
    max_output_tokens: limits.max,
    reasoning: { effort: 'max' },
    service_tier: 'flex',
  };
}

export function holdReport(archivePhotos, reason) {
  return {
    archivePhotos,
    reusedGroups: 0,
    reusedPhotos: 0,
    replacementGroups: 0,
    replacementPhotos: 0,
    freshGroups: 0,
    freshPhotos: 0,
    heldGroups: 0,
    heldPhotos: archivePhotos,
    unassignedPhotos: archivePhotos,
    holds: [reason],
    sunkMicros: 0,
    sourceDigest: null,
  };
}

// An unresolved overlap holds every connected assignment. The counts count
// identities once even if several invalid groups connect the same photograph.
export function partitionLegacy(inv, policy, rows, report) {
  const byName = new Map(inv.items.map((item) => [item.filename, item]));
  check(
    byName.size === inv.items.length && new Set(inv.items.map((i) => i.id)).size === inv.items.length,
    'Duplicate inventory.'
  );
  const owners = new Map(),
    held = new Set(),
    overlap = new Set();
  for (const row of rows) {
    check(
      row.names.length >= 1 && row.names.length <= 10 && row.names.every((n) => byName.has(n)),
      'Unbound historical peers.'
    );
    for (const n of row.names) {
      if (owners.has(n)) {
        overlap.add(row);
        overlap.add(owners.get(n));
      }
      owners.set(n, row);
    }
  }
  const reasons = new Set(report.holds);
  const groups = [];
  const totals = { fresh: 'fresh', replace: 'replacement', reuse: 'reused', hold: 'held' };
  for (const row of rows) {
    const items = row.names.map((n) => byName.get(n));
    const legacy = overlap.has(row) ? 'hold' : row.legacy;
    const key = totals[legacy];
    const g = {
      ids: items.map((i) => i.id),
      roster: finalizeCurators(policy.curators, items).finalCurators,
      legacy,
    };
    if (legacy === 'reuse') g.proof = row.proof;
    if (legacy === 'hold') {
      const reason = overlap.has(row) ? 'OVERLAPPING_GROUPS' : row.reason;
      reasons.add(reason);
      row.names.forEach((n) => held.add(n));
      g.reason = reason;
    } else report[key + 'Photos'] += items.length;
    if (legacy === 'replace') g.reason = row.reason;
    report[key + 'Groups']++;
    groups.push(g);
  }
  report.unassignedPhotos = byName.size - owners.size;
  if (report.unassignedPhotos) reasons.add('MISSING_GROUPS');
  report.heldPhotos = held.size + report.unassignedPhotos;
  report.holds = [...reasons].sort();
  check(
    report.heldPhotos + report.reusedPhotos + report.replacementPhotos + report.freshPhotos ===
      inv.items.length,
    'Bad coverage totals.'
  );
  return { groups, report };
}

// Only sealed v1 replacement applications can give up a duplicate claim.
// Restore complete queue groups first, then keep remaining names in packet order.
// Never borrow a vote when an original peer list or its ownership changed.
export function rebuildSettledPeers({ rows, queue, successors, maxOverlapPhotos }) {
  const pending = new Set(successors.flat()),
    occupied = new Set();
  const valid = (ok) => check(ok, 'Unresolved predecessor ownership.');
  valid(pending.size === successors.flat().length);
  const result = rows.slice();
  let overlapPhotos = 0,
    restoredGroups = 0;
  for (const row of rows) {
    const covered = row.names.filter((n) => pending.has(n));
    if (covered.length) {
      valid(row.reason === 'COVERED_ORIGINAL' && row.legacy === 'replace' && !row.proof);
      overlapPhotos += covered.length;
      for (const n of covered) pending.delete(n);
    }
    for (const n of row.names) {
      valid(!occupied.has(n));
      occupied.add(n);
    }
  }
  valid(overlapPhotos <= maxOverlapPhotos);
  for (const names of queue) {
    if (!names.some((n) => pending.has(n))) continue;
    valid(names.every((n) => pending.delete(n)));
    result.push({ names, legacy: 'replace', reason: 'RESTORED_QUEUE' });
    restoredGroups++;
  }
  for (const list of successors) {
    const names = list.filter((n) => pending.delete(n));
    if (names.length) result.push({ names, legacy: 'replace', reason: 'SETTLED_SUCCESSOR' });
  }
  valid(!pending.size);
  return { rows: result, overlapPhotos, restoredGroups };
}
