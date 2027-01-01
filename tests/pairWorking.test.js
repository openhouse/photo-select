import { test, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { digest } from '../src/core/anthropic.js';
import { stageInputs, generation } from '../src/finder/working.js';

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pair-physical-')));
  roots.push(root);
  const output = path.join(root, 'working'),
    source = path.join(root, 'original'),
    workspace = path.join(root, 'ws');
  fs.mkdirSync(source);
  fs.mkdirSync(workspace);
  const items = ['a.jpg', 'b.jpg', 'c.jpg'].map((filename) => {
    const file = path.join(source, filename);
    fs.writeFileSync(file, filename);
    return { id: digest(filename), filename, path: file, stamp: generation(file), hash: digest(filename) };
  });
  return {
    output,
    id: digest('plan'),
    plan: { root: workspace, policy: {}, inv: { dir: source, archiveDir: source, level: 1, items } },
  };
}
test('staging preserves an independent archive and working copy and resumes without overwrites', async () => {
  const doc = fixture(),
    out = doc.output;
  await stageInputs(doc);
  for (const x of doc.plan.inv.items) {
    const files = [x.path, path.join(out, x.filename), path.join(out, '_level-001', x.filename)];
    expect(new Set(files.map((f) => fs.statSync(f).ino)).size).toBe(3);
    for (const f of files) expect(fs.readFileSync(f, 'utf8')).toBe(x.filename);
  }
  await stageInputs(doc);
  fs.writeFileSync(path.join(out, '_level-001/a.jpg'), 'edited');
  await expect(stageInputs(doc)).rejects.toThrow();
  expect(fs.readFileSync(path.join(out, '_level-001/a.jpg'), 'utf8')).toBe('edited');
});
test('refuses source, workspace, foreign tree and substituted input', async () => {
  const doc = fixture();
  for (const output of [doc.plan.root, doc.plan.inv.dir, path.join(doc.plan.inv.dir, 'nested')]) {
    await expect(stageInputs({ ...doc, output })).rejects.toThrow();
  }
  fs.writeFileSync(doc.plan.inv.items[0].path, 'edited');
  await expect(stageInputs(doc)).rejects.toThrow();
});
test('a paused working folder and all its keep descendants exclude ordinary selection', async () => {
  const doc = fixture();
  await stageInputs(doc);
  const { checkOwner } = await import('../src/pair/ownership.js');
  const nested = path.join(doc.output, '_keep', '_keep');
  fs.mkdirSync(nested, { recursive: true });
  expect(() => checkOwner(doc.output)).toThrow();
  expect(() => checkOwner(nested)).toThrow();
});
