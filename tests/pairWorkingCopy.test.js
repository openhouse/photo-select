import { test, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { digest } from '../src/core/anthropic.js';
import { generation, stageInputs, withWorkingRoot, workingLevel } from '../src/finder/working.js';
import * as native from '../src/storage/native.js';

const roots = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
const read = (f) => fs.readFileSync(f, 'utf8');
async function fixture() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'review-copy-')));
  roots.push(dir);
  const output = path.join(dir, 'working'), root = path.join(dir, 'pair'), src = path.join(dir, 'input');
  for (const d of [root, src]) fs.mkdirSync(d, { mode: 0o700 });
  const items = ['a.jpg', 'b.jpg'].map((filename) => {
    const file = path.join(src, filename);
    fs.writeFileSync(file, filename);
    return { filename, id: digest(filename), hash: digest(filename), path: file, stamp: generation(file) };
  });
  const doc = { id: digest('plan'), plan: { root, policy: {}, inv: { level: 1, dir: src, archiveDir: src, items } } };
  await stageInputs({ ...doc, output });
  const [a, b] = items, frozen = path.join(root, 'alternate.jpg');
  fs.writeFileSync(frozen, 'review', { mode: 0o600 });
  a.reviewCopy = { hash: digest('review'), path: frozen };
  const file = path.join(output, a.filename), backup = path.join(output, '_level-001', a.filename);
  const parked = path.join(output, '.pair-working', 'review-copies', a.id, 'original.jpg');
  const run = (closed = false, parent) => withWorkingRoot({ ...doc, workingRoot: output }, () => {
    const level = parent ? 2 : 1, dir = path.join(root, 'level-' + level);
    fs.mkdirSync(dir, { mode: 0o700, recursive: true });
    return workingLevel({ ...doc, dir, level }, parent?.keep ?? output,
      parent ? [parent.item] : items, { items: [] }, parent?.kept, closed);
  });
  return { a, b, output, file, backup, parked, frozen, run };
}

test('review copy follows a keeper into descendants, preserving the staged inode and original backup', async () => {
  const { a, b, file, backup, parked, frozen, run } = await fixture();
  const before = structuredClone(a), proof = generation(backup), ino = fs.statSync(file).ino;
  const level = await run();
  expect(read(file)).toBe('review');
  expect(read(parked)).toBe('a.jpg');
  expect(fs.statSync(parked).ino).toBe(ino);
  expect(new Set([a.path, file, parked, backup, frozen].map(f => fs.statSync(f).ino)).size).toBe(5);
  const item = level.map.get(a.id);
  expect(item).toMatchObject({ originalHash: digest('a.jpg'), hash: digest('review'),
    stamp: generation(file), archiveStamp: proof });
  expect(item).not.toHaveProperty('reviewCopy');
  const vote = { buckets: { both: [a.id], luna: [], meta: [], neither: [b.id] } };
  await level.fileGroup(0, vote);
  for (const closed of [false, true]) {
    const parent = await run(closed);
    await parent.fileGroup(0, vote);
    const child = await run(closed, { item: parent.map.get(a.id), keep: parent.keep, kept: parent.finish([]) });
    expect(read(path.join(parent.keep, '_level-002', a.filename))).toBe('review');
    await child.fileGroup(0, { buckets: { both: [], luna: [], meta: [], neither: [a.id] } });
    child.finish([]);
    expect(read(path.join(parent.keep, '_aside', a.filename))).toBe('review');
    expect(fs.existsSync(file)).toBe(false);
  }
  expect(a).toEqual(before);
  expect(generation(backup)).toBe(proof);
  expect([a.path, backup, parked].map(read)).toEqual(['a.jpg', 'a.jpg', 'a.jpg']);
});

test.each(['park', 'publish'])('resume a crash immediately after %s without duplicating a file', async (point) => {
  const { a, file, parked, run } = await fixture();
  const move = native.renameExclusive;
  vi.spyOn(native, 'renameExclusive').mockImplementation(async (from, to) => {
    await move(from, to);
    if (to === (point === 'park' ? parked : file)) throw Error('interruption');
  });
  await expect(run()).rejects.toThrow('interruption');
  vi.restoreAllMocks();
  const prior = fs.existsSync(file) && fs.statSync(file).ino;
  const level = await run();
  expect(read(file)).toBe('review');
  expect(read(parked)).toBe('a.jpg');
  if (prior) expect(fs.statSync(file).ino).toBe(prior);
  expect((await run()).map.get(a.id).stamp).toBe(level.map.get(a.id).stamp);
});

test.each(['frozen', 'working', 'symlink', 'hardlink', 'backup', 'parked'])('refuses a changed %s', async (kind) => {
  const { file, frozen, backup, parked, run } = await fixture();
  if (kind === 'frozen') fs.writeFileSync(frozen, 'bad');
  if (kind === 'working') fs.writeFileSync(file, 'edited');
  if (kind === 'backup') fs.writeFileSync(backup, 'bad');
  if (kind === 'parked') {
    fs.mkdirSync(path.dirname(parked), { recursive: true, mode: 0o700 });
    fs.writeFileSync(parked, 'unrelated');
  }
  if (kind === 'symlink' || kind === 'hardlink') {
    fs.renameSync(frozen, frozen + '.other');
    (kind === 'symlink' ? fs.symlinkSync : fs.linkSync)(frozen + '.other', frozen);
  }
  await expect(run()).rejects.toThrow();
  expect(read(file)).toBe(kind === 'working' ? 'edited' : 'a.jpg');
  if (kind === 'parked') expect(read(parked)).toBe('unrelated');
});

test('an edit to the parked file blocks dispatch and resume', async () => {
  const { a, parked, run } = await fixture();
  const level = await run();
  fs.writeFileSync(parked, 'edited');
  expect(() => level.verify([a.id])).toThrow();
  await expect(run()).rejects.toThrow();
});

test('a missing review file cannot be silently recreated before filing', async () => {
  const { file, run } = await fixture();
  await run();
  fs.renameSync(file, file + '.lost');
  await expect(run()).rejects.toThrow();
  expect(fs.existsSync(file)).toBe(false);
});

test('a new file arriving between the two renames survives a failed resume', async () => {
  const { file, parked, run } = await fixture();
  const move = native.renameExclusive;
  vi.spyOn(native, 'renameExclusive').mockImplementation(async (from, to) => {
    await move(from, to);
    if (to === parked) fs.writeFileSync(file, 'arrival', { flag: 'wx' });
  });
  await expect(run()).rejects.toThrow();
  vi.restoreAllMocks();
  await expect(run()).rejects.toThrow();
  expect(read(file)).toBe('arrival');
  expect(read(parked)).toBe('a.jpg');
});
