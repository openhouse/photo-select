import { it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Journal, exclusive, put, readSafe } from '../src/pair/journal.js';
let root;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pair-ledger-'));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

it('keeps a torn or substituted spend ledger from being silently reset', async () => {
  const first = await Journal.open(root, 'plan', true);
  first.set('1-0', {
    luna: { left: 2, attempts: [], reserve: 50 },
    meta: { left: 2, reserve: 25, attempts: [] },
  });
  first.set('1-0', { ...first.get('1-0'), luna: { left: 1, reserve: 50, attempts: [{ hash: 'x' }] } });
  const resumed = await Journal.open(root, 'plan');
  expect(resumed.used.luna).toEqual({ micros: 100, requests: 2 });
  expect(resumed.used.meta).toEqual({ micros: 50, requests: 2 });
  expect(resumed.get('1-0').luna.attempts[0].hash).toBe('x');
  await expect(Journal.open(root, 'other')).rejects.toThrow();
  fs.appendFileSync(path.join(root, 'events.ndjson'), '{');
  await expect(Journal.open(root, 'plan')).rejects.toThrow();
});

it('prevents a competing writer then releases on exception', async () => {
  await expect(
    exclusive(root, async () => {
      await expect(exclusive(root, async () => 1)).rejects.toThrow(/writer/);
      throw Error('interrupted');
    })
  ).rejects.toThrow('interrupted');
  expect(await exclusive(root, async () => 2)).toBe(2);
});

it('only accepts an identical replay of a private receipt and rejects aliases', () => {
  const f = path.join(root, 'vote.json');
  put(f, { ok: 1 });
  put(f, { ok: 1 });
  expect(() => put(f, { ok: 2 })).toThrow();
  fs.linkSync(f, f + '-alias');
  expect(() => readSafe(f)).toThrow();
});
