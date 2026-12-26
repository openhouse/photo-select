import { test, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { reply } from './helpers/pairReply.js';
import { folder } from '../src/pair/journal.js';
import { planPair, loadPlan } from '../src/pair/plan.js';
import { execute } from '../src/pair/runner.js';
import { ALLOCATION_DEFAULTS } from '../src/core/pairAllocation.js';

let base;
const jpgs = (d) =>
  fs
    .readdirSync(d)
    .filter((n) => n.endsWith('.jpg'))
    .sort();
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(base, { recursive: true, force: true });
});
async function setup(count = 13, clock = {}) {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pair-physical-')));
  vi.stubEnv('PHOTO_SELECT_PEOPLE_DIR', path.join(base, 'people'));
  const dir = folder(base, 'source'),
    workspace = path.join(base, 'work'),
    workingRoot = path.join(base, 'photos');
  const image = await sharp({ create: { width: 8, height: 9, channels: 3, background: 'orange' } })
    .jpeg()
    .toBuffer();
  for (let i = 0; i < count; i++) fs.writeFileSync(path.join(dir, i + '.jpg'), image);
  await planPair(
    {
      dir,
      workspace,
      basis: 'fresh',
      'no-people': true,
      curators: 'A, B',
      'budget-usd': '8',
      'request-limit': '64',
      'luna-account': 'a',
      'meta-account': 'b',
    },
    {}
  );
  const log = [];
  async function run(answer, opts = {}) {
    const doc = loadPlan(workspace);
    doc.plan.version = 2;
    doc.plan.pilot = [];
    Object.assign(doc.plan.policy, {
      rounds: 1,
      target: 10,
      sharedWorkers: 2,
      workers: { luna: 1, meta: 1 },
      allocation: ALLOCATION_DEFAULTS,
      schedule: 'auto',
    });
    const env = {
      ...clock,
      workingRoot,
      key: 'test',
      validateOwnership: () => {},
      hostPressure: () => null,
      fetcher: async (url, req) => {
        const luna = url.includes('openai.com'),
          body = JSON.parse(req.body);
        const names = (luna ? body.input.at(-1) : body.messages[1]).content
          .filter((x) => x.text?.startsWith('{"filename"'))
          .map((x) => JSON.parse(x.text).filename);
        log.push(names);
        return answer(luna, names, log.length) ?? reply(luna, names);
      },
    };
    return execute(doc, 'resume', opts, env);
  }
  return { run, root: workingRoot, log, dir, workspace, image };
}
const uniform = (luna, files, decision) =>
  reply(
    luna,
    files,
    JSON.stringify({
      minutes: [{ speaker: 'A', text: 'Which next?' }],
      decisions: files.map((filename) => ({ filename, decision, reason: 'Form' })),
    })
  );
test('moves only joined votes, archives every real level, descends below ten and stops on all keeps', async () => {
  const { run, root, dir, log } = await setup();
  const result = await run((luna, files, n) => {
    if (n === 1) expect(jpgs(root + '/_level-001')).toEqual(jpgs(dir));
    if (n > 4) expect(jpgs(root)).toHaveLength(0);
  });
  expect(result.state).toBe('complete');
  expect(result.level).toBe(3);
  expect(jpgs(root + '/_aside')).toHaveLength(9);
  expect(jpgs(root + '/_keep/_level-002')).toHaveLength(4);
  expect(jpgs(root + '/_keep/_aside')).toHaveLength(2);
  expect(jpgs(root + '/_keep/_keep/_level-003')).toHaveLength(2);
  expect(jpgs(root + '/_keep/_keep/_keep')).toHaveLength(2);
  expect(jpgs(root + '/_keep')).toHaveLength(0);
  expect(jpgs(dir)).toHaveLength(13);
  expect(
    (
      await run(() => {
        throw Error('repeated');
      })
    ).state
  ).toBe('complete');
  expect(log.length).toBe(8);
});
test('a held group remains direct, its peers move, and a restart never replays the hold', async () => {
  const { run, root, log } = await setup();
  const answer = (luna, files, n) =>
    n === 1 ? reply(luna, files, JSON.stringify({ minutes: [], decisions: [] })) : undefined;
  expect((await run(answer)).state).toBe('held');
  expect(jpgs(root)).toEqual([...log[0]].sort());
  expect(jpgs(root + '/_level-001')).toHaveLength(13);
  const n = log.length;
  expect((await run(answer)).state).toBe('held');
  expect(log.length).toBe(n);
  expect(fs.existsSync(root + '/_keep/_level-002')).toBe(false);
});
test('archives new arrivals and requires their own digest without touching the old group', async () => {
  const { run, root, log, image } = await setup(3);
  const aside = (luna, files, n) => {
    if (n === 1) fs.writeFileSync(path.join(root, 'late.jpg'), image);
    return uniform(luna, files, 'aside');
  };
  const first = await run(aside);
  expect(first.state).toBe('intake-review-required');
  expect(first.intake.hold).toMatch(/^[0-9a-f]{64}$/);
  expect(jpgs(root)).toEqual(['late.jpg']);
  expect(jpgs(root + '/_level-001')).toHaveLength(4);
  const done = await run(aside, { 'approve-intake': first.intake.hold });
  expect(done.state).toBe('complete');
  expect(done.photos).toBe(4);
  expect(jpgs(root + '/_aside')).toHaveLength(4);
  expect(log.slice(2)).toEqual([['late.jpg'], ['late.jpg']]);
  expect((await run(aside)).state).toBe('complete');
  expect(log).toHaveLength(4);
});
test('a lost acknowledgement after an exclusive move resumes the same group locally', async () => {
  const { run, root, log, workspace } = await setup(5);
  const aside = (luna, files) => uniform(luna, files, 'aside');
  const native = await import('../src/storage/native.js');

  const rename = native.renameExclusive;
  const fault = vi.spyOn(native, 'renameExclusive').mockImplementationOnce(async (src, dst) => {
    await rename(src, dst);
    throw Error('simulated crash after rename');
  });
  try {
    await expect(run(aside)).rejects.toThrow('simulated crash');
  } finally {
    fault.mockRestore();
  }
  expect(jpgs(root + '/_aside')).toHaveLength(1);
  expect((await run(aside)).state).toBe('complete');
  expect(log).toHaveLength(2);
  expect(jpgs(root + '/_aside')).toHaveLength(5);
});
test('a conflicting destination is preserved and never treated as a completed decision', async () => {
  const { run, root, log } = await setup(3);
  await expect(
    run((luna, files, n) => {
      if (n === 1) fs.writeFileSync(path.join(root, '_aside', files[0]), 'other');
      return uniform(luna, files, 'aside');
    })
  ).rejects.toThrow();
  expect(fs.readFileSync(path.join(root, '_aside', log[0][0]), 'utf8')).toBe('other');
  expect(jpgs(root)).toHaveLength(3);
  expect(jpgs(root + '/_level-001')).toHaveLength(3);
});

