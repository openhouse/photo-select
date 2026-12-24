import path from 'node:path';
import { cloneIfMissing } from '../fsx.js';

export async function ensureClone(src, dest, {manifest, root, update = true, force = false, on, proofs, onVerified} = {}) {
  const rel = root ? path.relative(root, dest) : dest;
  const result = await cloneIfMissing(src, dest, {refresh: force || !update, proofs, onVerified});
  const action = result.status === 'skipped' ? 'skipped' : result.status === 'updated' ? 'refreshed' : 'created';
  if (result.receipt) {
    const {sha256, logicalBytes, destination, creationOutcome, outcome, operationId} = result.receipt;
    manifest?.set(rel, {sha256, size: logicalBytes, destination, creationOutcome: creationOutcome || outcome, operationId});
  }
  on?.[action]?.(rel, result);
  return action;
}

export default ensureClone;
