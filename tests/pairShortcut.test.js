import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setTimeout as wait } from 'node:timers/promises';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import { reply } from './helpers/pairReply.js';
import { shortcut } from '../src/pair/shortcut.js';
import { exclusive } from '../src/pair/journal.js';

vi.setConfig({ testTimeout: 30000 });
let root, dir, args, env, run, sent, out;
beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'paired-cli-')));
  vi.stubEnv('PHOTO_SELECT_PEOPLE_DIR', path.join(root, 'indexes'));
  dir = path.join(root, 'test photos');
  fs.mkdirSync(dir);
  const jpg = await sharp({ create: { width: 10, height: 10, channels: 3, background: 'gray' } })
    .jpeg()
    .toBuffer();
  for (let i = 0; i < 37; i++) fs.writeFileSync(path.join(dir, i + '.jpg'), jpg);
  fs.writeFileSync(path.join(root, 'notes.md'), 'An exhibition.');
  args = [
    '--model',
    'gpt-6-luna',
    '--reasoning-effort',
    'max',
    '--second-model',
    'muse-ember-1.1',
    '--second-reasoning-effort',
    'xhigh',
    '--selection',
    'union',
    '--workers',
    '4',
    '--schedule',
    'auto',
    '--budget-usd',
    '10',
    '--curators',
    'A, B',
    '--no-people',
    '--verbose',
    '--context',
    path.join(root, 'notes.md'),
  ];
  sent = [];
  out = [];
  env = {
    home: root,
    key: 'fixture',
    out: { isTTY: true, write: (s) => out.push(s) },
    fetcher: async (url, init) => {
      const b = JSON.parse(init.body),
        luna = url.includes('api.openai.com');
      const files = (luna ? b.input.at(-1) : b.messages[1]).content
        .filter((c) => c.text?.startsWith('{"filename"'))
        .map((c) => JSON.parse(c.text).filename);
      sent.push({ luna, files });
      return reply(luna, files);
    },
  };
  run = (...extra) => shortcut(['--dir', dir, ...args, ...extra], env);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(root, { recursive: true, force: true });
});

it('resolves caller paths and an implicit --dir through the ordinary shell without creating state', async () => {
  const command = path.resolve('photo-select-here.sh');
  const shell = (...xs) =>
    spawnSync('bash', [command, ...xs], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, HOME: root, NVM_DIR: root },
    });
  const r = shell(...args.slice(0, -1), '../notes.md', '--preflight');
  expect(r.status, r.stderr).toBe(0);
  expect(JSON.parse(r.stdout)).toMatchObject({ state: 'fresh', preflight: true });
  expect(fs.existsSync(path.join(root, '.local'))).toBe(false);
  for (const k of ['--second-model', '--second-reasoning-effort', '--selection', '--schedule']) {
    const failed = shell(k, 'bad', '--preflight');
    expect(failed.status).not.toBe(0);
    expect(failed.stderr).toContain('Paired');
  }
});
it('refuses implicit adoption of previous single-model work', async () => {
  fs.mkdirSync(path.join(dir, '_keep'));
  await expect(run('--preflight')).rejects.toThrow(/catch-up/i);
  await expect(run()).rejects.toThrow(/catch-up/i);
  expect(sent).toEqual([]);
});

it('remembers a plan, detects busy writers, and holds changes and missing plans without sending', async () => {
  const { workspace, state } = await run();
  expect(state).toBe('HOLD');
  const plan = path.join(workspace, 'plan.json');
  expect(fs.existsSync(plan)).toBe(true);
  expect((await run('--preflight')).state).toBe('planned');
  expect((await exclusive(workspace, () => run('--preflight'))).state).toBe('active');
  args[args.indexOf('10')] = '1000';
  await expect(run()).rejects.toThrow();
  args[args.indexOf('1000')] = '10';
  fs.writeFileSync(args.at(-1), 'Edited.');
  await expect(run()).rejects.toThrow();
  fs.writeFileSync(args.at(-1), 'An exhibition.');
  fs.unlinkSync(plan);
  await expect(run()).rejects.toThrow();
  expect(sent).toEqual([]);
});

