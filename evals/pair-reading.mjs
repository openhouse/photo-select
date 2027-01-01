// Read a bounded prefix. Never open a writer, chase the moving tip or call a provider.
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { digest, check } from '../src/core/anthropic.js';
import { joinVotes, roles } from '../src/core/pairedPlan.js';
import { readSafe } from '../src/pair/journal.js';

export async function snapshot(root, tip = readSafe(path.join(root, 'tip.json'))) {
  const doc = readSafe(path.join(root, 'plan.json'));
  const { plan } = doc;
  check(doc.digest === digest(plan) && plan.inv.level === 1 && plan.version === 2, 'Expected a sealed v2 Level 1 plan.');
  const file = path.join(root, 'events.ndjson');
  const stat = fs.lstatSync(file);
  check(stat.isFile() && Number.isSafeInteger(tip.bytes) && tip.bytes > 0 && tip.bytes <= stat.size, 'Bad checkpoint.');
  const rows = new Map();
  let hash = doc.digest, bytes = 0;
  const input = fs.createReadStream(file, { end: tip.bytes - 1 });
  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    bytes += Buffer.byteLength(line) + 1;
    const [key, row, next] = JSON.parse(line);
    check(next === digest([hash, key, row]), 'Broken chain.');
    hash = next;
    if (/^1-/.test(key) || key === 'status') rows.set(key, row);
  }
  check(hash === tip.hash && bytes === tip.bytes, 'Incomplete checkpoint.');
  const status = rows.get('status');
  check(status?.level === 1 && status.groups === plan.groups.length && status.photos === plan.inv.items.length,
    'Use a Level 1 checkpoint without later intake.');
  const byId = new Map(plan.inv.items.map(item => [item.id, item]));
  const complete = [];
  const seen = new Set();
  for (const [key, row] of rows) {
    if (!row.joined) continue;
    const { joined } = row, group = plan.groups[joined.index];
    check(joined.plan === doc.digest && joined.level === 1 && key === '1-' + joined.index && group,
      'Wrong group.');
    const items = group.ids.map(id => byId.get(id));
    for (const item of items) {
      check(item && item.id === digest(item.filename) && !seen.has(item.id), 'Missing or duplicate photograph.');
      seen.add(item.id);
    }
    complete.push({ index: joined.index, frames: frames(items, row) });
  }
  return { groups: complete, photos: status.photos, tip };
}

export function frames(items, row) {
  for (const r of roles) {
    const s = row[r];
    check(s?.receipt?.hash && !s.held && s.decisions?.every(d => typeof d.reason === 'string' && d.reason.trim()) && digest(s.receipt) === digest(row.joined[r]), 'Unverified vote.');
  }
  const bins = joinVotes({ items }, row.luna.decisions, row.meta.decisions);
  check(digest(bins) === digest(row.joined.buckets), 'Votes disagree with seal.');
  return items.map(item => ({
    item, vote: Object.keys(bins).find(k => bins[k].includes(item.id)),
    reasons: roles.map(r => row[r].decisions.find(d => d.filename === item.filename).reason),
  }));
}

// Select one photograph of each kind in the same ten. Independent hashes for draw and display.
export function sample(groups, n = 12) {
  const order = (salt, key) => (a, b) => digest([salt, key(a)]).localeCompare(digest([salt, key(b)]));
  const kinds = ['both', 'luna', 'meta'];
  return groups.filter(g => g.frames.length === 10 && kinds.every(k => g.frames.some(f => f.vote === k)))
    .sort(order('group-v1', g => g.index)).slice(0, n).map(g => ({
      index: g.index,
      frames: kinds.map(k => g.frames.filter(f => f.vote === k).sort(order('pick-v1', f => f.item.id))[0])
        .sort(order('show-v1', f => f.item.id)),
    }));
}

// Count every filing in the edit. Count each recurring image digest once in the comparison.
export function repeats(groups) {
  const files = new Map();
  for (const { index, frames } of groups) frames.forEach((frame, i) => {
    const key = frame.item.hash;
    check(/^[0-9a-f]{64}$/.test(key), 'Missing image digest.');
    if (!files.has(key)) files.set(key, []);
    files.get(key).push({ index, position: i + 1, frame });
  });
  return [...files.values()].filter(rows => new Set(rows.map(r => r.index)).size > 1)
    .map(rows => ({
      rows,
      votes: new Set(rows.map(r => r.frame.vote)),
      sameLabels: new Set(rows.map(r => digest(r.frame.item.people))).size === 1,
    }));
}

export function report(groups) {
  const counts = { both: 0, luna: 0, meta: 0, neither: 0 };
  const tags = { present: { both: 0, n: 0 }, absent: { both: 0, n: 0 } };
  const positions = Array.from({ length: 10 }, () => ({ both: 0, n: 0 }));
  const language = { ...counts };
  const words = [
    /\b(?:connection|link|context|tie|relevance)\b/i,
    /\b(?:blur\w*|dark\w*|obscur\w*|soft\w*|focus\w*)\b/i,
  ];
  for (const k of Object.keys(counts)) language[k] = { lunaContext: 0, metaVisibility: 0 };
  for (const { frames } of groups) frames.forEach(({ vote, item, reasons }, i) => {
    counts[vote]++;
    const tag = tags[item.people.length ? 'present' : 'absent'];
    tag.n++;
    tag.both += Number(vote === 'both');
    if (frames.length === 10) {
      positions[i].n++;
      positions[i].both += Number(vote === 'both');
    }
    if (words[0].test(reasons[0])) language[vote].lunaContext++;
    if (words[1].test(reasons[1])) language[vote].metaVisibility++;
  });
  const keep = counts.both + counts.luna + counts.meta;
  const repeated = repeats(groups);
  const changed = repeated.filter(r => r.votes.size > 1);
  const repeatAudit = {
    distinct: repeated.length,
    changed: changed.length,
    crossed: changed.filter(r => r.votes.has('neither')).length,
    allFour: changed.filter(r => r.votes.size === 4).length,
    sameLabels: repeated.filter(r => r.sameLabels).length,
    changedWithSameLabels: changed.filter(r => r.sameLabels).length,
  };
  return { groups: groups.length, ...counts, keep, filed: keep + counts.neither, tags, positions, language, repeatAudit };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { groups, photos, tip } = await snapshot(process.argv[2], process.argv[3] ? readSafe(process.argv[3]) : undefined);
  console.log(JSON.stringify({ ...report(groups), photos, tip }));
}
