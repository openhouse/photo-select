import { it, expect, beforeEach, afterEach, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import { reply } from './helpers/pairReply.js';
import { main } from '../src/pair/cli.js';

vi.setConfig({ testTimeout: 30000, hookTimeout: 15000 });
let root, source, ws, config, plan, terms, attempts, env, flags;
const call = (cmd, ...args) => main([cmd, '--workspace', ws, ...args], env);
const approve = (cmd, d, ...args) => call(cmd, '--approve', d, ...args);
const send = (cmd, d, ...args) => approve(cmd, d, ...terms, ...args);
const json = (file, obj) => fs.writeFileSync(file, JSON.stringify(obj), { mode: 0o600 });
beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v2-pair-')));
  vi.stubEnv('PHOTO_SELECT_PEOPLE_DIR', path.join(root, 'people'));
  source = path.join(root, 'photos');
  ws = path.join(root, 'work');
  fs.mkdirSync(source);
  const img = await sharp({ create: { width: 12, height: 10, channels: 3, background: 'gray' } })
    .jpeg()
    .toBuffer();
  for (let i = 0; i < 23; i++) fs.writeFileSync(path.join(source, i + '.jpg'), img);
  config = {
    version: 2,
    accounts: { luna: 'l', meta: 'm' },
    budgetUsd: 10,
    requestLimit: 32,
    workers: { luna: 3, meta: 2, shared: 3 },
    rounds: 1,
    pilot: { groups: 1, budgetUsd: 1, requestLimit: 4 },
    editorial: { minGain: 1, maxExtraUsd: 10, maxReviews: 50 },
  };
  flags = [
    '--dir',
    source,
    '--policy',
    path.join(root, 'terms.json'),
    '--schedule',
    'auto',
    '--basis',
    'fresh',
    '--no-people',
    '--curators',
    'A, B',
  ];
  plan = async (...more) => {
    json(flags[3], config);
    return call('plan', ...flags, ...more);
  };
  terms = ['--accept-private-inputs', '--accept-retention', '--allow-cold', '--allow-repair'];
  attempts = [];
  env = {
    key: 'fixture',
    fetcher: async (url, init) => {
      const b = JSON.parse(init.body),
        luna = url.includes('api.openai.com');
      const files = (luna ? b.input.at(-1) : b.messages[1]).content
        .filter((c) => c.text?.startsWith('{"filename"'))
        .map((c) => JSON.parse(c.text).filename);
      attempts.push({ luna, files });
      return reply(luna, files);
    },
  };
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});
const confirm = '--confirm-editorial-review';
const good = {
  blind: true,
  untouched: true,
  independent: true,
  evidenceSha256: 'a'.repeat(64),
  reviewed: 40,
  extraUsd: 2,
  baseline: 8,
  random: 9,
  paired: 11,
};
async function decision(reviewDigest, values = good) {
  const file = path.join(root, 'review.json');
  json(file, { ...values, reviewDigest });
  return send('approve', reviewDigest, confirm, '--review', file);
}
async function prepare() {
  const p = await plan();
  expect(p.version).toBe(2);
  expect((await call('ready')).state).toBe('HOLD');
  await approve('takeover', p.digest);
  const pilot = await call('ready');
  expect(pilot.state).toBe('PILOT_ONLY');
  return { p, pilot };
}
async function tested() {
  const { p, pilot } = await prepare();
  await send('pilot', pilot.pilotDigest);
  const review = await call('ready');
  expect(review.state).toBe('HOLD');
  expect(review.reviewDigest).toMatch(/^[a-f0-9]{64}$/);
  return { p, pilot, review };
}
it('takes over only on authority, runs a bounded pilot and consumes it once across two levels', async () => {
  config.rounds = 2;
  const { p, pilot } = await prepare();
  await expect(send('run', p.digest, confirm)).rejects.toThrow();
  await expect(approve('pilot', pilot.pilotDigest)).rejects.toThrow();
  expect(attempts).toHaveLength(0);
  await send('pilot', pilot.pilotDigest);
  expect(attempts).toHaveLength(2);
  const { reviewDigest } = await call('ready');
  await expect(decision(reviewDigest, { ...good, paired: 9 })).rejects.toThrow();
  await decision(reviewDigest);
  const ready = await call('ready');
  expect(ready.state).toBe('READY');
  expect(ready.launchDigest).not.toBe(p.digest);
  expect(ready.command).toContain(ready.launchDigest);
  await expect(send('run', p.digest, confirm)).rejects.toThrow();
  const done = await send('run', ready.launchDigest, confirm);
  expect(done.level).toBe(2);
  expect(done.votes.luna).toBe(1);
  expect(attempts).toHaveLength(8);
  expect(new Set(attempts.map((x) => JSON.stringify(x))).size).toBe(8);
  await expect(send('run', ready.launchDigest, confirm)).rejects.toThrow();
  await send('resume', ready.launchDigest, confirm);
  expect(attempts).toHaveLength(8);
  await expect(approve('release', p.digest)).rejects.toThrow();
  await approve('release', p.digest, '--acknowledge-prior-spend');
  await expect(send('resume', ready.launchDigest, confirm)).rejects.toThrow();
});
it('binds the pilot to the provider accounts, evidence, tariff and source policy', async () => {
  const { pilot, review } = await tested();
  await expect(send('pilot', pilot.pilotDigest)).rejects.toThrow();
  env.key = 'different';
  expect((await call('ready')).state).toBe('HOLD');
  await expect(decision(review.reviewDigest)).rejects.toThrow();
  env.key = 'fixture';
  await decision(review.reviewDigest);
  const r = await call('ready');
  json(flags[3], { ...config, budgetUsd: 999 });
  expect((await call('ready')).state).toBe('HOLD');
  await expect(send('run', r.launchDigest, confirm)).rejects.toThrow();
  expect(attempts).toHaveLength(2);
});
it('refuses changed raw pilot evidence before another send', async () => {
  const { review } = await tested();
  await decision(review.reviewDigest);
  const r = await call('ready');
  const dir = path.join(ws, 'level-001', 'replies');
  json(path.join(dir, fs.readdirSync(dir)[0]), {});
  expect((await call('ready')).state).toBe('HOLD');
  await expect(send('run', r.launchDigest, confirm)).rejects.toThrow();
  expect(attempts).toHaveLength(2);
});
it('refuses invalid policy limits, prevents a no-policy shortcut and supports a clean rollback', async () => {
  config.workers.shared = 10;
  await expect(plan()).rejects.toThrow();
  config.workers.shared = 2;
  config.pilot.budgetUsd = 20;
  await expect(plan()).rejects.toThrow();
  config.pilot.budgetUsd = 1;
  const { p } = await prepare();
  await expect(
    main(['plan', '--workspace', ws + '2', '--basis', 'fresh', '--no-people', '--dir', source])
  ).rejects.toThrow();
  expect((await approve('release', p.digest)).state).toBe('released');
  await expect(approve('takeover', p.digest)).rejects.toThrow();
  expect(attempts).toHaveLength(0);
});
it('reserves a 520, never repeats it automatically and never promotes unresolved work', async () => {
  const { pilot, p } = await prepare();
  const old = env.fetcher;
  env.fetcher = async (...a) => (a[0].includes('meta.ai') ? new Response('', { status: 520 }) : old(...a));
  await send('pilot', pilot.pilotDigest);
  const r = await call('ready');
  expect(r.state).toBe('HOLD');
  expect(r.command).toBeUndefined();
  await expect(approve('release', p.digest, '--acknowledge-prior-spend')).rejects.toThrow();
  expect(attempts).toHaveLength(1);
});
it('cannot silently plan a seed-only long-context pilot or underfund its subset', async () => {
  const context = path.join(root, 'book');
  fs.writeFileSync(context, 'a shared source paragraph. '.repeat(900));
  await expect(plan('--context', context)).rejects.toThrow(/probe/);
  config.pilot.groups = 2;
  await expect(plan('--context', context)).rejects.toThrow(/reserve/);
  config.pilot.budgetUsd = 2;
  config.pilot.requestLimit = 8;
  const a = await plan('--context', context);
  expect(a.pilotGroups).toBe(2);
  expect(a.pilotBound.requests).toBe(8);
  expect(a.pilotBound.micros).toBe(1036204);
  expect(attempts).toHaveLength(0);
});
it('prices remaining capacity at pilot rates and refuses impossible Level 1 request counts', async () => {
  config.requestLimit = 6;
  const { pilot } = await prepare();
  await send('pilot', pilot.pilotDigest);
  const result = await call('ready');
  expect(result.state).toBe('HOLD');
  expect(result.next).toContain('request');
  expect(result.remaining.meta.requests).toBe(2);
  expect(result.command).toBeUndefined();
  expect(attempts).toHaveLength(2);
});
it('records the original liability after a specific replacement and debits it once', async () => {
  config.pilot = { groups: 1, budgetUsd: 2, requestLimit: 8 };
  const { pilot } = await prepare();
  const old = env.fetcher;
  env.fetcher = async (...a) => (a[0].includes('meta.ai') ? new Response('', { status: 520 }) : old(...a));
  const stopped = await send('pilot', pilot.pilotDigest);
  env.fetcher = old;
  const attempt = stopped.holds[0].attempt;
  const done = await send('pilot', pilot.pilotDigest, '--replace', attempt);
  expect(done.state).toBe('pilot-complete');
  expect(done.unsettled).toEqual([expect.objectContaining({ role: 'meta', attempt })]);
  expect(done.reservations.meta.pendingMicros).toBe(95801);
  expect(done.cumulative.meta.requests).toBe(2);
  expect((await call('ready')).next).toMatch(/settle/);
  const proof = path.join(root, 'bill.json');
  json(proof, {
    version: 1,
    plan: done.digest,
    entries: [
      { role: 'meta', attempt, account: 'm', outcome: 'not-billed', micros: 0, evidence: 'b'.repeat(64) },
    ],
  });
  expect((await approve('settle', done.digest, '--settlement', proof)).state).toBe('settled');
  expect((await call('ready')).reviewDigest).toBeTruthy();
  expect((await call('status')).reservations.meta.pendingMicros).toBe(95801);
  json(path.join(ws, 'level-001', 'replies', attempt + '.json'), { id: 'late' });
  expect((await call('ready')).next).toMatch(/late pilot reply/);
  expect(attempts).toHaveLength(2);
});