it.each([true, false])('resumes between readers without repeating a request (valid first reply = %s)', async (valid) => {
  // With a single slot we can stop exactly between the two provider replies.
  args[args.indexOf('4')] = '1';
  const actions = [];
  env.ask = async (action) => {
    actions.push(action);
    return action === 'review' ? '' : 'yes';
  };
  const hold = await run();
  expect(hold.state).toBe('HOLD');
  expect(hold.reviewDigest).toMatch(/^[a-f0-9]{64}$/);
  expect(actions).toEqual(['takeover', 'pilot', 'review']);
  expect(sent).toHaveLength(6);
  const review = path.join(root, 'review.json');
  fs.writeFileSync(
    review,
    JSON.stringify({
      reviewDigest: hold.reviewDigest,
      blind: true,
      untouched: true,
      independent: true,
      evidenceSha256: 'a'.repeat(64),
      reviewed: 10,
      extraUsd: 1,
      baseline: 5,
      random: 5,
      paired: 6,
    }),
    { mode: 0o600 }
  );
  if (!valid) {
    const send = env.fetcher;
    env.fetcher = async (...args) => {
      const response = await send(...args);
      if (sent.length !== 7) return response;
      const {luna,files} = sent.at(-1);
      return reply(luna, files.slice(1));
    };
  }
  const controller = new AbortController();
  env.signal = controller.signal;
  env.progress = () => controller.abort();
  const paused = await run('--review', review);
  expect(paused.state).toBe('paused');
  expect(sent).toHaveLength(7);
  expect(actions.at(-1)).toBe('run');
  delete env.signal;
  delete env.progress;
  delete env.ask;
  expect(await run('--preflight')).toMatchObject({state:'resume',heldGroups:valid ? 0 : 1});
  if (!valid) {
    expect((await run()).state).toBe('held');
    expect(sent).toHaveLength(8);
    expect(sent[6].luna).not.toBe(sent[7].luna);
    expect((await run()).state).toBe('HOLD');
    expect(sent).toHaveLength(8);
    expect((await run('--retry-limit','1','--preflight')).state).toBe('resume');
    expect((await run('--retry-limit','1')).state).toBe('HOLD');
    expect(sent).toHaveLength(8);
    env.ask = async (action, text) => {
      expect(action).toBe('retry');
      expect(text).toMatch(/billed/);
      return 'yes';
    };
    const result = await run('--retry-limit','1');
    expect(result.state).toBe('complete');
    expect(result.retries).toEqual({limit:1,used:1});
    expect(sent).toHaveLength(11);
    expect(sent[8]).toEqual(sent[6]);
    return;
  }
  out.length = 0;
  expect((await run()).state).toBe('complete');
  expect(out.join('')).toMatch(/Who appears next/);
  // Four Level 1 groups, then the eight survivors in a single Level 2 group.
  expect(sent).toHaveLength(10);
  expect(new Set(sent.map((x) => JSON.stringify(x))).size).toBe(10);
  // Reproduce the last lock outliving the final journal entry.
  const { retry } = await exclusive(hold.workspace, async () => {
    const retry = run();
    await wait(35);
    return { retry };
  });
  expect((await retry).state).toBe('complete');
  expect((await run()).state).toBe('complete');
  expect(sent).toHaveLength(10);
});

it('discovers a previously owned v2 workspace once and honors a journal hold even on a paused pilot', async () => {
  const { Journal } = await import('../src/pair/journal.js');
  const { loadPlan } = await import('../src/pair/plan.js');
  const { rememberOwned } = await import('../src/pair/project.js');
  env.ask = async (action) => (action === 'takeover' ? 'yes' : '');
  const { workspace } = await run();
  const alt = path.join(root, 'new-home');
  fs.mkdirSync(alt);
  env.home = alt;
  await expect(run('--preflight')).rejects.toThrow(/owner/);
  expect((await run('--preflight', '--workspace', workspace)).state).toBe('pilot');
  expect(fs.readdirSync(alt)).toEqual([]);
  await exclusive(workspace, () => rememberOwned(workspace, alt));
  expect((await run('--preflight')).state).toBe('pilot');
  const j = await Journal.open(workspace, loadPlan(workspace).digest);
  j.set('status', { state: 'paused', level: 1, groups: 4, photos: 37 });
  j.set('1-0', { luna: { reserve: 100, left: 0, attempts: [{ hash: 'f'.repeat(64) }] } });
  env.ask = async () => 'yes';
  expect((await run()).next).toMatch(/reconcile/);
  expect(sent).toEqual([]);
});

