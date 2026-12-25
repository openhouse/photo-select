// All names and dialogue are private, simulated contributions. Nothing here dispatches a request.
import { stripVTControlCharacters } from 'node:util';
import { check, digest } from './anthropic.js';
import { credentialLike } from './githubBridge.js';
import { readWire } from './pairWire.js';

const roles = ['luna', 'meta'];
const count = (n) => n.toLocaleString('en-US');
const usd = (n) => '$' + (n / 1e6).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const clean = (s) =>
  credentialLike(s)
    ? '[private]'
    : stripVTControlCharacters(s)
        .replace(/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu, ' ')
        .replace(/[^\s<>@]+@[^\s<>@]+/gu, '[email]')
        .replace(/(?<!\d)(?:\+?1[ .-]?)?\(?\d{3}\)?[ .-]?\d{3}[ .-]?\d{4}(?!\d)/g, '[phone]');
const list = (xs) => xs.map(clean).join(' · ') || 'none';
const highlight = (text, color) => (color ? '\x1b[1m' + text + '\x1b[0m' : text);

export function describeReply(role, s, raw, policy, color = false, tags = new Map()) {
  const { receipt, wire } = s,
    a = s.attempts.at(-1);
  check(
    wire.model_sha256 === digest(policy.profile[role].model) &&
      wire.role === role &&
      receipt.requestHash === wire.requestHash &&
      receipt.hash === a.hash &&
      a.rawHash === receipt.rawHash &&
      digest(raw) === a.rawHash &&
      digest([role, raw.id]) === a.responseId,
    'Changed reply.',
  );
  const { minutes, decisions, costMicros, dialogueReview } = readWire(wire, raw);
  check(costMicros === a.micros && digest(decisions) === digest(s.decisions), 'Changed votes.');
  const profile = policy.profile[role],
    base = policy.curators;
  const additions = base.every((n, i) => wire.roster[i] === n) ? wire.roster.slice(base.length) : null;
  const credits = (additions ?? []).map((n) => {
    const turns = minutes.filter((m) => m.speaker === n).length;
    const matched = wire.files.filter((f) => tags.get(f)?.includes(n)).length;
    const photos = policy.renderer?.identity === 'passthrough' && matched >= 2 ? matched + ' photos, ' : '';
    return clean(n) + ' (' + photos + turns + ' exact ' + (turns === 1 ? 'turn' : 'turns') + ')';
  });
  const lines = [
    highlight((role === 'luna' ? 'Luna' : 'Meta') + ' ' + clean(profile.effort) + ' · ' + clean(profile.model), color) +
      ' · ' +
      (s.adopted ? 'reused reading' : 'verified') +
      ' · fictional voices',
    additions
      ? 'Additional curators from people tags · ' + (credits.join(' · ') || 'none')
      : 'Recorded roster · ' + list(wire.roster) + ' · additions uncertain',
    ...(dialogueReview ? ['Historical speaker labels differ from the roster.'] : []),
    '— Discussion —',
    ...minutes.map((m) => '  • ' + highlight(clean(m.speaker), color) + ': ' + clean(m.text)),
  ];
  const kept = decisions.filter((d) => d.decision === 'keep').length;
  lines.push('— Decisions — ' + kept + ' keep / ' + (decisions.length - kept) + ' aside');
  for (const d of decisions) {
    const label = d.decision.toUpperCase().padEnd(5);
    const tag = color ? (d.decision === 'keep' ? '\x1b[32m' : '\x1b[33m') + label + '\x1b[0m' : label;
    lines.push('  ' + tag + '  ' + clean(d.filename) + ' — ' + clean(d.reason));
  }
  return lines.join('\n');
}

export function joint(row) {
  const b = row.joined.buckets,
    n = (k) => b[k].length;
  const different = roles.flatMap((r) => {
    const other = new Map(row[r === 'luna' ? 'meta' : 'luna'].decisions.map((d) => [d.filename, d.decision]));
    const files = row[r].decisions.filter((d) => d.decision === 'keep' && other.get(d.filename) === 'aside');
    return files.length ? ['  ' + (r === 'luna' ? 'Luna' : 'Meta') + ' alone kept ' + list(files.map((d) => d.filename))] : [];
  });
  const keep = n('both') + n('luna') + n('meta');
  const totals = 'Both kept ' + n('both') + ' · Luna only ' + n('luna') + ' · Meta only ' + n('meta');
  return [totals + '   →   ' + keep + ' keep / ' + n('neither') + ' aside', ...different].join('\n');
}