// Use the production entry point in a separate process, with every request
// intercepted locally. The simulated API writes one durable receipt per call.
it('recovers interrupted pilot and full launch from real CLI processes without a second charge', () => {
  const fixture = path.join(root, 'transport.mjs'),
    log = path.join(root, 'requests.ndjson');
  fs.writeFileSync(
    fixture,
    [
      "import fs from 'node:fs';",
      'const move=fs.renameSync;',
      "fs.renameSync=(a,b)=>{move(a,b);if(process.env.KILL_AT&&b.includes(process.env.KILL_AT))process.kill(process.pid,'SIGKILL')};",
      'const reply=' + reply.toString() + ';',
      'let serial=process.pid*100;',
      'globalThis.fetch=async(url,req)=>{',
      "const body=JSON.parse(req.body), luna=url.includes('api.openai.com');",
      "const files=(luna ? body.input.at(-1) : body.messages[1]).content.filter(x=>x.text?.startsWith('{')).map(x=>JSON.parse(x.text).filename);",
      "fs.appendFileSync(process.env.ATTEMPTS,JSON.stringify({luna,files})+'\\n');",
      'return reply(luna,files);};',
    ].join('\n')
  );
  function cli(command, args = [], kill = '', status = 0) {
    const proc = spawnSync(
      process.execPath,
      ['--import', fixture, 'src/index.js', 'pair', command, '--workspace', ws, ...args],
      {
        env: {
          PATH: process.env.PATH,
          HOME: root,
          PHOTO_SELECT_PEOPLE_DIR: path.join(root, 'people'),
          OPENAI_API_KEY: 'fixture',
          META_API_KEY: 'fixture',
          DOTENV_CONFIG_PATH: path.join(root, 'unset'),
          ATTEMPTS: log,
          KILL_AT: kill,
        },
        encoding: 'utf8',
        timeout: 20000,
      }
    );
    if (kill) {
      expect(proc.signal, proc.stderr).toBe('SIGKILL');
      return;
    }
    expect(proc.status, proc.stderr).toBe(status);
    return JSON.parse(proc.stdout);
  }
  config.workers = { luna: 1, meta: 1, shared: 1 };
  json(flags[3], config);
  const p = cli('plan', flags);
  const give = ['--approve', p.digest];
  cli('takeover', give, '.photo-select-pair-');
  cli('takeover', give);
  const pilot = ['--approve', cli('ready').pilotDigest, ...terms];
  cli('pilot', pilot, '/level-001/replies/');
  expect(cli('pilot', pilot).state).toBe('pilot-complete');
  const { reviewDigest } = cli('ready', [], '', 2);
  const record = path.join(root, 'accept.json');
  json(record, { ...good, reviewDigest });
  cli('approve', ['--approve', reviewDigest, ...terms, confirm, '--review', record]);
  const start = ['--approve', cli('ready').launchDigest, ...terms, confirm];
  cli('run', start, '/level-001/votes/1.json');
  cli('resume', start, '/level-001/seal.json');
  expect(cli('resume', start).state).toBe('complete');
  expect(cli('status').filedGroups).toBe(3);
  const lines = fs.readFileSync(log, 'utf8').trim().split('\n');
  expect(lines.length).toBe(6);
  expect(new Set(lines).size).toBe(6);
}, 90000);
it('counts a metered probe even when it takes a parse repair to recover the vote', async () => {
  const book = path.join(root, 'context');
  fs.writeFileSync(book, 'A shared history. '.repeat(1200));
  flags.push('--context', book);
  config.pilot = { groups: 2, budgetUsd: 2, requestLimit: 8 };
  const { pilot } = await prepare();
  const fetcher = env.fetcher;
  let count = 0;
  env.fetcher = async (...args) => {
    const response = await fetcher(...args);
    if (!args[0].includes('openai.com')) return response;
    const raw = await response.json();
    count++;
    raw.usage.input_tokens = 12000;
    raw.usage.input_tokens_details = {
      cached_tokens: count === 1 ? 0 : 11000,
      cache_write_tokens: count === 1 ? 11000 : 0,
    };
    if (count === 2) raw.output[0].content[0].text = '{';
    return Response.json(raw);
  };
  const done = await send('pilot', pilot.pilotDigest);
  expect(done.state).toBe('pilot-complete');
  expect(done.readers.luna.recovered).toBe(1);
  const info = await call('ready');
  expect(info.reviewDigest, info.next).toBeTruthy();
  expect(info.observed.luna).toBe(2);
  expect(info.cumulative.luna.requests).toBe(3);
});

