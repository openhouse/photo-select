import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import { Journal } from '../src/pair/journal.js';
import { prepareItem } from '../src/pair/inputs.js';
import { digest } from '../src/core/anthropic.js';
import { scanIntake } from '../src/finder/intake.js';

let root, source, archive, ctx, image;
const run = (options = {}) => scanIntake({ ctx, source, items: [{ filename: 'base.jpg' }], ...options });
const add = (filename) => fs.writeFileSync(path.join(source, filename), image);
const snapshot = (names, identity = digest(image)) => {
  const value = JSON.stringify({
    schemaVersion: 1,
    policy: 'passthrough',
    corpusSha256: digest('people'),
    previousDigest: null,
    rows: names.map((filename) => ({
      filename,
      resolvedFilename: filename,
      identity,
      status: 'exact',
      rawPeople: ['Guest', 'Unknown #1'],
    })),
  });
  const file = path.join(root, digest(value) + '.json');
  fs.writeFileSync(file, value, { mode: 0o600 });
  return file;
};

beforeEach(async () => {
  vi.stubEnv('PHOTO_SELECT_IDENTITY_POLICY', 'passthrough');
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pair-intake-')));
  source = path.join(root, 'working');
  archive = path.join(source, '_level-001');
  fs.mkdirSync(archive, { recursive: true, mode: 0o700 });
  const id = digest('test');
  const dir = path.join(root, 'level-001');
  fs.mkdirSync(dir, { mode: 0o700 });
  ctx = {
    id,
    dir,
    j: await Journal.open(root, id, true),
    level: 1,
    text: '',
    plan: { inv: { noPeople: true }, policy: { seed: 'seed', curators: ['Chair'] } },
  };
  image = await sharp({ create: { width: 16, height: 16, channels: 3, background: 'yellow' } })
    .jpeg()
    .toBuffer();
  add('base.jpg');
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

it('archives new files before admission and appends to stable groups without replaying earlier work', async () => {
  ctx.autoLevel = true;
  for (let i = 10; i >= 0; i--) add(i + '.jpg');
  fs.writeFileSync(path.join(source, 'Notes.txt'), 'ignore');
  const preview = await run();
  expect(preview.items).toHaveLength(0);
  expect(preview.pending).toHaveLength(11);
  expect(preview.hold).toMatch(/^[0-9a-f]{64}$/);
  expect(fs.readdirSync(archive)).toHaveLength(11);
  expect(fs.statSync(path.join(source, '2.jpg')).ino).not.toBe(fs.statSync(path.join(archive, '2.jpg')).ino);
  const approved = await run({ approve: preview.hold });
  expect(approved.items).toHaveLength(11);
  expect(approved.groups.map((g) => g.ids.length)).toEqual([10, 1]);
  expect(approved.groups.every(g => g.canonicalFilenames && g.filenameEdition === 2 && !g.shortLabels)).toBe(true);
  expect(approved.groups.every((g) => g.hashes.length === 2 && g.late)).toBe(true);
  expect((await prepareItem(approved.items[0])).dataUrl).toMatch(/^data:image/);
  fs.renameSync(path.join(source, '2.jpg'), path.join(root, 'filed.jpg'));
  add('later.jpg');
  ctx.j = await Journal.open(root, ctx.id);
  const replay = await run({ discover: false });
  expect(replay).toEqual(approved);
  const extra = await run({ approve: preview.hold });
  expect(extra.groups).toEqual(approved.groups);
  expect(extra.pending.map((x) => x.filename)).toEqual(['later.jpg']);
  expect(extra.hold).not.toEqual(preview.hold);
  const next = await run({ approve: extra.hold });
  expect(next.groups.slice(0, 2)).toEqual(approved.groups);
  expect(next.groups[2].ids).toEqual([digest('later.jpg')]);
  expect(ctx.j.used.luna.requests + ctx.j.used.meta.requests).toBe(0);
});

it('keeps missing tags local and binds the extended roster to the same policy and exact photos', async () => {
  const names = ['alpha.jpg', 'beta.jpg'];
  names.forEach(add);
  ctx.plan.inv = { peopleFile: snapshot(['base.jpg']), peoplePolicy: 'passthrough' };
  const missing = await run();
  expect(missing.hold).toBeNull();
  expect(missing.missingPeople).toBe(2);
  expect(fs.readdirSync(archive)).toHaveLength(2);
  await expect(run({ peopleFile: snapshot(names, digest('different')) })).rejects.toThrow();
  const proposal = await run({ peopleFile: snapshot(names) });
  expect(proposal.hold).toMatch(/^[0-9a-f]{64}$/);
  const preview = JSON.parse(fs.readFileSync(path.join(ctx.dir, 'intake-' + proposal.hold + '.json')));
  expect(preview.proposed[0].roster).toEqual(['Chair', 'Guest']);
  const result = await run({ approve: proposal.hold });
  expect(result.groups[0].roster).toEqual(['Chair', 'Guest']);
  expect(result.items[0].people).toEqual(['Guest']);
});

it('does not admit a replaced photo or an altered archive', async () => {
  add('extra.jpg');
  const { hold } = await run();
  fs.writeFileSync(path.join(source, 'extra.jpg'), 'changed');
  await expect(run({ approve: hold })).rejects.toThrow();
  expect(fs.readFileSync(path.join(archive, 'extra.jpg'))).toEqual(image);
  fs.writeFileSync(path.join(archive, 'extra.jpg'), 'altered');
  await expect(run({ discover: false })).rejects.toThrow();
});

it('refuses aliases and case-insensitive lookup collisions before filing', async () => {
  fs.symlinkSync(path.join(source, 'base.jpg'), path.join(source, 'symlink.jpg'));
  await expect(run()).rejects.toThrow();
  fs.unlinkSync(path.join(source, 'symlink.jpg'));
  add('Base.png');
  await expect(run()).rejects.toThrow();
  expect(fs.readdirSync(archive)).toEqual([]);
});

it('detects substitution of an accepted private manifest', async () => {
  add('late.jpg');
  const approved = await run({ approve: (await run()).hold });
  expect(approved.groups).toHaveLength(1);
  const files = fs.readdirSync(ctx.dir).filter((x) => x.endsWith('.json'));
  expect(files.length).toBeGreaterThan(0);
  fs.writeFileSync(path.join(ctx.dir, files[0]), '{}');
  await expect(run()).rejects.toThrow();
});

it('binds approval to a stable extension and closes neither a damaged nor a stale admission', async () => {
  add('late.jpg');
  const { hold } = await run();
  add('second.jpg');
  const expanded = await run({ approve: hold });
  expect(expanded.items).toHaveLength(0);
  expect(expanded.hold).not.toBe(hold);
  fs.writeFileSync(path.join(source, 'damaged.jpg'), 'incomplete');
  const damaged = await run({ approve: expanded.hold });
  expect(damaged.damaged).toBe(1);
  expect(damaged.hold).toBeNull();
  expect(damaged.items).toHaveLength(0);
  expect(fs.readFileSync(path.join(archive, 'damaged.jpg'), 'utf8')).toBe('incomplete');
});

it('recovers only an exact unacknowledged backup and never overwrites a conflicting one', async () => {
  add('late.jpg');
  fs.writeFileSync(path.join(archive, 'late.jpg'), 'existing archive');
  await expect(run()).rejects.toThrow();
  expect(fs.readFileSync(path.join(archive, 'late.jpg'), 'utf8')).toBe('existing archive');
  fs.writeFileSync(path.join(archive, 'late.jpg'), image);
  const before = fs.statSync(path.join(archive, 'late.jpg')).ino;
  expect((await run()).pending).toHaveLength(1);
  expect(fs.statSync(path.join(archive, 'late.jpg')).ino).toBe(before);
});

it('defers a transfer still writing without snapshotting partial bytes or stopping other work', async () => {
  add('copying.jpg');
  const scanning = run();
  fs.appendFileSync(path.join(source, 'copying.jpg'), 'more');
  const result = await scanning;
  expect(result.hold).toBeNull();
  expect(result.copying).toBe(1);
  expect(result.pending).toHaveLength(1);
  expect(fs.readdirSync(archive)).toEqual([]);
  add('copying.jpg');
  expect((await run()).hold).toMatch(/^[0-9a-f]{64}$/);
});
