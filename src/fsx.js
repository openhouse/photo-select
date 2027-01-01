import { materialize } from './storage/materialize.js';

export async function cloneIfMissing(src, dest, options = {}) {
  const receipt = await materialize(src, dest, {role: 'level-archive', ...options});
  const skipped = receipt.outcome === 'reused';
  return {
    status: skipped ? 'skipped' : receipt.refreshed ? 'updated' : receipt.outcome,
    mode: skipped ? null : receipt.outcome === 'cloned' ? 'clone' : 'copy',
    receipt,
  };
}

export default cloneIfMissing;
