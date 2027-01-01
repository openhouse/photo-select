// Read-only companion for RFC 0026. No writer lock, credentials or provider requests.
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { digest, check } from '../core/anthropic.js';
import { joinVotes, makeGroups } from '../core/pairedPlan.js';
import { resolveImageHold } from '../pair/imageHolds.js';
import { readSafe } from '../pair/journal.js';

const ids = items => items.map(x => x.id);
const isHash = value => /^[a-f0-9]{64}$/.test(value);
function directory(dir) {
  const st = fs.lstatSync(dir);
  check(st.isDirectory() && st.uid === process.getuid() && !(st.mode & 0o077), 'Unsafe paired directory.');
  return dir;
}

function readCut(root, plan, id, level, parent, map) {
  const previous = parent?.seal ?? null;
  check(!parent || previous, 'Unsealed parent.');
  const input = parent ? parent.groups.flatMap(g => g.keep) : plan.inv.items;
  const groups = parent ? makeGroups(input, plan.policy, level) : plan.groups;
  const remaining = new Set(ids(input));
  const order = groups.map(({ids, roster}) => {
    check(ids.length && ids.length <= 10 && ids.every(key => remaining.delete(key)), 'Invalid order membership.');
    return { ids, roster };
  });
  check(!remaining.size, 'Missing order members.');
  const dir = directory(path.join(root, 'level-' + String(level).padStart(3, '0')));
  const orderFile = path.join(dir, 'order.json');
  const expected = digest({ id, level, previous, groups: order });
  check(digest(readSafe(orderFile)) === expected, 'Different order or parent.');
  const votes = new Map(), waiting = new Map();
  const view = { level, input, groups: [], seal: null };
  function receive(index, row) {
    check(groups[index] && !votes.has(index) && !waiting.has(index), 'Extra or changed paired vote.');
    if (!row.joined) return;
    const {luna, meta, joined} = row;
    for (const s of [luna, meta]) {
      check(!s.held && isHash(s.receipt?.hash) && isHash(s.receipt.rawHash) &&
        isHash(s.receipt.requestHash), 'Incomplete paired vote.');
    }
    const items = groups[index].ids.map(key => map.get(key));
    const buckets = joinVotes({items}, luna.decisions, meta.decisions);
    const hash = digest({plan:id, level, index, buckets, luna:luna.receipt, meta:meta.receipt});
    check(hash === digest(joined), 'Mismatched vote.');
    waiting.set(index, { hash, buckets });
  }

  // The writer commits the event just before publishing its immutable vote file.
  // Retry only the local read, including when the journal tip has not advanced.
  function snapshot() {
    if (view.seal) return view;
    let changed = false;
    for (const [index, {hash,buckets}] of waiting) {
      const file = path.join(directory(path.join(dir, 'votes')), index+'.json');
      if (!fs.existsSync(file)) continue;
      check(digest(readSafe(file)) === hash, 'Changed vote file.');
      const {both,luna,meta,neither} = buckets;
      votes.set(index, {hash, group:{index, keep:[...both,...luna,...meta].map(k=>map.get(k)), aside:neither.map(k=>map.get(k))}});
      waiting.delete(index);
      changed = true;
    }
    if (changed) view.groups = [...votes.values()].map(v=>v.group).sort((a,b)=>a.index-b.index);
    const seal = path.join(dir,'seal.json');
    if (votes.size === groups.length && fs.existsSync(seal)) {
      check(digest(readSafe(orderFile)) === expected, 'Order changed before seal.');
      const {digest: luna, ...proof} = readSafe(path.join(dir,'luna.json'));
      check(digest(proof) === luna && proof.level === level && proof.photos === input.length &&
        digest(proof.groups.map(g=>g.ids)) === digest(order.map(g=>g.ids)), 'Invalid Luna seal.');
      const hashes = view.groups.map(({ index }) => {
        const hash = votes.get(index).hash;
        check(digest(readSafe(path.join(dir, 'votes', index+'.json'))) === hash, 'Vote changed before seal.');
        return hash;
      });
      const keep = view.groups.flatMap(g=>ids(g.keep)), aside = view.groups.flatMap(g=>ids(g.aside));
      const record = { plan:id, previous, level, keep, aside, votes:hashes, luna };
      const {digest: hash,...saved} = readSafe(seal);
      check(digest(record) === hash && digest(saved) === hash, 'Unverified level seal.');
      view.seal = hash;
    }
    return view;
  }
  return {receive,snapshot};
}

