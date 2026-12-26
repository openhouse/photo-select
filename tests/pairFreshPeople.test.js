import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import { hash } from '../src/core/peopleSnapshot.js';
import { readPeopleSnapshot } from '../src/peopleSnapshot.js';
import { peoplePaths } from '../src/selectionPeople.js';
import { inventory } from '../src/pair/inputs.js';
import { handoff } from '../src/pair/plan.js';
import { freshPeople } from '../src/pair/freshPeople.js';

let root, dir, home, lookup, bytes;
const run = (opts) => freshPeople({ dir, home, curators: 'Test A, Test B', context: 'private', ...opts });
function page(names) {
  return Response.json({
    meta: { schemaVersion: 1, corpusSha256: hash('corpus'), sourceCount: names.length },
    data: names.map((filename) => ({
      filename,
      resolvedFilename: filename,
      status: 'exact',
      people: ['Guest'],
    })),
  });
}

beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pair-fresh-')));
  dir = path.join(root, 'photos');
  home = path.join(root, 'private');
  for (const p of [dir, home]) fs.mkdirSync(p, { mode: 0o700 });
  vi.stubEnv('PHOTO_SELECT_PEOPLE_DIR', path.join(root, 'ordinary'));
  vi.stubEnv('PHOTO_FILTER_API_BASE', 'http://127.0.0.1:3000/');
  bytes = await sharp({ create: { width: 8, height: 9, channels: 3, background: 'red' } })
    .jpeg()
    .toBuffer();
  for (const file of ['b.jpg', 'a.jpg']) fs.writeFileSync(path.join(dir, file), bytes);
  lookup = vi.fn(async (_, init) => page(JSON.parse(init.body).filenames));
  vi.stubGlobal('fetch', lookup);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

it('looks up basenames locally, reuses the edition and supplies verified fresh v2 input', async () => {
  const file = await run();
  expect(file).toMatch(/^\//);
  expect(path.dirname(file)).toBe(path.join(home, 'people'));
  expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  expect((await readPeopleSnapshot(file)).get('a.jpg').identity).toBe(hash(bytes));
  expect(await run()).toBe(file);
  const inv = await inventory({ version: 2, dir, peopleFile: file });
  expect(inv.items.map((item) => item.people)).toEqual([['Guest'], ['Guest']]);
  expect(fs.readdirSync(dir).sort()).toEqual(['a.jpg', 'b.jpg']);
  expect(lookup).toHaveBeenCalledTimes(1);
  const [url, init] = lookup.mock.calls[0];
  expect(url).toBe('http://127.0.0.1:3000/api/photos/by-filenames/persons');
  expect(init.redirect).toBe('error');
  expect(JSON.parse(init.body)).toEqual({ filenames: ['a.jpg', 'b.jpg'], refresh: 'verify' });
  fs.unlinkSync(path.join(dir, 'a.jpg'));
  await expect(run()).rejects.toThrow();
  expect(lookup).toHaveBeenCalledTimes(1);
});

it('holds a failed lookup without freezing an empty edition and can resume locally', async () => {
  lookup.mockRejectedValueOnce(Error('offline'));
  await expect(run()).rejects.toThrow(/unavailable/);
  expect(fs.existsSync(path.join(home, 'people', 'current'))).toBe(false);
  expect(fs.existsSync((await peoplePaths(dir)).pin)).toBe(false);
  await run();
  expect(lookup).toHaveBeenCalledTimes(2);
});

it('blocks prior selection evidence, competing writers, non-local addresses and unsafe storage before lookup', async () => {
  await handoff({ dir }, () => expect(run()).rejects.toThrow(/writer/i));
  await expect(run({ home: dir })).rejects.toThrow();
  fs.chmodSync(home, 0o755);
  await expect(run()).rejects.toThrow();
  fs.chmodSync(home, 0o700);
  for (const url of [
    'https://example.org',
    'http://localhost@example.org',
    'http://localhost:3000/?redirect',
  ]) {
    vi.stubEnv('PHOTO_FILTER_API_BASE', url);
    await expect(run()).rejects.toThrow();
  }
  vi.stubEnv('PHOTO_FILTER_API_BASE', 'http://localhost:3000');
  fs.mkdirSync(path.join(dir, '_keep'));
  await expect(run()).rejects.toThrow();
  expect(lookup).not.toHaveBeenCalled();
});

it('protects the source even when the ordinary lock directory is aliased into it', async () => {
  const alias = path.join(root, 'alias');
  fs.symlinkSync(dir, alias);
  vi.stubEnv('PHOTO_SELECT_PEOPLE_DIR', path.join(alias, 'uncreated'));
  await expect(run()).rejects.toThrow();
  expect(fs.readdirSync(dir).sort()).toEqual(['a.jpg', 'b.jpg']);
  expect(lookup).not.toHaveBeenCalled();
});

it('rejects unsafe image links and changed bytes before another lookup', async () => {
  const alias = path.join(dir, 'c.jpg');
  fs.linkSync(path.join(dir, 'a.jpg'), alias);
  await expect(run()).rejects.toThrow();
  fs.unlinkSync(alias);
  fs.symlinkSync(path.join(dir, 'b.jpg'), alias);
  await expect(run()).rejects.toThrow();
  fs.unlinkSync(alias);
  expect(lookup).not.toHaveBeenCalled();
  await run();
  fs.writeFileSync(path.join(dir, 'a.jpg'), 'changed');
  await expect(run()).rejects.toThrow();
  expect(lookup).toHaveBeenCalledTimes(1);
});
