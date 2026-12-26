import { digest } from './anthropic.js';

export const ratio = (n, d) => (d ? n / d : null);
const sum = (rows, field) => rows.reduce((n, r) => n + Number(r[field]), 0);
export function compareVotes(a, c) {
  const hits = a.filter((v, i) => v === 'K' && c[i] === 'K').length;
  const reference = a.filter((v) => v === 'K').length,
    kept = c.filter((v) => v === 'K').length;
  return {
    n: a.length,
    reference,
    hits,
    kept,
    miss: reference - hits,
    extra: kept - hits,
    recall: ratio(hits, reference),
    precision: ratio(hits, kept),
    agreement: ratio(a.length - reference - kept + 2 * hits, a.length),
  };
}
export function scores(groups, settings, ref) {
  const rows = settings.map((s) => {
    const usable = groups.filter(
      (g) =>
        s.rows[g.id]?.decisions?.length === g.frames.length &&
        ref?.rows[g.id]?.decisions?.length === g.frames.length,
    );
    const votes = (x) => usable.flatMap((g) => Array.from(x.rows[g.id].decisions));
    const records = usable.map((g) => s.rows[g.id]);
    const stats = compareVotes(votes(ref), votes(s));
    const price = records.every((r) => r.base_usd != null && r.base_usd !== '' && Number.isFinite(+r.base_usd));
    const usd = price ? records.reduce((v, r) => v + Math.round(Number(r.base_usd) * 1e10), 0) / 1e10 : null;
    return {
      ...s,
      ...stats,
      votes: votes(s),
      usd,
      usd40: price && stats.n ? (usd * 40) / stats.n : null,
      usdDecision: price ? ratio(usd, stats.n) : null,
      readShare: ratio(sum(records, 'cache_read'), sum(records, 'input_tokens')),
      elapsedMs: s.legacy ? null : sum(records, 'elapsed'),
      complete: usable.length === groups.length && price,
      same: s.id === ref?.id,
      missing: groups.filter((g) => !usable.includes(g)).map((g) => g.id),
    };
  });
  const candidates = rows.filter((r) => r.complete && !r.same && r.recall !== null);
  for (const row of candidates)
    row.frontier = !candidates.some(
      (r) => r.usd <= row.usd && r.hits >= row.hits && (r.usd < row.usd || r.hits > row.hits),
    );
  return rows;
}
export function pairs(rows, groups, seed) {
  const complete = rows.filter((r) => r.complete),
    ref = complete.find((r) => r.same),
    out = [];
  if (!ref) return out;
  const buckets = Object.values(
    groups.reduce((x, g) => {
      (x[g.id[0]] ??= []).push(g);
      return x;
    }, {}),
  );
  let state = parseInt(digest(seed).slice(0, 8), 16);
  const random = () => (state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 4294967296;
  // Reuse the same draws for both settings and for every pair.
  const draws = Array.from({ length: 1000 }, () =>
    buckets.flatMap((gs) => gs.map(() => groups.indexOf(gs[Math.floor(random() * gs.length)]))),
  );
  const counts = complete.map((s) =>
    groups.map((g) => compareVotes([...ref.rows[g.id].decisions], [...s.rows[g.id].decisions])),
  );
  for (const [i, a] of complete.entries())
    for (let j = i + 1; j < complete.length; j++) {
      const b = complete[j],
        same = compareVotes(a.votes, b.votes);
      const union = compareVotes(
        ref.votes,
        a.votes.map((v, k) => (v === 'K' ? 'K' : b.votes[k])),
      );
      const deltas = draws
        .map((indices) => {
          let n = 0,
            d = 0;
          for (const k of indices) {
            n += counts[i][k].hits - counts[j][k].hits;
            d += counts[i][k].reference;
          }
          return ratio(n, d);
        })
        .filter((d) => d !== null)
        .sort((a, b) => a - b);
      out.push({
        left: a.label,
        right: b.label,
        agreement: same.agreement,
        leftRecall: same.recall,
        rightRecall: same.precision,
        sharedMiss: union.miss,
        leftOnly: union.hits - b.hits,
        rightOnly: union.hits - a.hits,
        review: union.kept,
        combinedUSD: a.usd + b.usd,
        delta025: deltas[Math.floor(deltas.length * 0.025)],
        delta975: deltas[Math.floor(deltas.length * 0.975)],
      });
    }
  return out;
}
export function promotions(rows) {
  const candidates = rows.filter((r) => r.complete && !r.same);
  return candidates
    .filter((r) => !r.legacy && !candidates.some((other) => other.usd <= r.usd && other.hits > r.hits + 1))
    .map((r) => r.id)
    .sort();
}