it('keeps the standalone read-only summary usable and detects policy changes', async () => {
  env.ask = async (action) => (action === 'review' ? '' : 'yes');
  const { workspace } = await run();
  const r = spawnSync(
    'bash',
    ['photo-select-here.sh', 'pair', 'readback', '--workspace', workspace, '--summary'],
    { encoding: 'utf8', env: { ...process.env, HOME: root, NVM_DIR: root } }
  );
  expect(r.status, r.stderr).toBe(0);
  expect(r.stdout).toContain('pilot-complete');
  expect(r.stdout).not.toContain('Who appears next');
  const policy = JSON.parse(fs.readFileSync(path.join(workspace, 'plan.json'))).plan.policyPath;
  fs.appendFileSync(policy, ' ');
  await expect(run('--preflight')).rejects.toThrow(/policy/);
  expect(sent).toHaveLength(6);
});

it('preserves tag-derived curators in the private display and freezes the edition between invocations', async () => {
  args.splice(args.indexOf('--no-people'), 1);
  vi.stubEnv('PHOTO_FILTER_API_BASE', 'http://127.0.0.1:3000/');
  const lookup = vi.fn(async (_, init) => {
    const files = JSON.parse(init.body).filenames;
    return Response.json({
      meta: { schemaVersion: 1, corpusSha256: 'a'.repeat(64), sourceCount: files.length },
      data: files.map((filename) => ({
        filename,
        resolvedFilename: filename,
        status: 'exact',
        people: ['Guest'],
      })),
    });
  });
  vi.stubGlobal('fetch', lookup);
  expect((await run('--preflight')).people).toBe(true);
  expect(lookup).not.toHaveBeenCalled();
  env.ask = async (action) => (action === 'review' ? '' : 'yes');
  const hold = await run();
  expect(hold.reviewDigest).toBeTruthy();
  expect(out.join('')).toMatch(/Additional curators from people tags.*Guest/);
  lookup.mockClear();
  expect((await run()).reviewDigest).toBe(hold.reviewDigest);
  expect(lookup).not.toHaveBeenCalled();
  expect(sent).toHaveLength(6);
});

it('allows corrected limits after an unsuccessful local plan without creating a second project', async () => {
  const i = args.indexOf('10');
  args[i] = '0.01';
  await expect(run()).rejects.toThrow(/reserve/);
  args[i] = '10';
  expect((await run()).state).toBe('HOLD');
  expect((await run('--preflight')).state).toBe('planned');
  expect(sent).toEqual([]);
});

it('pins original filenames and rolls into a backed-up Finder child', async () => {
  args.push('--level-recovery','auto');
  const capture = env.fetcher, directed = [];
  env.fetcher = (url,init) => {
    if (init.body.includes('archival clue')) directed.push(url);
    return capture(url,init);
  };
  expect(await run('--preflight')).toMatchObject({
    state:'fresh',levelRecovery:'auto',workingRoot:dir+' — Photo Select',
  });
  expect(sent).toEqual([]);
  expect(fs.existsSync(dir+' — Photo Select')).toBe(false);
  env.ask = async action => action === 'review' ? '' : 'yes';
  const hold = await run();
  expect(hold.reviewDigest).toBeTruthy();
  const review = path.join(root, 'review.json');
  fs.writeFileSync(review, JSON.stringify({reviewDigest:hold.reviewDigest, blind:true, untouched:true,
    independent:true,evidenceSha256:'c'.repeat(64),reviewed:10,extraUsd:1,baseline:5,random:5,paired:6}),{mode:0o600});
  const end = await run('--review',review);
  expect(end.state).toBe('complete');
  expect(sent.every(x=>x.files.every(f=>fs.existsSync(path.join(dir,f))))).toBe(true);
  expect(end.level).toBeGreaterThan(1);
  expect(directed).toHaveLength(0);
  expect(fs.readdirSync(end.workingRoot+'/_level-001')).toHaveLength(37);
  expect(fs.readdirSync(end.workingRoot+'/_keep/_level-002').every(x=>/^\d+\.jpg$/.test(x))).toBe(true);
  const count=sent.length;
  expect((await run()).state).toBe('complete');
  expect(sent.length).toBe(count);
});

