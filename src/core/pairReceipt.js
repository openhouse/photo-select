// Replay an accepted interpretation against its original bytes. An ordinary
// receipt never opts in to weaker dialogue checks on replay.
import { check } from './anthropic.js';
import { readWire } from './pairWire.js';
import { recoverUUID, salvage, PADDING_WARNING, SECOND_ID_WARNING, UUID_WARNING } from './pairSalvage.js';
export { recoverUUID };

export function recoveredReply(wire, raw) {
  const result = salvage(wire, raw);
  if (!result) return null;
  const { decisions, minutes, warning, meter } = result;
  return { ...meter, decisions, minutes, warning };
}

export function readReceipt(wire, raw, receipt) {
  if (!Object.hasOwn(receipt, 'recovery')) return readWire(wire, raw);
  const named = [UUID_WARNING, SECOND_ID_WARNING, PADDING_WARNING].some(warning =>
    receipt.recovery === warning || receipt.recovery === warning + ', unverified speaker');
  const vote = named ? recoverUUID(wire, raw) : recoveredReply(wire, raw);
  check(vote && vote.warning === receipt.recovery, 'Changed recovered ballot.');
  return vote;
}