export function openReader(workspace) {
  const root = directory(path.resolve(workspace));
  check(fs.realpathSync(root) === root, 'Alias in paired workspace.');
  const {plan,digest:id} = readSafe(path.join(root,'plan.json'));
  check(plan.root === root && digest(plan) === id, 'Changed plan.');
  const {items,level:first} = plan.inv;
  const map = new Map(items.map(x=>[x.id,x]));
  check(map.size === items.length && new Set(items.map(x=>x.filename)).size === items.length,
    'Repeated source identity.');
  const log = path.join(root,'events.ndjson'), cuts = new Map(), holds = new Map();
  let review;
  let state = 'waiting', hash = id, bytes = 0, identity, failed = false;
  async function read() {
    check(!failed, 'Reopen the reader after a failed or concurrent read.');
    failed = true;
    const tip = readSafe(path.join(root,'tip.json')), st = fs.lstatSync(log);
    identity ??= st.ino;
    check(st.ino === identity && st.isFile() && st.nlink === 1 && st.uid === process.getuid() &&
      !(st.mode & 0o077) && Number.isSafeInteger(tip.bytes) && tip.bytes >= bytes && tip.bytes <= st.size,
      'Journal changed.');
    if (tip.bytes > bytes) {
      const input = fs.createReadStream(log, { start:bytes, end:tip.bytes-1, flags:fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW });
      try {
        for await (const line of createInterface({input,crlfDelay:Infinity})) {
          const [key,row,h] = JSON.parse(line);
          check(digest([hash,key,row]) === h, 'Broken journal chain.');
          bytes += Buffer.byteLength(line)+1;
          hash = h;
          if (key === 'status') {
            const n = row.level;
            if (!cuts.has(n)) {
              check(n === first + cuts.size, 'Skipped a level.');
              cuts.set(n, readCut(root,plan,id,n,cuts.get(n-1)?.snapshot(),map));
            }
            state = row.state;
          } else if (/^(decode-part|group-check)-/.test(key)) {
            for (const entry of row.rows) if (entry.hold) holds.set(entry.index, entry.hold);
          } else if (key === 'recovery-upgrade' && row.reviewCopy) {
            review = resolveImageHold(root, id, row, holds);
            check(map.get(review.id)?.hash === review.originalHash &&
              digest(plan.groups[review.index].ids) === digest(review.ids), 'Changed review group.');
          } else if (/^\d+-\d+$/.test(key)) {
            const [level,index] = key.split('-').map(Number);
            check(cuts.has(level), 'Group precedes level.');
            check(level !== first || !holds.has(index), 'Paid decision for a held image group.');
            if (level === first && index === review?.index) {
              for (const [k, lane] of [row.luna, row.meta].entries()) {
                if (lane?.wire) check(lane.wire.requestHash === review.hashes[k], 'Changed review request.');
                if (lane?.receipt) check(lane.receipt.requestHash === review.hashes[k], 'Changed review receipt.');
              }
            }
            cuts.get(level).receive(index,row);
          }
        }
      } finally { input.destroy(); }
    }
    check(hash === tip.hash && bytes === tip.bytes, 'Uncommitted journal tip.');
    const levels = [...cuts.values()].map(c=>({ ...c.snapshot() }));
    failed = false;
    return {tip,state,levels};
  }
  return {plan,id,read};
}