it('resumes a saved late ballot with no replacement grant after a service stop', async () => {
  args.push('--level-recovery','auto');
  env.ask = async action => action === 'review' ? '' : 'yes';
  const hold = await run();
  const review = path.join(root,'review.json');
  fs.writeFileSync(review,JSON.stringify({reviewDigest:hold.reviewDigest,blind:true,untouched:true,
    independent:true,evidenceSha256:'c'.repeat(64),reviewed:10,extraUsd:1,baseline:5,random:5,paired:6}),{mode:0o600});
  const send = env.fetcher;
  let lost = false;
  env.fetcher = async (url,init) => {
    if (!lost && !url.includes('api.openai.com')) {
      lost=true;
      return new Response('',{status:504});
    }
    return send(url,init);
  };
  const stopped = await run('--review',review);
  expect(stopped.state).toBe('service');
  expect(stopped.retries).toEqual({limit:0,used:0});
  const { Journal, put } = await import('../src/pair/journal.js');
  const j = await Journal.open(hold.workspace,stopped.digest);
  const row=[...j.rows.values()].find(row=>row.meta?.held==='HTTP_504');
  const {attempts,wire}=row.meta;
  expect(wire.canonicalFilenames).toBe(true);
  expect(wire.filenameEdition).toBe(2);
  const files=wire.files;
  put(path.join(hold.workspace,'level-001','replies',attempts[0].hash+'.json'),await reply(false,files).json());
  const atStop=sent.length;
  expect(await run('--preflight')).toMatchObject({state:'resume'});
  const result=await run();
  expect(result.state).toBe('complete');
  expect(result.retries).toEqual({limit:0,used:0});
  expect(result.billing.pending).toBe(0);
  expect(sent.slice(atStop)).toHaveLength(4);
}, 45000);

it.each([true,false])('pins cache recovery in a reviewed plan or an offline upgrade (new = %s)',async fresh=>{
  if(fresh)args.push('--cache-recovery','auto');
  // With a single slot we can stop exactly between the two provider replies.
  args[args.indexOf('4')] = '1';
  const actions = [];
  env.ask = async (action) => {
    actions.push(action);
    return action === 'review' ? '' : 'yes';
  };
  const hold = await run();
  expect(hold.state).toBe('HOLD');
  expect(hold.reviewDigest).toMatch(/^[a-f0-9]{64}$/);
  expect(actions).toEqual(['takeover', 'pilot', 'review']);
  expect(sent).toHaveLength(6);
  const review = path.join(root, 'review.json');
  fs.writeFileSync(
    review,
    JSON.stringify({
      reviewDigest: hold.reviewDigest,
      blind: true,
      untouched: true,
      independent: true,
      evidenceSha256: 'a'.repeat(64),
      reviewed: 10,
      extraUsd: 1,
      baseline: 5,
      random: 5,
      paired: 6,
    }),
    { mode: 0o600 }
  );
  const controller = new AbortController();
  env.signal = controller.signal;
  env.progress = () => controller.abort();
  const paused = await run('--review', review);
  expect(paused.state).toBe('paused');
  expect(sent).toHaveLength(7);
  expect(actions.at(-1)).toBe('run');
  delete env.signal;
  delete env.progress;
  delete env.ask;

  const {main}=await import('../src/pair/cli.js');
  const {release}=await import('../src/pair/speakerUpgrade.js');
  const {workspace}=hold;
  if(!fresh) {
    const tip=JSON.parse(fs.readFileSync(workspace+'/tip.json')).hash;
    const plan=JSON.parse(fs.readFileSync(workspace+'/plan.json')).digest;
    const flags=['upgrade','--workspace',workspace,'--workers','1','--cache-recovery','auto',
      '--release',release(),'--approve',plan,'--stopped-tip',tip];
    const p=await main([...flags,'--dry-run'],env);
    expect(p).toMatchObject({state:'upgrade-preview',level:1,cacheRecovery:true,cachePolicy:{attempts:3}});
    await expect(main([...flags,'--accept-preview','0'.repeat(64)],env)).rejects.toThrow();
    expect((await main([...flags,'--accept-preview',p.previewDigest],env)).state).toBe('upgraded');
  }
  expect(await run('--preflight')).toMatchObject({state:'resume',cacheRecovery:'auto'});
  expect(sent).toHaveLength(7);
  expect(await run()).toMatchObject({state:'complete',cacheRecovery:'auto'});
  expect(sent).toHaveLength(10);
},30000);
