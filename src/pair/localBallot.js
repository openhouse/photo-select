// A failed strict read can still contain a complete vote. Preserve the
// receipt codec so replay reads the original bytes under the same rule.
import { digest } from '../core/anthropic.js';
import { recoveredReply, recoverUUID } from '../core/pairReceipt.js';
import { consistentCompletion, retryableBallot } from '../core/pairSalvage.js';
export { retryableBallot };

export function localBallot(ctx, wire, raw) {
  if (!consistentCompletion(wire, raw)) return null;
  const vote = recoveredReply(wire, raw);
  if (vote) return vote;
  if (wire.labels) return null;
  const restored = recoverUUID(wire, raw);
  if (!restored) return null;
  const name = restored.restoredFilename;
  const id = digest(name);
  const imageId = /_(\d{11})_o_\d{11}_o\.jpg$/.exec(name)?.[1];
  const uuid = /Z-([0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12})-/.exec(name)?.[1];
  const matches = (other) =>
    imageId
      ? other.includes(imageId)
      : uuid
      ? other.toUpperCase().includes(uuid)
      : other.toLowerCase().replace(/(t\d{12})000z-/, '$1z-') === name.toLowerCase();

  // Check all rounds, including earlier asides. Only a narrowly matching
  // filename repair pays for this scan. Pending intake can change mid-round.
  const items = ctx.plan?.inv?.items;
  if (!Array.isArray(items)) return null;
  let found = false;
  for (const x of items) {
    if (!matches(x.filename)) continue;
    if (found || x.filename !== name || x.id !== id) return null;
    found = true;
  }
  // originals includes approved late photographs, even after they leave map.
  for (const x of (ctx.originals ?? ctx.map)?.values() ?? []) {
    if (!matches(x.filename)) continue;
    if (x.filename !== name || x.id !== id || (!found && !x.late)) return null;
    found = true;
  }
  if (!found || ctx.pendingIntake?.some((x) => matches(x.filename))) return null;
  return restored;
}