async function authorizeHeld(workspace) {
  const { Journal } = await import('../src/pair/journal.js');
  const j = await Journal.open(workspace, loadPlan(workspace).digest);
  const row = j.get('1-0');
  const attempts = [row.meta.attempts.at(-1).hash];
  j.set('recovery-upgrade', { attempts });
  return { row, used: j.used, open: () => Journal.open(workspace, loadPlan(workspace).digest) };
}

test('recovers a complete ballot locally, replays readback and files the union without rebilling', async () => {
  const { run, workspace, root, log } = await setup(5);
  const result = await run((luna, files) => luna ? uniform(true, files, 'aside') :
    reply(false, files, JSON.stringify({
      minutes: [{ speaker: 'Not on roster', text: 'Take these.' }],
      decisions: files.map(filename => ({filename,decision:'keep',reason:'Motion'})),
    })));
  expect(result.state).toBe('complete');
  expect(result.readers.meta.localRecoveries).toBe(1);
  const { Journal } = await import('../src/pair/journal.js');
  const open = () => Journal.open(workspace, loadPlan(workspace).digest);
  const first = await open(), row = first.get('1-0'), used = first.used;
  expect(first.get('recovery-upgrade')).toBeUndefined();
  for (let i=0; i<2; i++) {
    const recovered = await run(() => { throw Error('Unexpected send'); });
    expect(recovered.state).toBe('complete');
    const j = await open();
    expect(j.used).toEqual(used);
    const { luna, meta } = j.get('1-0');
    expect(luna).toEqual(row.luna);
    expect(meta.attempts).toEqual(row.meta.attempts);
    expect(meta.receipt.recovery).toBeTruthy();
    const raw = JSON.parse(fs.readFileSync(workspace+'/level-001/replies/'+meta.receipt.hash+'.json'));
    const {describeReply}=await import('../src/core/pairReadback.js');
    expect(describeReply('meta',meta,raw,loadPlan(workspace).plan.policy)).toContain('Recovered');
  }
  expect(log).toHaveLength(2);
  expect(jpgs(root+'/_keep')).toHaveLength(5);
  expect(jpgs(root+'/_level-001')).toHaveLength(5);
});
test.each(['partial','missing','fails-again'])('one authorized replacement preserves other reader and debt, %s',async kind=>{
  // Restart against the real journal, advancing only the service cooldown clock.
  const waits = [];
  let now = Date.now();
  const {run,workspace,root,log}=await setup(5, {
    now: () => now,
    setTimer: (wake, delay) => setTimeout(() => {
      waits.push(delay);
      now += delay;
      wake();
    }, 0),
  });
  const first=await run((luna,files)=>{
    if(luna)return uniform(true,files,'aside');
    return kind==='missing'?new Response('',{status:504}):uniform(false,files.slice(1),'keep');
  });
  expect(first.state).toBe(kind==='missing'?'service':'held');
  const {row,used,open}=await authorizeHeld(workspace);
  const again=async()=>run((luna,files)=>{
    expect(luna).toBe(false);
    expect(files).toEqual(row.meta.wire.files);
    return kind==='fails-again'?reply(false,files,'{'):uniform(false,files,'keep');
  });
  for(let i=0;i<2;i++){
    const x=await again();
    expect(x.state).toBe(kind==='fails-again'?'held':kind==='missing'?'settlement-required':'complete');
    const j=await open();
    const {meta,luna}=j.get('1-0');
    expect(luna).toEqual(row.luna);
    expect(meta.attempts[0]).toEqual(row.meta.attempts[0]);
    expect(meta.wire).toEqual(row.meta.wire);
    expect(meta.attempts).toHaveLength(2);
    expect(meta.replacementFor).toBe(meta.attempts[0].hash);
    expect(j.used.meta.requests).toBe(used.meta.requests+1);
    expect(j.used.meta.micros).toBe(used.meta.micros+meta.attempts[1].micros);
    expect(jpgs(root+'/_keep')).toHaveLength(kind==='fails-again'?0:5);
  }
  expect(waits).toEqual(kind === 'missing' ? [30000] : []);
  expect(log).toHaveLength(3);
});