it('requires eligible pilot routes before proposing a recursive takeover', async () => {
  const { pilotSelection } = await import('../src/core/pairPolicy.js');
  const recurse = { recurse: true, pilot: { groups: 3 } };
  const prior = { proof: {} };
  expect(() => pilotSelection([prior, prior], recurse, true)).toThrow(/recursive/);
  expect(() => pilotSelection([prior, {}, prior], recurse, true)).toThrow(/probe/);
  expect(pilotSelection([prior, prior], { ...recurse, recurse: false }, true)).toEqual([0, 1]);
  expect(pilotSelection([prior, {}, {}], recurse, true)).toEqual([1, 2, 0]);
});

it('salvages a complete vote with missing minutes on both full readers, including on replay', async () => {
  const { review } = await tested();
  await decision(review.reviewDigest);
  const { launchDigest } = await call('ready');
  const old = env.fetcher;
  env.fetcher = async (...args) => {
    const envelope = await (await old(...args)).json();
    const m = envelope.output?.[0].content[0] ?? envelope.choices[0].message;
    const key = m.text ? 'text' : 'content';
    const { decisions } = JSON.parse(m[key]);
    m[key] = JSON.stringify({ decisions });
    return Response.json(envelope);
  };
  const result = await send('run', launchDigest, confirm);
  expect(result.filedGroups).toBe(3);
  expect(result.readers.luna.localRecoveries + result.readers.meta.localRecoveries).toBe(4);
  expect((await send('resume', launchDigest, confirm)).filedGroups).toBe(3);
  expect(attempts).toHaveLength(6);
});

