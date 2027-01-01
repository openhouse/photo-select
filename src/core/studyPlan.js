import { capability, bound } from './studyAdapters.js';
import { models, efforts, tariff, meter, units, digest, check } from './anthropic.js';

export function expand(preset, matrix, geo) {
  check(Boolean(preset) !== Boolean(matrix), 'Choose one preset or matrix.');
  const probe = preset === 'cache-probe';
  if (preset) {
    check(['claude-first', 'claude-all', 'cache-probe'].includes(preset), 'Unknown preset.');
    matrix = {
      version: 1,
      settings: models.slice(0, preset === 'claude-first' ? 2 : 4).flatMap((model) =>
        (probe ? ['direct', 'batch'] : ['batch']).map((transport) => ({
          provider: 'anthropic',
          model,
          transport,
          efforts: probe ? ['medium'] : preset === 'claude-all' ? efforts : ['medium', 'max'],
          replicates: probe ? 3 : 1,
        })),
      ),
    };
  }
  check(
    matrix.version === 1 && Array.isArray(matrix.settings) && matrix.settings.length,
    'Expected a version 1 matrix.',
  );
  const unique = new Map(),
    omissions = [];
  for (const row of matrix.settings) {
    const n = row.replicates ?? 1;
    check(
      Number.isSafeInteger(n) &&
        n > 0 &&
        n <= 100 &&
        Array.isArray(row.efforts) &&
        row.efforts.length &&
        Object.keys(row).every((k) =>
          ['provider', 'model', 'transport', 'efforts', 'replicates', 'maxOutputTokens'].includes(k),
        ),
      'Invalid matrix entry.',
    );
    for (const effort of row.efforts)
      for (let rep = 1; rep <= n; rep++) {
        const config = capability(row, effort, geo, probe);
        if (!config) {
          omissions.push(
            'Unreviewed provider, effort or route at matrix row ' + (matrix.settings.indexOf(row) + 1),
          );
          continue;
        }
        check(Number.isInteger(config.max) && config.max > 0 && config.max <= 128000, 'Invalid output cap.');
        const s = { ...config, rep, probe };
        const key = digest(s);
        if (unique.has(key)) omissions.push('Duplicate setting ' + key);
        else unique.set(key, s);
      }
  }
  check(new Set([...unique.values()].map((s) => s.provider)).size <= 1, 'Use one destination per approved plan.');
  return { settings: [...unique.values()], probe, omissions };
}
export function trials(cohort, s, groups) {
  const key = digest(s);
  return groups.map((g) => ({
    key,
    group: g.id,
    trial: digest([cohort, key, g.id, s.probe ? 'probe' : 'triage']),
  }));
}
export function scenarios(s, n) {
  return Object.fromEntries(
    [...new Set([1, Math.min(n, 4), n])].map((w) => [
      w,
      (tariff({ ...s, max: 128000 }, meter(20993, 0, 543138, 6000)) * w +
        tariff({ ...s, max: 128000 }, meter(20993, 543138, 0, 6000)) * (n - w)) /
        units,
    ]),
  );
}
export function describe(id, p) {
  return {
    id,
    account: p.account,
    workers: p.workers,
    coldAllowed: p.cold,
    allMatched: !!p.allMatched,
    isolateHolds: !!p.isolateHolds,
    budgetUSD: p.cap / units,
    googleBatch: p.googleBatch,
    googlePrefix: p.googlePrefix,
    countedFrom: p.countedFrom,
    countMethod: p.countedFrom
      ? 'reused exact Google counts'
      : ['xiaomi', 'meta', 'deepseek', 'mistral'].includes(p.provider)
        ? 'local estimate'
        : 'remote estimate with separate approval',
    scope: p.probe
      ? 'generated text only'
      : 'complete prompts, source context, people labels and ordered photographs',
    destination: p.destination,
    promotion: p.promotion,
    retention:
      p.provider === 'google'
        ? 'Google Batch uploads a JSONL file. Review file and result retention before approval.'
        : p.provider !== 'anthropic'
          ? 'Review the selected service account and file retention terms before approval.'
          : 'Batch expires after 24 hours. Collect before 29 days from creation. Results and inputs may be retained for 29 days.',
    settings: p.settings.map((s) => ({
      ...s,
      maximumUSD: bound(s) / units,
      illustrativeWritesUSD: s.provider === 'anthropic' ? scenarios(s, p.groups.length) : undefined,
    })),
    omissions: p.omissions,
    alreadyRecorded: p.omittedTrials,
    requests: p.pending.length,
    maximumCounts: p.countLimit,
    requestLimit: p.limit,
    remainingUSD: p.remaining / units,
    maximumUSD: p.pending.reduce((n, t) => n + bound(p.settings.find((s) => digest(s) === t.key)), 0) / units,
    blocked: p.blocked,
    next: p.blocked
      ? 'Resolve holds'
      : !p.pending.length
        ? 'report'
        : p.counted
          ? 'run --approve'
          : 'count --approve-count',
  };
}
