import { expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { digest } from '../src/core/anthropic.js';
import { PAIR_PROFILE, readWire } from '../src/core/pairWire.js';
import { Journal, put } from '../src/pair/journal.js';
import { reply } from './helpers/pairReply.js';
import { describeReply, progress, compact } from '../src/core/pairReadback.js';
import { follow, withReadback } from '../scripts/pair-readback.mjs';

const now = 1800000000000,
  files = ['one.jpg', 'two.jpg'];
const policy = { curators: ['A'], renderer: { identity: 'passthrough' }, profile: PAIR_PROFILE, caps: { total: { micros: 1500000000 } } };
const status = { level: 1, state: 'started', photos: 23, groups: 3 };
const schedule = { level: 1, time: now, backlog: { luna: 100, meta: 200 }, rates: { luna: 0.01, meta: 0.1 }, pauses: {} };
const attempt = (id, micros) => ({ responseId: id, micros, event: 'verified' });
it('uses joined photographs, slower queue, per-reader measured costs and excludes adopted work', () => {
  const rows = new Map();
  for (let i = 0; i < 6; i++)
    rows.set(
      '1-' + i,
      compact({
        luna: { adopted: i === 0, receipt: { hash: 'ok' }, attempts: [attempt('l' + i, 10000)] },
        meta: { receipt: { hash: 'ok' }, attempts: [attempt('m' + i, 5000)] },
        ...(i === 0 && { joined: { buckets: { both: [1], luna: [2], meta: [], neither: [3] } } }),
      }),
    );
  rows.set(
    '1-6',
    compact({
      luna: { held: 'invalid', attempts: [{ ...attempt('bad', 10000), event: 'invalid' }] },
      meta: { attempts: [{ time: 1 }], reserve: 99999999, left: 1 },
    }),
  );
  const state = { rows, status, schedule, policy, imageHolds: 10, full: true };
  const out = progress(state, now);
  expect(out).toContain('3 / 23');
  expect(out).toContain('13.04%');
  expect(out).toContain('2h 47m');
  expect(out).toContain('$0.09');
  expect(out).toContain('$2.09');
  expect(out).toMatch(/review/i);
  expect(progress({ ...state, full: false }, now)).not.toContain('$2.09');
  rows.set(
    '1-5',
    compact({
      meta: { receipt: {hash:'ok'}, attempts:[attempt('m5',5000)] },
      luna: {
        receipt: { hash: 'ok' },
        attempts: [
          { ...attempt('parse', 10000), event: 'parse' },
          { ...attempt('ok', 10000), event: 'retry_recovered' },
        ],
      },
    }),
  );
  expect(progress(state, now)).toContain('$0.10');
  rows.set('2-0', compact({ luna: { receipt: { hash: 'ok' }, attempts: [attempt('ok', 10000)] } }));
  expect(progress(state, now)).toContain('partial');
  rows.delete('2-0');
  for (const changes of [{ level: 2 }, { time: now - 400000 }, { pauses: { meta: 'service' } }, { rates: {} }])
    expect(progress({ ...state, schedule: { ...schedule, ...changes } }, now)).not.toContain('2h 47m');
  rows.set('1-7', compact({ meta: { held: 'HTTP_520', attempts: [{ event: 'HTTP_520' }] } }));
  expect(progress(state, now)).toContain('forecast unavailable');
});

it('tails committed bytes, replays both models and never reads a held or duplicated reply as accepted', async () => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'readback-'));
  try {
    const plan = { root, policy, inv: { items: files.map((filename) => ({ filename, people: ['B', 'C'] })) } },
      id = digest(plan);
    put(root + '/plan.json', { plan, digest: id });
    const j = await Journal.open(root, id, true),
      dir = root + '/level-001/replies';
    fs.mkdirSync(dir, { recursive: true });
    j.set('status', status);
    const view = follow(root);
    await view.poll();
    const row = {};
    for (const role of ['luna', 'meta']) {
      const body = {
        minutes: [
          { speaker: 'B', text: 'First\x1b[2J turn b@example.org' },
          { speaker: 'A', text: 'Second turn?' },
        ],
        decisions: files.map((filename, i) => ({ filename, decision: i ? 'aside' : 'keep', reason: 'Light' })),
      };
      const raw = await reply(role === 'luna', files, JSON.stringify(body)).json();
      const wire = { role, model_sha256: digest(PAIR_PROFILE[role].model), files, roster: ['A', 'B', 'C'], requestHash: digest(role) };
      const hash = digest([role]),
        rawHash = digest(raw);
      const receipt = { hash, rawHash, requestHash: wire.requestHash };
      const answer = readWire(wire, raw);
      row[role] = {
        left: 0,
        reserve: 5000,
        receipt,
        wire,
        decisions: body.decisions,
        attempts: [{ hash, rawHash, micros: answer.costMicros, event: 'verified', responseId: digest([role, raw.id]) }],
      };
      put(dir + '/' + hash + '.json', raw);
      j.set('1-0', row);
      const text = await view.poll();
      expect(text).toContain(PAIR_PROFILE[role].effort);
      expect(text).toContain('B (2 photos, 1 exact turn)');
      expect(text).toContain('C (2 photos, 0 exact turns)');
      expect(text).toMatch(/First.*Second/s);
      expect(text).toMatch(/KEEP.*one.jpg.*Light.*ASIDE.*two.jpg/s);
      expect(text).not.toMatch(/\x1b\[2J|b@example/);
      expect(() => describeReply(role, row[role], { ...raw, id: 'changed' }, policy)).toThrow();
    }
    row.joined = { buckets: { both: [1], luna: [], meta: [], neither: [2] } };
    j.set('1-0', row);
    const join = await view.poll();
    expect(join).toContain('Both');
    expect(join).not.toContain('First');
    j.set('1-1', { luna: { held: 'invalid', attempts: [], left: 0, reserve: 0 } });
    expect(await view.poll()).toMatch(/held/i);
    expect(await follow(root).poll()).not.toContain('First');
    let log = '';
    const next = ['resume', '--workspace', root, '--approve', 'preserved'];
    await withReadback(['resume', '--readback', ...next.slice(1)], async args => {
      expect(args).toEqual(next);
      j.set('1-2', { meta:row.meta });
    }, { isTTY: true, write: s => { log += s; } });
    expect(log.match(/First/g)).toHaveLength(1);
    expect(log).toContain('Group 3');
    expect(log).not.toContain('Group 1');
    expect(await view.poll()).toContain('Group 3');
    fs.appendFileSync(j.file, '[');
    expect(await view.poll()).toBe('');
    fs.appendFileSync(j.file, ']\n');
    fs.writeFileSync(j.tip, JSON.stringify({ hash: 'invalid', bytes: j.bytes + 3 }));
    await expect(view.poll()).rejects.toThrow();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
