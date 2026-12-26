// Local, post-pilot, Level 1 only. Preserve the original indices on both lanes.
// The journal binds the exact verifier and checkpoint data to the original plan.
import path from 'node:path';
import { resolveImageHold } from './imageHolds.js';
import { check, digest } from '../core/anthropic.js';
import { bounded } from './inputs.js';
import { positive, runtimeDigest } from './plan.js';

export function scanBinding(doc, j, cmd, o) {
  const prior = j.get('decode-scan'), p = doc.plan;
  if (prior) check(prior.plan === doc.digest, 'Verification belongs to a different plan.');
  if (cmd !== 'verify') return j.get('verification')?.scan ?? prior;
  check(!o['per-group'] || o['isolate-decode-errors'], 'Use --isolate-decode-errors for per-group verification.');
  if (!o['isolate-decode-errors']) {
    check(!prior && !o['upgrade-plan'] && !o['first-group'], 'Use verify --isolate-decode-errors to resume this scan.');
    return;
  }
  if (o['first-group']) positive(o['first-group'], p.groups.length);
  const scan = { plan: doc.digest, from: p.runtime, to: runtimeDigest() };
  check(p.policy.pilotFirst && j.get('status')?.state === 'pilot-complete' &&
    !j.get('verification') && !j.get('acceptance') && !j.get('launch') &&
    [...j.rows.keys()].every(k => !/^\d+-/.test(k) || p.pilot.some(i => k === '1-' + i)),
    'Only a completed, unpromoted staged pilot can start local isolation.');
  // Only the reviewed pre-dispatch scanner may transfer its partial work.
  if (prior && digest(prior) !== digest(scan)) {
    check(o['per-group'] && o['upgrade-plan'] === doc.digest && prior.from === p.runtime &&
      prior.to === '92ef0bac660358d32e1ae7291e710bd5a61de5adcbc9968d36d4b59b388607fe',
      'Changed verification runtime.');
    scan.predecessor = digest(prior);
  }
  if (scan.from !== scan.to) check(p.pilot.length === 3, 'Unrecognized predecessor pilot.');
  if (o['upgrade-plan'] || (!prior && scan.from !== scan.to))
    check(o['upgrade-plan'] === doc.digest, 'Verify the predecessor and use --upgrade-plan with the original plan digest.');
  return scan;
}

export function scanSummary(j, photos) {
  const holds = new Map();
  let checkedGroups = 0, checkedPhotos = 0;
  for (const [k, v] of j.rows) if (k.startsWith('decode-part-') || k.startsWith('group-check-')) {
    checkedGroups += v.rows.length;
    for (const row of v.rows) {
      checkedPhotos += row.images.length;
      if (row.hold) holds.set(row.index, row.hold);
    }
  }
  const revision = j.get('recovery-upgrade');
  if (revision?.reviewCopy)
    resolveImageHold(path.dirname(j.file), j.get('decode-scan')?.plan, revision, holds);
  const imageHolds = [...holds.values()];
  const heldPhotos = imageHolds.reduce((n, h) => n + h.ids.length, 0);
  return { checkedGroups, imageHolds, heldGroups: imageHolds.length, heldPhotos,
    ...(j.get('verification')?.mode === 'per-group' && {
      verificationMode: 'per-group', pendingPhotos: photos - checkedPhotos,
      pendingGroups: j.get('verification').groups - checkedGroups }),
    ...(j.get('verification') && { eligiblePhotos: photos - heldPhotos }) };
}

export async function scanGroups(doc, j, env, first, scan, map, verify, perGroup = false) {
  const { groups } = doc.plan, hashes = Array(groups.length), holds = [];
  let checked = 0;
  function apply(rows) {
    for (const { index, pair, images, hold } of rows) {
      const g = groups[index];
      check(g && hashes[index] === undefined && images.length === g.ids.length &&
        (hold ? pair === null && !g.hashes && !g.candidate && digest(hold.ids) === digest(g.ids)
          : pair?.length === 2), 'Invalid verification checkpoint.');
      for (const [k, id] of g.ids.entries()) {
        const item = map.get(id), image = images[k];
        if (image) [item.preparedHash, item.preparedBytes] = image;
        else check(hold?.errors.some(e => e.id === id), 'Missing image verification.');
      }
      hashes[index] = pair;
      if (hold) holds.push(hold);
      checked++;
    }
  }
  for (const [key, v] of j.rows) if (key.startsWith('decode-part-')) apply(v.rows);
  const report = () => env.progress?.({ checkedGroups: checked, total: groups.length, heldGroups: holds.length });
  if (checked) report();
  const pending = Array.from(groups.keys()).filter(i => hashes[i] === undefined);
  const priority = first && pending.indexOf(Number(first) - 1);
  async function part(indices) {
    const rows = [];
    await bounded(indices, 3, env.signal, null, async (index, k) => {
      const g = groups[index], errors = [];
      const pair = await verify(index, g.hashes || g.candidate ? undefined : errors);
      const images = g.ids.map(id => {
        const x = map.get(id);
        return x.preparedHash ? [x.preparedHash, x.preparedBytes] : null;
      });
      rows[k] = { index, pair, images, ...(errors.length && { hold: { group: index + 1, ids: g.ids, errors } }) };
    });
    if (!j.get('decode-scan')) j.set('decode-scan', scan);
    j.set('decode-part-' + checked, { rows });
    apply(rows);
    report();
  }
  if (first && priority >= 0) await part(pending.splice(priority, 1));
  if (perGroup) {
    const pilots = doc.plan.pilot.filter(i => hashes[i] === undefined);
    if (pilots.length) await part(pilots);
    for (const i of doc.plan.pilot) check(digest(hashes[i]) === digest(groups[i].hashes), 'Changed pilot checkpoint.');
    return { hashes: Array.from(hashes, h => h ?? null), holds, scan, mode: 'per-group' };
  }
  for (let i = 0; i < pending.length; i += 12) await part(pending.slice(i, i + 12));
  check(checked === groups.length, 'Incomplete verification.');
  return { hashes, holds: holds.sort((a, b) => a.group - b.group), scan };
}
