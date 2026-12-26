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

it('distinguishes unsent commitments, unpriced sends and metered results including previous rounds', async()=>{
  const {status}=await import('../src/pair/runner.js');
  const j=await Journal.open(root,'plan',true);
  j.set('status',{level:2,groups:1,photos:1,state:'service'});
  j.set('1-0',{luna:{left:0,reserve:40,attempts:[{event:'verified',micros:3}]}});
  j.set('2-0',{
    luna:{left:2,reserve:50,attempts:[]},
    meta:{left:0,reserve:25,held:'HTTP_429',attempts:[{event:'HTTP_429',reason:'rate_limit'}]},
  });
  fs.mkdirSync(path.join(root,'level-002'));
  put(path.join(root,'level-002','order.json'),{groups:[{ids:['x']}]});
  const cap={micros:500,requests:50};
  const s=await status({plan:{root,version:2,policy:{caps:{luna:cap,meta:cap,total:cap}},pilot:[],sunk:0}},j);
  expect(s.reservations.luna).toMatchObject({billedMicros:3,pendingMicros:100,unsentMicros:100,unsentRequests:2,unpricedMicros:0});
  expect(s.reservations.meta).toMatchObject({billedMicros:0,pendingMicros:25,unsentMicros:0,unsentRequests:0,unpricedMicros:25});
  expect(s.holds[0].reason).toBe('rate_limit');
});
