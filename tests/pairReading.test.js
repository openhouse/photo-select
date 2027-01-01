import { expect, it, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import { digest } from '../src/core/anthropic.js';
import { frames, sample, report, snapshot } from '../evals/pair-reading.mjs';
import { sheet } from '../evals/pair-sheet.mjs';

const home = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pair-reading-'));
let tmp;
afterEach(() => { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); tmp = null; });
function ten() {
  const items = Array.from({ length: 10 }, (_, i) => {
    const filename = 'private-' + i + '.jpg';
    return { filename, id: digest(filename), hash: digest([i]), people: i === 0 ? ['private-label'] : [] };
  });
  const bins = { both: [], luna: [], meta: [], neither: [] };
  const names = Object.keys(bins);
  items.forEach((f, i) => bins[names[i % 4]].push(f.id));
  const row = { joined: { buckets: bins, index: 0, level: 1 } };
  for (const role of ['luna', 'meta']) {
    const decisions = items.map(({ filename }, i) => ({
      filename, decision: ['both', role].includes(names[i % 4]) ? 'keep' : 'aside',
      reason: i === 0 ? 'context <script> & blur' : 'plain',
    })).reverse();
    const receipt = { hash: digest(role) };
    row[role] = { decisions, receipt };
    row.joined[role] = { ...receipt };
  }
  return { items, row };
}

it('uses filenames, separates split votes and measures associations per completed frame', () => {
  const { items, row } = ten();
  const groups = [{ index: 5, frames: frames(items, row) }];
  const r = report(groups);
  expect(r).toMatchObject({ both: 3, luna: 3, meta: 2, neither: 2, keep: 8, filed: 10,
    tags: { present: { n: 1, both: 1 } }, language: { both: { lunaContext: 1, metaVisibility: 1 } } });
  expect(r.positions[0]).toEqual({ both: 1, n: 1 });
  expect(sample(groups)[0].frames.map(f => f.vote).sort()).toEqual(['both', 'luna', 'meta']);
  expect(sample([{ ...groups[0], frames: groups[0].frames.slice(0,9) }])).toEqual([]);
  expect(sample([{ ...groups[0], frames: groups[0].frames.map(f => ({ ...f, vote: 'both' })) }])).toEqual([]);
});

it.each(['held','seal','duplicate','receipt'])('rejects %s rather than manufacturing disagreement', issue => {
  const { items, row } = ten();
  if (issue === 'held') row.luna.held = 'invalid';
  if (issue === 'seal') row.joined.buckets.both.pop();
  if (issue === 'duplicate') row.meta.decisions[0] = row.meta.decisions[1];
  if (issue === 'receipt') row.joined.luna.hash = 'other';
  expect(() => frames(items, row)).toThrow();
});

it('stops at the pinned prefix and omits pending groups', async () => {
  tmp = home();
  const { items, row } = ten();
  const plan = { version: 2, inv: { items, level: 1 }, groups: [{ ids: items.map(f => f.id) }] };
  const id = digest(plan);
  row.joined.plan = id;
  let hash = id, log = '';
  const add = (k, v) => {
    hash = digest([hash,k,v]);
    log += JSON.stringify([k,v,hash]) + '\n';
    return { hash, bytes: Buffer.byteLength(log) };
  };
  add('status', { level: 1, groups: 1, photos: 10 });
  const pending = add('1-0', { luna: row.luna });
  const ready = add('1-0',row);
  fs.writeFileSync(path.join(tmp,'plan.json'), JSON.stringify({ plan, digest: id }), { mode: 0o600 });
  fs.writeFileSync(path.join(tmp,'events.ndjson'), log + '[', { mode: 0o600 });
  expect((await snapshot(tmp,pending)).groups).toHaveLength(0);
  expect((await snapshot(tmp,ready)).groups).toHaveLength(1);
  await expect(snapshot(tmp,{ ...ready, hash: id })).rejects.toThrow();
  await expect(snapshot(tmp,{ ...ready, bytes: ready.bytes - 1 })).rejects.toThrow();
});

it('checks archive bytes, hides names and escapes returned text on a self-contained sheet', async () => {
  tmp = home();
  const { items, row } = ten();
  const bytes = await sharp({ create: { width: 6, height: 4, channels: 3, background: 'white' } }).jpeg().toBuffer();
  for (const item of items) {
    item.hash = digest(bytes);
    fs.writeFileSync(path.join(tmp,item.filename), bytes);
  }
  const group = { index: 0, frames: frames(items,row) };
  for (const f of group.frames) f.reasons[0] = '<script> &';
  const render = () => sheet([group],tmp,{hash:digest('tip')});
  const html = await render();
  expect(html).not.toMatch(/private-|<script>/);
  expect(html).toContain('&lt;script&gt; &amp;');
  expect(html.match(/data:image\/jpeg/g)).toHaveLength(13);
  items[1].hash = 'changed';
  await expect(render()).rejects.toThrow(/mismatch/);
});

it('counts each recurring file once and separates split changes from filing changes', () => {
  const { items, row } = ten(), tenFrames = frames(items, row);
  const group = (index, vote, people = []) => ({ index, frames: [
    { ...tenFrames[0], vote }, { ...tenFrames[1], item: { ...items[1], people }, vote: index ? 'luna' : 'meta' },
  ] });
  const groups = [group(0, 'both'), group(1, 'neither'), group(2, 'meta'), group(3, 'luna', ['tag'])];
  expect(report(groups).repeatAudit).toEqual({
    distinct: 2, changed: 2, crossed: 1, allFour: 1, sameLabels: 1, changedWithSameLabels: 1,
  });
  expect(report([groups[0]]).repeatAudit.distinct).toBe(0);
});
