// Replay an accepted interpretation against its original bytes. An ordinary
// receipt never opts in to weaker dialogue checks on replay.
import { ballotWire, restoreLabels } from './pairLabels.js';
import { check, digest, normalize } from './anthropic.js';
import { PAIR_PROFILE, readEnvelope, readWire } from './pairWire.js';
import { credentialLike } from './githubBridge.js';
import { consistentCompletion, unambiguousPanel, damagedLabel, recoverUUID, salvage, PADDING_WARNING, SECOND_ID_WARNING, UUID_WARNING } from './pairSalvage.js';
export { recoverUUID };

export function recoveredReply(wire, raw) {
  const result = restoreLabels(wire, salvage(ballotWire(wire), raw));
  if (!result) return null;
  const { decisions, minutes, warning, meter } = result;
  return { ...meter, decisions, minutes, warning };
}

export function readReceipt(wire, raw, receipt) {
  if (receipt.reviewed) {
    check(receipt.local && receipt.rawHash === digest(raw) && receipt.requestHash === wire.requestHash,
      'Changed reviewed evidence.');
    const answer = reviewedMeta(wire, raw);
    check(answer.warning === receipt.recovery, 'Changed local recovery.');
    return answer;
  }
  if (!Object.hasOwn(receipt, 'recovery')) {
    const vote = readWire(ballotWire(wire), raw);
    if ((wire.labels || wire.canonicalFilenames) && !unambiguousPanel(wire, raw))
      throw Object.assign(Error('Ambiguous filename reply.'), { code:'INVALID_REPLY', meter:vote });
    return restoreLabels(wire, vote);
  }
  if (receipt.correction) {
    const answer = damagedLabel(wire, raw);
    check(answer && answer.warning === receipt.recovery &&
      digest(answer.correction) === digest(receipt.correction), 'Changed filename evidence.');
    return answer;
  }
  const named = [UUID_WARNING, SECOND_ID_WARNING, PADDING_WARNING].some(warning =>
    receipt.recovery === warning || receipt.recovery === warning + ', unverified speaker');
  const vote = named ? recoverUUID(wire, raw) : recoveredReply(wire, raw);
  check(vote && vote.warning === receipt.recovery, 'Changed recovered ballot.');
  return vote;
}

// Opt-in replay only. Never let JSON.parse silently choose a duplicate key.
// Validate JSON first, then give each object member its own index, preserving
// every occurrence even when a key contains JSON escapes.
export function reviewedMeta(wire, raw) {
  const profile = PAIR_PROFILE.meta;
  check(wire.role === 'meta' && wire.labels?.level === 2 && wire.files.length === 10 &&
    !wire.nativeReceipt && wire.reserveMicros === profile.reserveMicros &&
    wire.model_sha256 === digest(profile.model) && consistentCompletion(wire, raw) &&
    /^[0-9a-f]{64}$/.test(wire.requestHash) &&
    (wire.request === undefined || digest(wire.request) === wire.requestHash), 'Changed reviewed request.');
  const names = ballotWire(wire).files;
  const { msg, meter } = readEnvelope(wire, raw);
  normalize(msg, { probe: true });
  const text = msg.content.find(b => b.type === 'text').text;
  JSON.parse(text);
  const keys = [];
  const obj = JSON.parse(text.replace(/"(?:[^"\\]|\\.)*"(\s*:)?/g, (token, colon) => {
    if (!colon) return token;
    keys.push(JSON.parse(token.slice(0, -colon.length)));
    return '"' + (keys.length - 1) + '":';
  }));
  check(!credentialLike(obj) && !credentialLike(keys), 'Unsafe response.');
  const members = row => {
    check(row && typeof row === 'object' && !Array.isArray(row), 'Expected response object.');
    return Object.entries(row).map(([i, x]) => [keys[i], x]);
  };
  const root = members(obj);
  const value = Object.fromEntries(root);
  check(root.length === 2 && Array.isArray(value.minutes) && Array.isArray(value.decisions) &&
    value.decisions.length === 10, 'Changed response shape.');
  const string = x => typeof x === 'string' && x.trim();
  const fields = row => {
    const pairs = members(row);
    check(pairs.every(([,x]) => typeof x === 'string'), 'Expected only text.');
    return key => pairs.filter(([k]) => k === key).map(([,x]) => x);
  };
  const issues = [];
  const decisions = value.decisions.map((row, i) => {
    const all = fields(row);
    const [filename] = all('filename'), [reason] = all('reason'), [decision] = all('decision');
    check(all('filename').length === 1 && filename === names[i] && all('reason').length === 1 &&
      string(reason) && ['keep','aside'].includes(decision), 'Changed reviewed vote.');
    if (members(row).length !== 3) {
      check(members(row).length === 4 && (all('condition')[0] === decision ||
        all('decision_note')[0] === '' || all('decision')[1] === decision), 'Ambiguous vote.');
      issues.push('redundant field in vote ' + (i + 1));
    }
    return { filename, decision, reason };
  });
  const minutes = [];
  for (const [i,row] of value.minutes.entries()) {
    const all = fields(row), speakers = all('speaker'), lines = all('text');
    check(speakers.every(s => wire.roster.includes(s)), 'Unverified speaker.');
    const count = members(row).length;
    if (count === 2 && speakers.length === 1 && lines.length === 1 && string(lines[0]))
      minutes.push({ speaker:speakers[0], text:lines[0] });
    else {
      check(lines.length === 2 && ((count === 3 && speakers.length === 1) ||
        (count === 5 && speakers.length === 2 && all('},{').length === 1)), 'Unexpected dialogue error.');
      issues.push('omitted ambiguous turn ' + (i + 1));
    }
  }
  check(minutes.length && issues.length === 1, 'Expected one reviewed anomaly.');
  return restoreLabels(wire, { ...meter, decisions, minutes, warning:'Local review, ' + issues[0] });
}