it('pins a cross-run allowance, debits the failed call, and stops before the next round until settlement', async () => {
  const { review } = await tested();
  await decision(review.reviewDigest);
  const { launchDigest } = await call('ready');
  const old = env.fetcher;
  const cold = [];
  env.fetcher = async (...args) => {
    if (args[0].includes('meta.ai') && !cold.length) {
      cold.push(args[1].body);
      return new Response('', {status:504});
    }
    return old(...args);
  };
  let clock = Date.now();
  env.now = () => clock;
  env.setTimer = (wake, delay) => setTimeout(() => { clock += delay; wake(); }, 1);
  const done = await send('run', launchDigest, confirm, '--retry-limit', '1');
  expect(done.state).toBe('settlement-required');
  expect(done.retries).toEqual({limit:1, used:1});
  expect(done.filedGroups).toBe(3);
  expect(done.unsettled).toHaveLength(1);
  expect(done.cumulative.meta.requests).toBe(4);
  expect(done.reservations.meta.pendingMicros).toBe(95801);
  const {attempt} = done.unsettled[0];
  await expect(send('resume', launchDigest, confirm, '--retry-limit', '2')).rejects.toThrow(/limit/i);
  const proof = path.join(root, 'bill.json');
  json(proof, {version:1,plan:done.digest,entries:[
    {role:'meta',attempt,account:'m',outcome:'not-billed',micros:0,evidence:'b'.repeat(64)}
  ]});
  await approve('settle', done.digest, '--settlement', proof);
  const again = await send('resume', launchDigest, confirm);
  expect(again.unsettled).toEqual([]);
  expect(again.retries).toEqual({limit:1, used:1});
  expect(attempts).toHaveLength(6);
});

