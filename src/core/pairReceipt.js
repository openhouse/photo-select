// Replay an accepted interpretation against its original bytes. An ordinary
// receipt never opts in to weaker dialogue checks on replay.
import { ballotWire, restoreLabels } from './pairLabels.js';
import { check, digest } from './anthropic.js';
import { readWire } from './pairWire.js';
import { unambiguousPanel, damagedLabel, recoverUUID, salvage, PADDING_WARNING, SECOND_ID_WARNING, UUID_WARNING } from './pairSalvage.js';
export { recoverUUID };

export function recoveredReply(wire, raw) {
  const result = restoreLabels(wire, salvage(ballotWire(wire), raw));
  if (!result) return null;
  const { decisions, minutes, warning, meter } = result;
  return { ...meter, decisions, minutes, warning };
}

export function readReceipt(wire, raw, receipt) {
  if (!Object.hasOwn(receipt, 'recovery')) {
    const vote = readWire(ballotWire(wire), raw);
    if (wire.labels && !unambiguousPanel(wire, raw))
      throw Object.assign(Error('Ambiguous short-label reply.'), { code:'INVALID_REPLY', meter:vote });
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
