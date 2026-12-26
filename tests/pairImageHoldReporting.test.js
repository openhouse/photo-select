import { afterEach, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { digest } from '../src/core/anthropic.js';
import { folder, Journal, put } from '../src/pair/journal.js';
import { scanSummary } from '../src/pair/decodeScan.js';
import { openReader } from '../src/finder/reader.js';
import { follow } from '../scripts/pair-readback.mjs';

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

async function fixture() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pair-display-')));
  roots.push(root);
  const items = ['a.jpg', 'b.jpg', 'c.jpg'].map(filename => ({
    id: digest(filename), filename, hash: digest('original-' + filename), people: [],
  }));
  const ids = items.map(x => x.id);
  const groups = [{ ids: ids.slice(0, 2), roster: ['A'] }, { ids: ids.slice(2), roster: ['A'] }];
  const policy = { caps: { total: { micros: 5e6 } } };
  const plan = { root, inv: { items, level: 1 }, policy, groups };
  const id = digest(plan);
  put(path.join(root, 'plan.json'), { plan, digest: id });
  const dir = folder(root, 'level-001');
  folder(dir, 'votes');
  put(path.join(dir, 'order.json'), { id, level: 1, previous: null, groups });
  const j = await Journal.open(root, id, true);
  j.set('status', { level: 1, state: 'started', photos: 3, groups: 2 });
  j.set('decode-scan', { plan: id });
  for (const [index, g] of groups.entries()) {
    const hold = { group: index + 1, ids: g.ids, errors: [{ id: g.ids[0] }] };
    j.set(index ? 'group-check-1' : 'decode-part-0', {
      rows: [{ index, images: g.ids.map(() => null), pair: null, hold }],
    });
  }
  j.set('verification', { mode: 'per-group', groups: 2 });
  const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'white' } }).jpeg().toBuffer();
  const copy = {
    plan: id, index: 0, ids: groups[0].ids, id: ids[0], hash: digest(bytes), originalHash: items[0].hash,
    hashes: [digest('luna'), digest('meta')], preparedHash: digest('prepared'), preparedBytes: 200,
  };
  const file = path.join(root, 'review-' + copy.hash + '.jpg');
  fs.writeFileSync(file, bytes, { mode: 0o600 });
  function recover(overrides = {}) {
    const manifest = { ...copy, ...overrides };
    const reviewCopy = digest(manifest);
    put(path.join(root, 'review-' + reviewCopy + '.json'), manifest);
    j.set('recovery-upgrade', { plan: id, reviewCopy });
  }
  function paid(index = 0, changed = false) {
    const lane = (requestHash) => ({
      attempts: [], reserve: 1, left: 0,
      receipt: { hash: digest('attempt-' + requestHash), rawHash: digest('raw-' + requestHash), requestHash },
      decisions: items.filter(x => groups[index].ids.includes(x.id)).map(({ filename }) => ({ filename, decision: 'keep' })),
    });
    const luna = lane(copy.hashes[0]), meta = lane(changed ? digest('other') : copy.hashes[1]);
    const joined = { plan: id, level: 1, index, buckets: { both: groups[index].ids, luna: [], meta: [], neither: [] },
      luna: luna.receipt, meta: meta.receipt };
    j.set('1-' + index, { luna, meta, joined });
    put(path.join(dir, 'votes', index + '.json'), joined);
  }
  return { root, j, copy, recover, paid, file, items };
}

it('clears only the reviewed group in status and terminal, without changing the scan evidence', async () => {
  const { root, j, recover } = await fixture();
  const view = follow(root);
  const checkpoint = digest(j.get('decode-part-0'));
  expect(await view.poll()).toContain('3 photos on image hold');
  expect(scanSummary(j, 3)).toMatchObject({ heldPhotos: 3, eligiblePhotos: 0 });
  recover();
  expect(await view.poll()).toContain('1 photos on image hold');
  expect(await follow(root).poll()).toContain('1 photos on image hold');
  expect(scanSummary(j, 3)).toMatchObject({
    checkedGroups: 2, heldPhotos: 1, heldGroups: 1, eligiblePhotos: 2,
    imageHolds: [{ group: 2 }], pendingGroups: 0, pendingPhotos: 0,
  });
  expect(digest(j.get('decode-part-0'))).toBe(checkpoint);
});

it('accepts only the repaired group and its exact reader requests in a running or reopened Finder view', async () => {
  const { root, recover, paid, items } = await fixture();
  const view = openReader(root);
  expect((await view.read()).levels[0].groups).toEqual([]);
  recover();
  paid();
  for (const observer of [view, openReader(root)])
    expect((await observer.read()).levels[0].groups).toEqual([{ index: 0, keep: items.slice(0, 2), aside: [] }]);
  paid(1);
  await expect(view.read()).rejects.toThrow(/held/i);
});

it('rejects a substituted reader even when the vote and receipt agree with one another', async () => {
  const { root, recover, paid } = await fixture();
  recover();
  paid(0, true);
  await expect(openReader(root).read()).rejects.toThrow();
});

it.each(['wrong group', 'wrong photo', 'damaged copy'])('rejects invalid repair evidence for %s', async mode => {
  const { root, j, recover, copy, file } = await fixture();
  recover(mode === 'wrong group' ? { index: 1 } : mode === 'wrong photo' ? { id: copy.ids[1] } : {});
  if (mode === 'damaged copy') fs.writeFileSync(file, 'bad');
  expect(() => scanSummary(j, 3)).toThrow();
  await expect(follow(root).poll()).rejects.toThrow();
  await expect(openReader(root).read()).rejects.toThrow();
});
