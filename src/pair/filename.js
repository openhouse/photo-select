import fs from 'node:fs';
import path from 'node:path';
import { check, digest } from '../core/anthropic.js';
import { readReceipt, recoverUUID } from '../core/pairReceipt.js';
import { readSafe } from './journal.js';

// The approval is a single replacement hash or the digest of the exact
// sorted set of invalid replacements under the earlier paid grant. No
// subsequent hold or replacement request is included on a later restart.
export function filenameRows(j, revision) {
  const { filenameAttempt, attempts } = revision;
  const found = [...j.rows].filter(([k, v]) => /^1-\d+$/.test(k) &&
    v.luna?.attempts?.[1]?.event === 'invalid' && attempts.includes(v.luna.attempts[0].hash));
  const single = found.filter(([,v]) => v.luna.attempts[1].hash === filenameAttempt);
  if (single.length === 1) return single;
  const hashes = found.map(([,v]) => v.luna.attempts[1].hash).sort();
  check(hashes.length > 1 && new Set(hashes).size === hashes.length &&
    digest(hashes) === filenameAttempt, 'Expected the exact set of failed replacements.');
  return found;
}

// Check every ballot before filing any. Replaying a partial application
// compares each saved vote, preserving existing responses and reservations.
export function restoreFilename(doc, j, revision, apply) {
  check(doc.digest === revision.plan && /^[a-f0-9]{64}$/.test(revision.filenameAttempt) &&
    (!apply || (j.get('filename-upgrade') && digest(j.get('filename-upgrade')) === digest(revision))),
    'Missing filename recovery approval.');
  const candidates = filenameRows(j,revision).map(([key,row]) => ballot(doc, revision, key, row));
  if (!apply) return;
  const before = digest(j.used);
  for (const item of candidates) if (item) j.set(item.key, item.value);
  check(digest(j.used) === before, 'Unexpected filename recovery cost.');
}

function ballot({plan,digest:id}, {attempts}, key, row) {
  const g = plan.groups[Number(key.slice(2))];
  const s = row.luna, peer = row.meta;
  check(g && !g.imageHold && s.attempts.length === 2 && !s.adopted && s.left === 0 &&
    s.replacementFor === s.attempts[0].hash && attempts.includes(s.replacementFor) &&
    peer?.receipt && !peer.held && peer.attempts.length === 1 && !peer.adopted &&
    (s.receipt ? !s.held : s.held === 'invalid' && !s.decisions && !row.joined),
    'Changed filename hold or peer.');

  const read = (role, i) => {
    const lane = row[role], w = lane.wire, a = lane.attempts[i];
    check(w.role === role && !w.nativeReceipt && digest(w.files.map(digest)) === digest(g.ids) &&
      digest(w.filenameHashes) === digest(g.ids) && digest(w.roster) === digest(g.roster) &&
      (!g.hashes || g.hashes[role === 'luna' ? 0 : 1] === w.requestHash) &&
      a.hash === digest([id, key, role, w.requestHash, i]) && !a.repair && a.micros > 0 &&
      a.event === (role === 'luna' ? 'invalid' : 'verified'), 'Unbound filename recovery.');
    const data = readSafe(path.join(plan.root, 'level-001', 'replies', a.hash + '.json'));
    check(digest(data) === a.rawHash && digest([role, data.id]) === a.responseId,
      'Changed filename response.');
    return data;
  };
  const other = peer.attempts[0];
  const vote = readReceipt(peer.wire, read('meta', 0), peer.receipt);
  check(peer.receipt.hash === other.hash && peer.receipt.rawHash === other.rawHash &&
    peer.receipt.requestHash === peer.wire.requestHash && vote.costMicros === other.micros &&
    digest(vote.decisions) === digest(peer.decisions), 'Changed peer vote.');
  const [first,a] = s.attempts;
  const retry = recoverUUID(s.wire,read('luna',1));
  check(retry && retry.costMicros === a.micros, 'Ineligible filename replacement.');
  const filename = retry.restoredFilename;
  const decision = reply => reply.decisions.find(x=>x.filename===filename)?.decision;
  if (first.event === 'invalid') {
    const original = recoverUUID(s.wire,read('luna',0));
    check(original && original.costMicros === first.micros && first.responseId !== a.responseId &&
      original.restoredFilename === filename && decision(original) && decision(original) === decision(retry),
      'Conflicting filename evidence.');
  } else {
    check(['uncertain','HTTP_504'].includes(first.event) && !first.rawHash && !first.responseId &&
      !first.micros && first.hash === digest([id,key,'luna',s.wire.requestHash,0]) &&
      !fs.lstatSync(path.join(plan.root,'level-001','replies',first.hash+'.json'),{throwIfNoEntry:false}) &&
      /Z-(IMG_|DSCF)\d{4}\.jpg$/.test(filename),'Unexpected prior reply or filename.');
  }
  const imageId = /_(\d{11})_o_\d{11}_o\.jpg$/.exec(filename)?.[1];
  const uuid = /Z-([0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12})-/.exec(filename)?.[1];
  const match = x => imageId ? x.filename.includes(imageId) : uuid ? x.filename.toUpperCase().includes(uuid)
    : x.filename.replace(/(T\d{12})000Z-/,'$1Z-').toLowerCase() === filename.toLowerCase();
  const matches = plan.inv.items.filter(match);
  const item = matches.find(x=>x.filename===filename);
  check(item && item.id===digest(filename) && g.ids.includes(item.id) &&
    (matches.length===1 || (imageId && matches.length===2 && /^[0-9a-f]{64}$/.test(item.hash) &&
      matches.some(x=> x.filename===filename.slice(0,-4)+' (1).jpg' && x.id===digest(x.filename) &&
        x.hash===item.hash && !g.ids.includes(x.id)))), 'Ambiguous replacement file.');

  const receipt = { hash:a.hash, rawHash:a.rawHash,
    requestHash:s.wire.requestHash, recovery:retry.warning };
  if (s.receipt) {
    check(digest(receipt)===digest(s.receipt) && digest(retry.decisions)===digest(s.decisions),
      'Changed restored vote.');
    return;
  }
  const luna = { ...s, receipt, decisions:retry.decisions };
  delete luna.held;
  return {key,value:{...row,luna}};
}

// A previous missing debit still requires independent billing evidence.
// This checks only whether the replacement itself has a replayable receipt.
export function verifiedFilenameReplacement(j, {key,role,attempt}) {
  const revision = j.get('filename-upgrade');
  if (!revision || role !== 'luna') return false;
  const entry = filenameRows(j,revision).find(([k]) => k === key);
  if (!entry) return false;
  const s = entry[1].luna, a = s.attempts[1];
  if (s.held || s.replacementFor !== attempt || s.attempts[0].hash !== attempt ||
      !s.receipt?.recovery || !/^[a-f0-9]{64}$/.test(a.hash) || s.receipt.hash !== a.hash ||
      s.receipt.requestHash !== s.wire.requestHash || s.receipt.rawHash !== a.rawHash) return false;
  const raw = readSafe(path.join(path.dirname(j.file),'level-001','replies',a.hash+'.json'));
  if (digest(raw) !== a.rawHash || digest([role,raw.id]) !== a.responseId) return false;
  const v = recoverUUID(s.wire,raw);
  return !!v && v.warning === s.receipt.recovery && v.costMicros === a.micros &&
    digest(v.decisions) === digest(s.decisions);
}
