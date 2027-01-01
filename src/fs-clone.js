import { materialize } from './storage/materialize.js';

export async function copyFilePreferClone(src, dest, {overwrite = false, ...options} = {}) {
  return materialize(src, dest, {role: 'working-copy', refresh: overwrite, ...options});
}
