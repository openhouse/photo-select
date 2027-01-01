import { it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { digest } from '../src/core/anthropic.js';
import { inventory, verifyEdition, checkInventory } from '../src/pair/inputs.js';
import { withSelectionPeople } from '../src/selectionPeople.js';
import { exclusive, Journal, put } from '../src/pair/journal.js';
import {
  claimOwner,
  checkOwner,
  releaseOwner,
  unsettledAttempts,
  settleOwner,
  unresolvedAttempts,
} from '../src/pair/ownership.js';

let root, source, level, image, options;
const name = (...parts) => path.join(source, ...parts);
const bucket = (n) => name('_' + n);
const write = (s, contents) => fs.writeFileSync(s, contents, { mode: 0o600 });
const mkdir = (s) => fs.mkdirSync(s, { recursive: true, mode: 0o700 });

beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ps-ownership-')));
  source = path.join(root, 'project');
  vi.stubEnv('PHOTO_SELECT_PEOPLE_DIR', path.join(root, 'private'));
  level = bucket('level-001');
  options = { dir: source, level: 1, basis: 'catch-up', noPeople: true };
  for (const d of [level, bucket('keep'), bucket('aside')]) mkdir(d);
  image = await sharp({ create: { width: 4, height: 4, channels: 3, background: 'orange' } })
    .jpeg()
    .toBuffer();
  const manifest = {};
  for (const [n, d] of [
    ['a.jpg', source],
    ['b.jpg', bucket('keep')],
    ['c.jpg', bucket('aside')],
  ]) {
    write(path.join(level, n), image);
    write(path.join(d, n), image);
    manifest[n] = { sha256: digest(image) };
  }
  write(path.join(level, '.manifest.json'), JSON.stringify(manifest));
  write(path.join(level, '.ok'), '');
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

it('checks both physical copies and retains the original location of each unfiled and filed identity', async () => {
  const inv = await inventory(options);
  expect(inv.items.map((x) => x.location)).toEqual(['source', 'keep', 'aside']);
  expect(new Set(inv.items.map((x) => x.id)).size).toBe(3);
  expect(inv.excludedAsides).toBe(0);
  await checkInventory(inv);
  await expect(inventory({ ...options, basis: 'adopt-luna' })).rejects.toThrow();
  write(name('_keep', 'b.jpg'), Buffer.from('replaced'));
  await expect(verifyEdition(inv, [inv.items[1]])).rejects.toThrow();
  await expect(checkInventory(inv)).rejects.toThrow();
  await expect(inventory(options)).rejects.toThrow();
});

it.each(['missing', 'duplicate', 'new', 'descended', 'hard-link', 'symlink', 'billing', 'manifest'])(
  'holds a partial selection after %s',
  async (error) => {
    switch (error) {
      case 'missing':
        fs.unlinkSync(name('a.jpg'));
        break;
      case 'duplicate':
        write(name('_aside', 'a.jpg'), image);
        break;
      case 'new':
        write(name('other.jpg'), image);
        break;
      case 'descended':
        mkdir(name('_keep', '_level-002'));
        break;
      case 'billing':
        mkdir(name('_level-001', '.batch'));
        write(name('_level-001', '.batch', 'billing-pause.json'), '{}');
        break;
      case 'manifest':
        fs.unlinkSync(name('_level-001', '.manifest.json'));
        break;
      default:
        fs.unlinkSync(name('a.jpg'));
        fs[error === 'hard-link' ? 'linkSync' : 'symlinkSync'](name('_level-001', 'a.jpg'), name('a.jpg'));
    }
    await expect(inventory(options)).rejects.toThrow();
  }
);

it('detects a late predecessor event while the successor is paused', async () => {
  const file = name('_level-001', '.batch', 'jobs.ndjson');
  mkdir(path.dirname(file));
  write(file, '');
  const inv = await inventory(options);
  fs.appendFileSync(file, '{}\n');
  await expect(verifyEdition(inv)).rejects.toThrow();
});

async function example() {
  const plan = {
    generation: randomUUID(),
    version: 2,
    policy: { accounts: { luna: 'primary', meta: 'secondary' } },
    root: path.join(root, randomUUID()),
    inv: await inventory(options),
  };
  mkdir(plan.root);
  const doc = { plan, digest: digest(plan) };
  put(path.join(plan.root, 'plan.json'), doc);
  return { doc, journal: await Journal.open(plan.root, doc.digest, true) };
}

it('survives lost locks and prevents a competing plan, ordinary writes and stale reactivation', async () => {
  const { doc, journal } = await example();
  const other = await example();
  checkOwner(source);
  expect(() => checkOwner(source, doc)).toThrow();
  claimOwner(doc);
  claimOwner(doc);
  checkOwner(source, doc);
  expect(() => checkOwner(source)).toThrow();
  expect(() => checkOwner(source, other.doc)).toThrow();
  expect(() => claimOwner(other.doc)).toThrow();
  expect(() => releaseOwner(other.doc, other.journal)).toThrow();
  for (const dir of [source, bucket('keep'), level]) {
    await expect(
      withSelectionPeople({ root: dir, disabled: true, store: path.join(root, 'other-people') }, async () => 1)
    ).rejects.toThrow(/owner|paired/i);
  }
  expect(fs.existsSync(name('.photo-select-people-v1'))).toBe(false);
  expect(releaseOwner(doc, journal).state).toBe('released');
  expect(releaseOwner(doc, journal).state).toBe('released');
  checkOwner(source);
  expect(() => claimOwner(doc)).toThrow();
  claimOwner(other.doc);
  expect(() => checkOwner(source, doc)).toThrow();
  checkOwner(source, other.doc);
  releaseOwner(other.doc, other.journal);
  await expect(withSelectionPeople({ root: source, disabled: true }, async () => 1)).resolves.toBe(1);
});

it('blocks all ordinary project selectors while writer locks are held, even with another people directory', async () => {
  await exclusive(source, async () => {
    await expect(withSelectionPeople({ root: source, disabled: true }, async () => 1)).rejects.toThrow(
      /reader|writer/
    );
    await expect(withSelectionPeople({ root: bucket('keep'), disabled: true }, async () => 1)).rejects.toThrow(
      /reader|writer/
    );
  });
});

it.each([
  {},
  { event: 'uncertain' },
  { event: 'HTTP_520' },
  { event: 'verified' },
  { event: 'parse', micros: 0 },
])('does not release a group with unresolved billing %j', async (attempt) => {
  const { doc, journal } = await example();
  claimOwner(doc);
  journal.set('1-0', { luna: { reserve: 100, left: 0, attempts: [attempt] } });
  expect(() => releaseOwner(doc, journal)).toThrow();
  checkOwner(source, doc);
});

it('accepts terminal metered requests and ignores non-group records', async () => {
  const { doc, journal } = await example();
  claimOwner(doc);
  journal.set('schedule', { rates: [1, 2] });
  journal.set('1-0', { luna: { reserve: 100, left: 0, attempts: [{ event: 'verified', micros: 1 }] } });
  expect(releaseOwner(doc, journal).state).toBe('released');
});

it('recovers from a crash after recording release but before removing the writer marker', async () => {
  const { doc, journal } = await example();
  claimOwner(doc);
  const marker = path.join(
    root,
    fs.readdirSync(root).find((n) => n.startsWith('.photo-select-pair-'))
  );
  const bytes = fs.readFileSync(marker);
  releaseOwner(doc, journal);
  write(marker, bytes);
  expect(() => claimOwner(doc)).toThrow();
  expect(() => checkOwner(source, doc)).toThrow();
  expect(() => checkOwner(source)).toThrow();
  expect(releaseOwner(doc, journal).state).toBe('released');
  checkOwner(source);
});

async function replaced() {
  const { doc, journal } = await example();
  claimOwner(doc);
  const attempt = digest('attempt');
  const issue = { event: 'HTTP_520', hash: attempt };
  const result = { event: 'verified', hash: digest('replacement'), micros: 30 };
  journal.set('1-3', {
    luna: {
      reserve: 100,
      left: 0,
      attempts: [issue, result],
      receipt: { hash: result.hash },
      replacementFor: attempt,
    },
  });
  const entry = {
    role: 'luna',
    attempt,
    account: 'primary',
    outcome: 'charged',
    micros: 12,
    evidence: digest('paid receipt'),
  };
  const statement = { version: 1, plan: doc.digest, entries: [entry] };
  const file = path.join(root, 'statement.json');
  write(file, JSON.stringify(statement));
  return { doc, journal, entry, statement, file };
}

it('keeps a superseded 520 reserved until explicit provider evidence is recorded, without rewriting history', async () => {
  const { doc, journal, entry, file } = await replaced();
  expect(unsettledAttempts(journal)).toEqual([
    { key: '1-3', role: 'luna', attempt: entry.attempt, issue: 'HTTP_520' },
  ]);
  expect(() => releaseOwner(doc, journal)).toThrow();
  const before = fs.readFileSync(journal.file);
  expect(releaseOwner(doc, journal, file).state).toBe('released');
  expect(fs.readFileSync(journal.file)).toEqual(before);
  expect(journal.used.luna.micros).toBe(130);
  const record = JSON.parse(fs.readFileSync(path.join(doc.plan.root, 'released.json')));
  expect(record.entries).toEqual([entry]);
  expect(record.journal).toBe(journal.hash);
  expect(releaseOwner(doc, journal).state).toBe('released');
  const changed = { version: 1, plan: doc.digest, entries: [{ ...entry, micros: 3 }] };
  write(file, JSON.stringify(changed));
  expect(() => releaseOwner(doc, journal, file)).toThrow();
});

it('accepts confirmed non-billing only for an exact unresolved intent', async () => {
  const { doc, journal, entry, file, statement } = await replaced();
  write(file, JSON.stringify({ ...statement, entries: [{ ...entry, outcome: 'not-billed', micros: 0 }] }));
  expect(releaseOwner(doc, journal, file).state).toBe('released');
});

it.each([
  'attempt',
  'account',
  'role',
  'micros',
  'outcome',
  'evidence',
  'scope',
  'duplicate',
  'plan',
  'permissions',
  'journal',
])('retains the owner after invalid settlement %s', async (field) => {
  const { doc, journal, entry, file, statement } = await replaced();
  if (field === 'scope') statement.entries = [];
  else if (field === 'duplicate') statement.entries.push(entry);
  else if (field === 'permissions') fs.chmodSync(file, 0o644);
  else if (field === 'plan') statement.plan = digest('other');
  else if (field === 'journal')
    journal.set('1-1', { meta: { reserve: 25, left: 0, attempts: [{ hash: digest('more') }] } });
  else
    entry[field] = {
      attempt: digest('replacement'),
      account: 'other',
      role: 'meta',
      micros: 0,
      outcome: 'not-billed',
      evidence: 'x',
    }[field];
  write(file, JSON.stringify(statement));
  expect(() => releaseOwner(doc, journal, file)).toThrow();
  checkOwner(source, doc);
});

it('an abruptly retired writer still blocks the real ordinary CLI and an unapproved v1 handoff', async () => {
  const { doc, journal } = await example();
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    TMPDIR: root,
    PHOTO_SELECT_PEOPLE_DIR: path.join(root, 'new-store'),
  };
  const retired = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { exclusive } from './src/pair/journal.js';
    import { claimOwner } from './src/pair/ownership.js';
    import { loadPlan } from './src/pair/plan.js';
    const doc=loadPlan(process.argv[1]);
    await exclusive(doc.plan.inv.dir,async()=>{
      claimOwner(doc);
      process.exit(88);
    });
  `,
      doc.plan.root,
    ],
    { encoding: 'utf8', timeout: 12000, env }
  );
  expect(retired.status, retired.stderr).toBe(88);
  const { handoff } = await import('../src/pair/plan.js');
  await expect(handoff(options, async () => true, { plan: { version: 1 } })).rejects.toThrow(/paired owner/);
  const ordinary = spawnSync(
    process.execPath,
    [
      path.resolve('src/index.js'),
      '--dir',
      source,
      '--disable-photo-filter',
      '--provider',
      'ollama',
      '--ollama-base-url',
      'http://127.0.0.1:1',
    ],
    { cwd: root, encoding: 'utf8', env, timeout: 12000 }
  );
  expect(ordinary.status, ordinary.stderr).toBe(1);
  expect(ordinary.stderr).toMatch(/paired owner/);
  expect(fs.existsSync(name('.photo-select-people-v1'))).toBe(false);
  await checkInventory(doc.plan.inv);
  releaseOwner(doc, journal);
}, 30000);

it('does not let v2 fresh bypass predecessor accounting by reopening a closed ordinary archive', async () => {
  fs.renameSync(name('a.jpg'), name('_keep', 'a.jpg'));
  const fresh = { ...options, basis: 'fresh' };
  expect((await inventory(fresh)).items.length).toBe(3);
  await expect(inventory({ ...fresh, version: 2 })).rejects.toThrow(/prior|catch-up/i);
});

it.each([
  'NEEDS_REVIEW',
  'minutes-example.json',
  '.batch',
  '.photo-select-people-v1',
  '.photo-materialization',
  '_level-002',
])('does not treat a stale %s as a new v2 selection', async (marker) => {
  const dir = path.join(root, 'clean');
  mkdir(dir);
  write(path.join(dir, 'fresh.jpg'), image);
  const fresh = { ...options, basis: 'fresh', dir, version: 2 };
  const initial = await inventory(fresh);
  await checkInventory(initial);
  write(path.join(dir, marker), marker.startsWith('.photo-select') ? 'disabled' : 'test');
  await expect(inventory(fresh)).rejects.toThrow(/prior|catch-up/i);
  await expect(checkInventory(initial)).rejects.toThrow();
});

it('holds an outstanding legacy review before granting takeover', async () => {
  write(name('NEEDS_REVIEW'), 'a.jpg review');
  await expect(inventory(options)).rejects.toThrow(/review/);
});

it('resolves case-insensitive volume aliases to the same durable owner after the OS lock drops', async () => {
  const { doc, journal } = await example();
  claimOwner(doc);
  const alias = path.join(root, 'PROJECT');
  if (!fs.existsSync(alias)) fs.symlinkSync(source, alias, 'dir');
  expect(() => checkOwner(alias)).toThrow(/paired owner/);
  expect(() => checkOwner(alias, doc)).not.toThrow();
  releaseOwner(doc, journal);
});
it('settles a superseded attempt without refunding prior reservations, survives restart, and releases once', async () => {
  const { doc, journal, file, entry } = await replaced();
  expect(settleOwner(doc, journal, file).state).toBe('settled');
  const restored = await Journal.open(doc.plan.root, doc.digest);
  expect(unresolvedAttempts(restored)).toHaveLength(0);
  expect(restored.used.luna.micros).toBe(130);
  expect(() => releaseOwner(doc, restored, file)).toThrow();
  expect(releaseOwner(doc, restored).settled).toBe(1);
  expect(releaseOwner(doc, restored).settled).toBe(1);
  expect(() => settleOwner(doc, restored, file)).toThrow();
  expect(() => claimOwner(doc)).toThrow();
  expect(JSON.parse(fs.readFileSync(path.join(doc.plan.root, 'released.json'))).entries).toEqual([entry]);
});
it('settlement cannot quiet an in-flight or unreplaced attempt or a changed receipt', async () => {
  const { doc, journal, file } = await replaced();
  const row = structuredClone(journal.get('1-3'));
  const original = structuredClone(row);
  delete row.luna.attempts[0].event;
  journal.set('1-3', row);
  expect(() => settleOwner(doc, journal, file)).toThrow();
  expect(() => releaseOwner(doc, journal, file)).toThrow();
  journal.set('1-3', {
    luna: { ...original.luna, receipt: null, attempts: original.luna.attempts.slice(0, 1) },
  });
  expect(() => settleOwner(doc, journal, file)).toThrow();
  journal.set('1-3', original);
  settleOwner(doc, journal, file);
  journal.set('1-3', { luna: { ...original.luna, receipt: { hash: digest('changed') } } });
  expect(() => unresolvedAttempts(journal)).toThrow();
  expect(() => releaseOwner(doc, journal)).toThrow();
});
it('requires only later unpriced debits when releasing a settled owner', async () => {
  const { doc, journal, file, entry, statement } = await replaced();
  settleOwner(doc, journal, file);
  const other = { ...entry, account: 'secondary', role: 'meta', attempt: digest('new-intent') };
  journal.set('2-1', {
    meta: { reserve: 100, left: 0, attempts: [{ hash: other.attempt, event: 'uncertain' }] },
  });
  expect(unresolvedAttempts(journal).map((a) => a.attempt)).toEqual([other.attempt]);
  expect(() => releaseOwner(doc, journal, file)).toThrow();
  write(file, JSON.stringify({ ...statement, entries: [other] }));
  expect(releaseOwner(doc, journal, file).settled).toBe(2);
  expect(releaseOwner(doc, journal).settled).toBe(2);
  expect(JSON.parse(fs.readFileSync(path.join(doc.plan.root, 'released.json'))).entries).toEqual([
    entry,
    other,
  ]);
});
it('holds a confirmed debit above the reserved charge for review before continuing', async () => {
  const { doc, journal, file, entry, statement } = await replaced();
  write(file, JSON.stringify({ ...statement, entries: [{ ...entry, micros: 101 }] }));
  expect(() => settleOwner(doc, journal, file)).toThrow(/reserve/);
  expect(unresolvedAttempts(journal)).toHaveLength(1);
});
