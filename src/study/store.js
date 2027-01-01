import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { check, digest } from '../core/anthropic.js';

export const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
export function save(file, value) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600, flush: true });
  fs.renameSync(tmp, file);
  const d = fs.openSync(path.dirname(file), 'r');
  try {
    fs.fsyncSync(d);
  } finally {
    fs.closeSync(d);
  }
}
export function seal(root, data) {
  const id = digest(data);
  save(path.join(root, id + '.json'), data);
  return id;
}
export function open(root, id) {
  check(/^[a-f0-9]{64}$/.test(id), 'Invalid artifact ID.');
  const value = read(path.join(root, id + '.json'));
  check(digest(value) === id, 'Changed private artifact.');
  return value;
}
const contains = (root, child) => !path.relative(root, child).split(path.sep).includes('..');
export function destination(dir, inputs = [], create = false) {
  const target = path.resolve(dir);
  for (let here = target; ; here = path.dirname(here)) {
    check(
      !fs.lstatSync(here, { throwIfNoEntry: false })?.isSymbolicLink() || ['/tmp', '/var'].includes(here),
      'Symlinked study path.',
    );
    check(!fs.existsSync(path.join(here, '.git')), 'Choose a private root outside Git.');
    if (path.dirname(here) === here) break;
  }
  const real = path.join(fs.realpathSync(path.dirname(target)), path.basename(target));
  check(
    !real.split(path.sep).some((part) => /^(_level-\d+|_keep|_aside|\.batch)$/.test(part)),
    'Choose a root outside production folders.',
  );
  for (const source of inputs.filter(Boolean).map((f) => fs.realpathSync(f))) {
    check(!contains(real, source) && !contains(source, real), 'Source and private root must be disjoint.');
  }
  if (create) fs.mkdirSync(real, { mode: 0o700 });
  const stat = fs.statSync(real);
  check(
    stat.isDirectory() && !(stat.mode & 0o077) && stat.uid === process.getuid(),
    'Require an owner-only study root.',
  );
  for (const f of fs.readdirSync(real))
    check(!fs.lstatSync(path.join(real, f)).isSymbolicLink(), 'Symlink in study root.');
  return real;
}
export async function locked(root, fn) {
  const file = path.join(root, '.writer');
  const temp = file + randomUUID();
  fs.writeFileSync(temp, String(process.pid), { flag: 'wx', mode: 0o600 });
  try {
    if (fs.existsSync(file)) {
      const pid = Number(fs.readFileSync(file, 'utf8'));
      check(Number.isSafeInteger(pid) && pid > 0, 'Inspect the writer lock.');
      try {
        process.kill(pid, 0);
      } catch (e) {
        if (e.code === 'ESRCH') fs.unlinkSync(file);
        else throw e;
      }
    }
    fs.linkSync(temp, file);
  } finally {
    fs.unlinkSync(temp);
  }
  try {
    return await fn();
  } finally {
    fs.unlinkSync(file);
  }
}