// Keep just one compact, current entry per group, even as its second reply and join arrive.
export function compact(row) {
  const result = { joined: row.joined ? Object.values(row.joined.buckets).flat().length : 0 };
  for (const r of roles) {
    const s = row[r];
    if (s)
      result[r] = {
        hash: s.receipt?.hash,
        held: s.held,
        adopted: s.adopted,
        attempts: s.adopted ? [] : s.attempts.map(({ responseId, hash, event, micros }) => ({ responseId, hash, event, micros })),
      };
  }
  return result;
}

function duration(sec) {
  const m = Math.ceil(sec / 60);
  return Math.floor(m / 60) + 'h ' + (m % 60) + 'm';
}

export function progress({ rows, status, schedule: q, policy, imageHolds, full }, now) {
  const { level, photos, state } = status;
  const rates = q?.rates ?? {}, seen = new Set();
  const live =
    full && state === 'started' && q?.level === level && now - q.time >= 0 && now - q.time < 300000 && !Object.keys(q.pauses).length;
  let filed = 0, holds = 0, known = 0, spent = 0, future = 0;
  let seconds = 0, timed = live, priced = live, unknown = false;
  const stats = { luna: { n: 0, cost: 0 }, meta: { n: 0, cost: 0 } };
  for (const [key, row] of rows) {
    const here = key.startsWith(level + '-');
    if (here) {
      filed += row.joined;
      if (row.luna?.held || row.meta?.held) holds++;
    }
    for (const r of roles) {
      const s = row[r];
      if (!s || s.adopted) continue;
      const done = !!(s.hash || s.held);
      if (here && done) stats[r].n++;
      for (const a of s.attempts) {
        if (!a.event) continue;
        const id = a.responseId || a.hash;
        if (!id || seen.has(id) || a.event === 'duplicate' || !Number.isSafeInteger(a.micros)) {
          unknown = true;
          continue;
        }
        seen.add(id);
        known += a.micros;
        if (here) {
          spent += a.micros;
          if (done) stats[r].cost += a.micros;
        }
      }
    }
  }
  if (live)
    for (const r of roles) {
      const left = q.backlog[r],
        { n, cost } = stats[r];
      if (!left) continue;
      if (rates[r] > 0) seconds = Math.max(seconds, left / rates[r]);
      else timed = false;
      if (n >= 5) future += (left * cost) / n;
      else priced = false;
    }
  const pct = filed === photos ? '100.00' : Math.min(99.99, (100 * filed) / photos).toFixed(2);
  const eta = timed
    ? duration(seconds) +
      ' left (about ' +
      new Date(q.time + seconds * 1000).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) +
      ')'
    : 'unavailable';
  const snapshot =
    q?.level === level && q.active
      ? ' · ' + (now - q.time >= 300000 ? 'stale ' : '') + 'snapshot  Luna ' + q.active.luna + ' / Meta ' + q.active.meta + ' active'
      : '';
  const measured = usd(spent) + ' metered' + (unknown ? ' (partial)' : '');
  const projection = priced && !unknown ? '~' + usd(spent + future) : 'unavailable';
  const cap = usd(policy.caps.total.micros);
  const review = holds + ' response groups held · ' + imageHolds + ' photos on image hold';
  return [
    'Level ' + level + ' · ' + count(filed) + ' / ' + count(photos) + ' photos paired · ' + pct + '% · ' + clean(state) + snapshot,
    ...(q?.level === level && Object.keys(q.pauses).length ? ['Paused readers · ' + roles.filter((r) => q.pauses[r]).join(', ')] : []),
    'Queue ETA · ' + eta + ' · review excluded · ' + review,
    'Level base cost · ' + measured + ' · forecast ' + projection + ' · run ' + usd(known) + ' metered / ' + cap + ' cap',
  ].join('\n');
}