it('reaches a missing Level 2 vote on resume without rebilling the sealed level', async () => {
  config.rounds = 2;
  const { review } = await tested();
  await decision(review.reviewDigest);
  const { launchDigest } = await call('ready');
  const old = env.fetcher;
  let failed = 0;
  env.fetcher = async (...args) => {
    if (attempts.length >= 6 && args[0].includes('meta.ai') && !failed++) {
      return new Response('', {status:504});
    }
    return old(...args);
  };
  let time = Date.now();
  env.now = () => time;
  env.setTimer = (wake, delay) => setTimeout(() => { time += delay; wake(); }, 1);
  const before = await send('run', launchDigest, confirm);
  expect(before.level).toBe(2);
  expect(before.holds).toHaveLength(1);
  const seal = path.join(ws,'level-001','seal.json');
  const prior = fs.readFileSync(seal,'utf8');
  const done = await send('resume',launchDigest,confirm,'--retry-limit','1');
  expect(done.level).toBe(2);
  expect(done.state).toBe('settlement-required');
  expect(done.filedGroups).toBe(1);
  expect(done.retries).toEqual({limit:1,used:1});
  expect(fs.readFileSync(seal,'utf8')).toBe(prior);
  expect(attempts).toHaveLength(8);
});

it('carries both metered attempts into the Luna proof after a conflicting reading', async () => {
  const { review } = await tested();
  await decision(review.reviewDigest);
  const { launchDigest } = await call('ready');
  const old = env.fetcher;
  let first = true;
  env.fetcher = async (...args) => {
    const res = await old(...args);
    if (!first || !args[0].includes('openai.com')) return res;
    first = false;
    const data = await res.json(), part = data.output[0].content[0], val = JSON.parse(part.text);
    val.decisions.push({...val.decisions[0],decision:'aside'});
    part.text = JSON.stringify(val);
    return Response.json(data);
  };
  const done = await send('run',launchDigest,confirm,'--retry-limit','1');
  expect(done.retries).toEqual({limit:1,used:1});
  expect(done.unsettled).toEqual([]);
  expect(done.filedGroups).toBe(3);
  const proof = JSON.parse(fs.readFileSync(path.join(ws,'level-001','luna.json')));
  expect(proof.groups.reduce((n,g)=>n+g.spentMicros,0)).toEqual(done.cumulative.luna.micros);
  expect(proof.groups.filter(g=>g.repair)).toHaveLength(1);
  await send('resume',launchDigest,confirm);
  expect(attempts).toHaveLength(7);
});
