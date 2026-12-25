// An explicit successor for one unsent group. Keep the image ID, the archival
// bytes, the curator roster and both original checkpoints intact.
import fs from 'node:fs';
import path from 'node:path';
import { check, digest } from '../core/anthropic.js';
import { readSafe } from './journal.js';

const isHash = h => typeof h === 'string' && /^[a-f0-9]{64}$/.test(h);
const asset = (root, hash) => path.join(root, 'review-' + hash + '.jpg');

export function readReviewCopy(root, planId, hash) {
  check(isHash(hash), 'Expected the exact review copy manifest.');
  const m = readSafe(path.join(root, 'review-' + hash + '.json'));
  check(digest(m) === hash && m.plan === planId && isHash(planId) &&
    Number.isSafeInteger(m.index) && m.index >= 0 &&
    Array.isArray(m.ids) && m.ids.every(isHash) && new Set(m.ids).size === m.ids.length &&
    m.ids.includes(m.id) && isHash(m.originalHash) && isHash(m.hash) && m.originalHash !== m.hash &&
    isHash(m.preparedHash) && Number.isSafeInteger(m.preparedBytes) && m.preparedBytes > 0 &&
    Array.isArray(m.hashes) && m.hashes.length === 2 && m.hashes.every(isHash) &&
    m.hashes[0] !== m.hashes[1], 'Unbound review copy.');
  const fd = fs.openSync(asset(root,m.hash),fs.constants.O_RDONLY|fs.constants.O_NONBLOCK|fs.constants.O_NOFOLLOW);
  try {
    const st = fs.fstatSync(fd);
    check(st.isFile() && st.uid === process.getuid() && st.nlink === 1 && !(st.mode & 0o077) &&
      digest(fs.readFileSync(fd)) === m.hash, 'Review copy changed.');
  } finally { fs.closeSync(fd); }
  return m;
}

export function restoreReviewCopy(doc, j, hash) {
  const p = doc.plan;
  const m = readReviewCopy(p.root, doc.digest, hash);
  const g = p.groups[m.index], hold = g?.imageHold;
  const x = p.inv.items.find(item => item.id === m.id);
  check(p.inv.level === 1 && !p.pilot.includes(m.index) && g?.legacy === 'fresh' &&
    !g.proof && !g.pending && g.hashes === null && hold?.group === m.index + 1 &&
    digest(g.ids) === digest(m.ids) && digest(hold.ids) === digest(m.ids) &&
    hold.errors.length === 1 && hold.errors[0].id === m.id &&
    x?.hash === m.originalHash && digest(x.filename) === x.id && !x.preparedHash &&
    !j.get('group-check-' + m.index), 'Review copy requires one frozen failed image.');
  const prior = j.get('1-' + m.index);
  if (prior) {
    check(j.get('recovery-upgrade')?.reviewCopy === hash &&
      ['luna','meta'].every((r,i) => prior[r] &&
        (!prior[r].attempts.length || prior[r].wire?.requestHash === m.hashes[i])),
      'Existing group differs from the approved rendition.');
  }
  x.reviewCopy = { hash: m.hash, path: asset(p.root,m.hash) };
  x.preparedHash = m.preparedHash;
  x.preparedBytes = m.preparedBytes;
  g.hashes = m.hashes;
  g.reviewCopy = hash;
  delete g.imageHold;
}
