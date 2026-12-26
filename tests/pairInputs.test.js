import { it, expect, beforeEach, afterEach, vi } from 'vitest';
import path from 'node:path';
import os from 'node:os';
import {
  mkdtemp,
  mkdir,
  chmod,
  writeFile,
  rm,
  realpath,
  readdir,
  link,
  symlink,
  rename,
} from 'node:fs/promises';
import sharp from 'sharp';
import { hash } from '../src/core/peopleSnapshot.js';
import { peoplePaths } from '../src/selectionPeople.js';
import { getSurrogateImage } from '../src/imagePreprocessor.js';
import { inventory, prepareItem, checkInventory, resolveInput } from '../src/pair/inputs.js';

let root, dir, image;
const jpeg = (background) =>
  sharp({ create: { width: 32, height: 20, channels: 3, background } })
    .jpeg()
    .toBuffer();
const source = (...parts) => path.join(dir, ...parts);
beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'pair-inputs-')));
  dir = path.join(root, 'project');
  await mkdir(dir);
  vi.stubEnv('PHOTO_SELECT_PEOPLE_DIR', path.join(root, 'people'));
  vi.stubEnv('PHOTO_SELECT_IDENTITY_POLICY', 'passthrough');
  image = await jpeg('blue');
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

async function snapshot(names) {
  const { dir: privateDir, pin } = await peoplePaths(dir);
  await mkdir(privateDir, { recursive: true, mode: 0o700 });
  const rows = names.map((filename, i) => ({
    filename,
    identity: hash(image),
    resolvedFilename: filename,
    status: 'exact',
    rawPeople: i ? [] : ['Alice', 'Alice', 'Unknown #1'],
  }));
  const text = JSON.stringify({
    schemaVersion: 1,
    corpusSha256: hash('test'),
    previousDigest: null,
    policy: 'passthrough',
    rows,
  });
  const digest = hash(text);
  for (const [file, value] of [
    [pin, digest],
    [path.join(privateDir, 'current'), digest],
    [path.join(privateDir, digest + '.json'), text],
  ])
    await writeFile(file, value, { mode: 0o600 });
  return digest;
}
async function archive(names) {
  const level = source('_level-001');
  await mkdir(level);
  for (const name of names) await writeFile(path.join(level, name), image);
  const entries = Object.fromEntries(names.map((name) => [name, { sha256: hash(image), size: image.length }]));
  await writeFile(path.join(level, '.manifest.json'), JSON.stringify(entries));
  await writeFile(path.join(level, '.ok'), '');
  return level;
}

it('freezes private people tags, keeps duplicate bytes distinct and matches ordinary encoding', async () => {
  for (const name of ['x.jpg', 'y.jpg']) await writeFile(source(name), image);
  const edition = await snapshot(['x.jpg', 'y.jpg']);
  const inv = await inventory({ dir });
  const [x, y] = inv.items;
  expect(inv.peopleEdition).toBe(edition);
  expect(x.people).toEqual(['Alice']);
  expect(y.people).toEqual([]);
  expect(x.id).toBe(hash('x.jpg'));
  expect(x.id).not.toBe(y.id);
  expect(x.hash).toBe(y.hash);
  const ordinary = await getSurrogateImage(x.path, { isolated: true });
  expect(x.preparedHash).toBe(hash(ordinary));
  expect((await prepareItem(x)).dataUrl).toBe('data:image/jpeg;base64,' + ordinary.toString('base64'));
  await checkInventory(JSON.parse(JSON.stringify(inv)));
  await writeFile((await peoplePaths(dir)).pin, hash('changed'));
  await expect(checkInventory(inv)).rejects.toThrow();
});

it('holds missing, partial and unsafe people evidence', async () => {
  await writeFile(source('x.jpg'), image);
  await expect(inventory({ dir })).rejects.toThrow();
  const digest = await snapshot(['y.jpg']);
  await expect(inventory({ dir })).rejects.toThrow();
  const f = path.join((await peoplePaths(dir)).dir, digest + '.json');
  await chmod(f, 0o644);
  await expect(inventory({ dir, peopleFile: f })).rejects.toThrow();
});

