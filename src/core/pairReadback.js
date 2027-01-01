// All names and dialogue are private, simulated contributions. Nothing here dispatches a request.
import { stripVTControlCharacters } from 'node:util';
import { check, digest } from './anthropic.js';
import { credentialLike } from './githubBridge.js';
import { readReceipt } from './pairReceipt.js';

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
  const { minutes, decisions, costMicros, dialogueReview, warning, speakerMatches = [] } = readReceipt(wire, raw, receipt);
  check(costMicros === a.micros && digest(decisions) === digest(s.decisions), 'Changed votes.');
  const profile = policy.profile[role],
    base = policy.curators;
  const additions = base.every((n, i) => wire.roster[i] === n) ? wire.roster.slice(base.length) : null;
  const matches = new Set(speakerMatches.map(({ turn, index }) =>
    clean(minutes[turn].speaker) + ' → ' + clean(wire.roster[index])));
  const credits = (additions ?? []).map((n, i) => {
    const turns = minutes.filter((m) => m.speaker === n).length;
    const resolved = speakerMatches.filter(({ index }) => index === base.length + i).length;
    const extra = resolved ? ', ' + resolved + ' resolved ' + (resolved === 1 ? 'turn' : 'turns') : '';
    const matched = wire.files.filter((f) => tags.get(f)?.includes(n)).length;
    const photos = policy.renderer?.identity === 'passthrough' && matched >= 2 ? matched + ' photos, ' : '';
    return clean(n) + ' (' + photos + turns + ' exact ' + (turns === 1 ? 'turn' : 'turns') + extra + ')';
  });
  const lines = [
    highlight((role === 'luna' ? 'Luna' : 'Meta') + ' ' + clean(profile.effort) + ' · ' + clean(profile.model), color) +
      ' · ' +
      (s.adopted ? 'reused reading' : s.routineFor && s.attempts.length >= 2 ? 'verified on retry' : 'verified') +
      ' · fictional voices',
    additions
      ? 'Additional curators from people tags · ' + (credits.join(' · ') || 'none')
      : 'Recorded roster · ' + list(wire.roster) + ' · additions uncertain',
    ...(warning ? ['Recovered photographic decisions · ' + warning + ' · review original dialogue'] : []),
    ...(dialogueReview ? ['Historical speaker labels differ from the roster.'] : []),
    ...(matches.size ? ['Resolved speaker labels · ' + [...matches].join(' · ')] : []),
    ...(wire.labels ? ['Photo labels · ' + wire.labels.entries.map(([label], i) =>
      label + ' → ' + clean(wire.files[i])).join(' · ')] : []),
    '— Discussion —',
    ...minutes.map((m) => '  • ' + highlight(clean(m.speaker || '[unattributed]'), color) + ': ' + clean(m.text || '[missing text]')),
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
        left: s.left ?? 0,
        ...(s.reserve && { reserve: s.reserve }),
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

export function readerPhase(q, role) {
  const phase = q?.recovery?.[role]?.phase;
  return phase === 'cooldown' && q.active?.[role] > 0 ? 'draining' : phase;
}

// These transitions contain no raw keys, people, prompts or provider errors.
export function cacheLine(step) {
  const reader = step.role === 'luna' ? 'Luna' : 'Meta';
  const label = 'Level '+step.level+' · '+reader+' · ';
  const group = step.group ? 'group '+step.group+' · ' : '';
  const ratio = Number.isFinite(step.ratio) ? (Math.floor(step.ratio*10000)/100)+'%' : 'unknown';
  switch (step.phase) {
    case 'drain': return label+group+'cache recovery · '+clean(step.reason)+' · '+ratio+' · draining';
    case 'wait': return label+'cache recovery '+(step.used+1)+' of 3 · next check '+new Date(step.until).toLocaleTimeString();
    case 'seed': return label+group+(step.seed?'reading cache seed':'ready for one cache seed');
    case 'probe': return label+group+(step.probe?'checking reuse':'seed coverage '+ratio+' · one probe next');
    case 'resume': return label+group+'cache reuse '+ratio+' · resuming gradually';
    case 'hold': return label+'cache hold · '+clean(step.reason)+' · last measurement '+ratio+' · inspect pair status';
    case 'done': return label+'no unread groups eligible for another cache check';
    default: return '';
  }
}

export function progress({ rows, status, schedule: q, policy, imageHolds, full, settlements }, now) {
  const { level, photos, state } = status;
  const rates = q?.rates ?? {}, seen = new Set();
  const started = state === 'started' && q?.level === level;
  const current = started && !q.draining && now >= q.time && now - q.time < 300000;
  const cache = q?.level===level && q.cache?.luna;
  const checking = cache && !['normal','resume','done'].includes(cache.phase);
  const live = full && current && !checking && !Object.keys(q.pauses).length;
  const recovery = [];
  if (started && q.draining) recovery.push('Stopping · ' + clean(String(q.draining)) + ' · draining active work');
  if (q?.level === level && q.recovery) for (const r of roles) {
    const step = q.recovery[r];
    const name = r === 'luna' ? 'Luna' : 'Meta';
    if (step?.phase === 'stopped') recovery.push(name + ' recovery stopped');
    else if (current && readerPhase(q, r) === 'draining')
      recovery.push(name + ' draining ' + q.active[r] + ' active ' + (q.active[r] === 1 ? 'group' : 'groups'));
    else if (current && step?.phase === 'probe') recovery.push(name + ' checking service');
    else if (current && step?.phase === 'cooldown' && Number.isSafeInteger(step.until)) {
      const seconds = Math.ceil((step.until - now) / 1000);
      if (step.flexSince != null) recovery.push('Flex capacity · earliest check ' + new Date(step.until).toLocaleTimeString());
      recovery.push(name + (seconds > 0 ? ' cooling down · check in ' + seconds + 's' : ' cooldown elapsed · awaiting update'));
    }
  }
  const automatic = status.levelRecovery === 'auto';
  let reserved = 0, pending = 0, commitments = 0;
  const reasons = new Map();
  if (automatic && current && q.nextWake > now)
    recovery.push('Next retry check in ' + Math.ceil((q.nextWake - now) / 1000) + 's');
  let filed = 0, holds = 0, known = 0, spent = 0, future = 0;
  let seconds = 0, timed = live, priced = live, unknown = false;
  const stats = { luna: { n: 0, cost: 0 }, meta: { n: 0, cost: 0 } };
  for (const [key, row] of rows) {
    const here = key.startsWith(level + '-');
    if (here) {
      filed += row.joined;
      if (row.luna?.held || row.meta?.held) holds++;
      if (automatic) for (const issue of new Set(roles.map(r => row[r]?.held).filter(Boolean)))
        reasons.set(issue, (reasons.get(issue) ?? 0) + 1);
    }
    for (const r of roles) {
      const s = row[r];
      if (!s || s.adopted) continue;
      const done = !!(s.hash || s.held);
      if (cache) commitments += (s.left ?? 0) * (s.reserve ?? 0);
      if (here && done) stats[r].n++;
      for (const attempt of s.attempts) {
        if (cache && !Number.isSafeInteger(attempt.micros) && !Number.isSafeInteger(settlements?.get(attempt.hash)))
          commitments += s.reserve ?? 0;
        if (!attempt.event) continue;
        const actual = automatic && settlements?.get(attempt.hash);
        const a = Number.isSafeInteger(actual) ? { ...attempt, micros:actual } : attempt;
        if (automatic && !Number.isSafeInteger(a.micros)) {
          pending++;
          reserved += s.reserve ?? 0;
        }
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
      ? ' · ' + (now - q.time >= 300000 ? 'stale ' : '') + 'snapshot  Luna ' + q.active.luna + ' / Meta ' + q.active.meta + ' active' +
        (q.sending && q.sharedWorkers
          ? ' · in flight  Luna ' + q.sending.luna + ' / Meta ' + q.sending.meta + ' · ' + q.sharedWorkers + ' shared slots'
          : '')
      : '';
  const perf=q?.level===level&&q.performance;
  const measured = usd(spent) + ' metered' + (unknown ? ' (partial)' : '');
  const projection = priced && !unknown ? '~' + usd(spent + future) : 'unavailable';
  const cap = usd(policy.caps.total.micros);
  const review = holds + ' response groups held · ' + imageHolds + ' photos on image hold';
  return [
    'Level ' + level + ' · ' + count(filed) + ' / ' + count(photos) + ' photos paired · ' + pct + '% · ' + clean(state) + snapshot,
    ...(perf?.hardware ? ['Images '+perf.hardware.activeImages+'/'+perf.hardware.images+
      ' · '+perf.hardware.profile+' · '+Math.round(perf.hardware.capacity/1048576)+' MiB budget · '+
      perf.hardware.hits+' JPEG hits / '+perf.hardware.misses+' misses · '+perf.hardware.denied+' waits']:[]),
    ...(perf?['Preparation '+perf.active+'/'+perf.limit+' · '+perf.ready+' ready · '+(perf.retained/1048576).toFixed(1)+' MiB · '+perf.photosPerHour+' photos/hour',
      'Luna '+perf.health.luna+' · Meta '+perf.health.meta+' · local admission wait '+Math.round(perf.starvedMs/1000)+'s · '+(perf.constraint??'collecting evidence')]:[]),
    ...(q?.level === level && Object.keys(q.pauses).length ? ['Paused readers · ' + roles.filter((r) => q.pauses[r]).join(', ')] : []),
    ...(q?.level === level && q.pauses?.meta === 'deferred' ? [
      'Meta deferred · Luna has ' + count(q.backlog.luna) + (q.backlog.luna === 1 ? ' group' : ' groups') +
      ' left · after funding, resume without --defer-meta',
    ] : []),
    ...(automatic && pending ? [
      (state === 'complete' ? 'Selection complete, billing pending' : 'Billing pending') +
      ' · ' + count(pending) + ' attempts · ' + usd(reserved) + ' reserved'
    ] : []),
    ...(reasons.size ? ['Review held groups · ' + [...reasons].map(([why, n]) =>
      clean(String(why)) + ' ' + n).join(' · ') + ' · inspect pair status'] : []),
    ...(cache ? ['Cache recovery · Luna '+cache.phase+' · '+cache.used+'/3 attempts used · '+
      count(cache.left)+' unread · permitted Luna '+q.limits.luna+' / Meta '+q.limits.meta+
      (cache.reason?' · '+clean(cache.reason):'')+
      (cache.until?' · next check '+new Date(cache.until).toLocaleTimeString():'')+
      (Number.isFinite(cache.ratio)?' · last '+(Math.floor(cache.ratio*10000)/100)+'%':''),
      'Exposure · '+usd(commitments)+' pending reservations'+(cache.nextMicros?
        ' · next cache check at most $'+(cache.nextMicros/1e6).toFixed(6):'')] : []),
    ...(recovery.length ? [recovery.join('  /  ')] : []),
    'Queue ETA · ' + eta + ' · review excluded · ' + review,
    'Level base cost · ' + measured + ' · forecast ' + projection + ' · run ' + usd(known) + ' metered / ' + cap + ' cap',
  ].join('\n');
}