it('checks membership and both byte identities again before use', async () => {
  await writeFile(source('x.jpg'), image);
  const inv = await inventory({ dir, noPeople: true });
  const [x] = inv.items;
  for (const key of ['hash', 'preparedHash'])
    await expect(prepareItem({ ...x, [key]: hash('drift') })).rejects.toThrow();
  await writeFile(source('y.jpg'), image);
  await expect(checkInventory(inv)).rejects.toThrow();
  await rm(source('y.jpg'));
  await writeFile(source('x.jpg'), await jpeg('green'));
  await expect(prepareItem(x)).rejects.toThrow();
  await expect(checkInventory(inv)).rejects.toThrow();
});

it('rejects ambiguous names, symlinks and hard links', async () => {
  await writeFile(source('x.jpg'), image);
  await writeFile(source('X.png'), image);
  await expect(inventory({ dir, noPeople: true })).rejects.toThrow();
  await rm(source('X.png'));
  for (const alias of [link, symlink]) {
    await alias(source('x.jpg'), source('y.jpg'));
    await expect(inventory({ dir, noPeople: true })).rejects.toThrow();
    await rm(source('y.jpg'));
  }
});

it('adopts only a complete archived inventory and leaves it untouched', async () => {
  const basis = 'adopt-luna';
  await expect(resolveInput({ dir, basis })).rejects.toThrow();
  const level = await archive(['a.jpg']);
  const names = await readdir(level);
  await writeFile(source('a.jpg'), image);
  await expect(inventory({ dir, basis, noPeople: true })).rejects.toThrow();
  await mkdir(source('_keep'));
  await rename(source('a.jpg'), source('_keep', 'a.jpg'));
  const inv = await inventory({ dir, basis, noPeople: true });
  expect(inv.archiveDir).toBe(level);
  expect(await readdir(level)).toEqual(names);
  await writeFile(path.join(level, 'a.jpg'), await jpeg('green'));
  await expect(inventory({ dir, basis, noPeople: true })).rejects.toThrow();
});

it('only starts later from survivors after all previous photos are accounted for', async () => {
  await archive(['a.jpg', 'b.jpg']);
  await mkdir(source('_keep'));
  await writeFile(source('_keep', 'a.jpg'), image);
  const options = { dir, level: 2, noPeople: true };
  await expect(inventory(options)).rejects.toThrow();
  await mkdir(source('_aside'));
  await writeFile(source('_aside', 'b.jpg'), image);
  const inv = await inventory(options);
  expect(inv.excludedAsides).toBe(1);
  expect(inv.items.map((x) => x.filename)).toEqual(['a.jpg']);
  await checkInventory(inv);
  await writeFile(source('_aside', 'a.jpg'), image);
  await expect(checkInventory(inv)).rejects.toThrow();
});

it('requires disjoint archived coverage even when the next cut has already moved survivors', async () => {
  await archive(['a.jpg', 'b.jpg']);
  const options = { dir, noPeople: true };
  await expect(inventory(options)).rejects.toThrow();
  await mkdir(source('_keep', '_level-002'), { recursive: true });
  await mkdir(source('_aside'));
  await writeFile(source('_aside', 'b.jpg'), image);
  await writeFile(source('_keep', '_level-002', 'a.jpg'), image);
  await writeFile(
    source('_keep', '_level-002', '.manifest.json'),
    JSON.stringify({ 'a.jpg': { sha256: hash(image), size: image.length } })
  );
  await writeFile(source('_keep', '_level-002', '.ok'), '');
  const inv = await inventory(options);
  expect(inv.items).toHaveLength(2);
  await checkInventory(inv);
  await writeFile(source('_aside', 'a.jpg'), image);
  await expect(inventory(options)).rejects.toThrow();
});

it('rejects changed image options and removed pins before dispatch', async () => {
  await writeFile(source('x.jpg'), image);
  await snapshot(['x.jpg']);
  const inv = await inventory({ dir });
  vi.stubEnv('PHOTO_SELECT_JPEG_QUALITY', '42');
  await expect(checkInventory(inv)).rejects.toThrow();
  vi.unstubAllEnvs();
  vi.stubEnv('PHOTO_SELECT_PEOPLE_DIR', path.join(root, 'people'));
  vi.stubEnv('PHOTO_SELECT_IDENTITY_POLICY', 'passthrough');
  await rm((await peoplePaths(dir)).pin);
  await expect(checkInventory(inv)).rejects.toThrow();
});
