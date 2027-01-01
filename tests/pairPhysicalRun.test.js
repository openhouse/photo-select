import { test, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { reply } from './helpers/pairReply.js';
import { folder } from '../src/pair/journal.js';
import { planPair, loadPlan } from '../src/pair/plan.js';
import {legacyGroups} from './helpers/legacyPair.js';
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
async function setup(count = 13, clock = {}, special = null, adaptive=false) {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pair-physical-')));
  vi.stubEnv('PHOTO_SELECT_PEOPLE_DIR', path.join(base, 'people'));
  const dir = folder(base, 'source'),
    workspace = path.join(base, 'work'),
    workingRoot = path.join(base, 'photos');
  const image = await sharp({ create: { width: 8, height: 9, channels: 3, background: 'orange' } })
    .jpeg()
    .toBuffer();
  for (let i = 0; i < count; i++) fs.writeFileSync(path.join(dir, !i && special ? special : i + '.jpg'), image);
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
    if(special) await legacyGroups(doc.plan);
    doc.plan.pilot = [];
    Object.assign(doc.plan.policy, {
      rounds: 1,
      target: 10,
      ...(adaptive&&{throughputPolicy:'adaptive',throughputFeatures:7}),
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

// Simulate a drained migration. No model request ever leaves this fixture.
async function enableLevel(workspace) {
  const { Journal } = await import('../src/pair/journal.js');
  const open = () => Journal.open(workspace, loadPlan(workspace).digest);
  const j = await open();
  j.set('launch', { digest: 'a'.repeat(64) });
  j.set('level-upgrade', { levelRecovery: true, launch: 'a'.repeat(64), stoppedTip: j.hash });
  return open;
}

test.each([true, false])('auto carries superseded exposure across a real child level, Luna %s', async failedLuna => {
  let now = Date.now(), waits = 0, failed = false;
  const { run, workspace, root, log } = await setup(5, {
    now: () => now, setTimer: (wake, delay) => setTimeout(() => { now += delay; waits++; wake(); }, 0),
  });
  const open = await enableLevel(workspace);
  const result = await run((luna, files) => {
    if (!failed && luna === failedLuna) {
      failed = true;
      return new Response('', {status: 504});
    }
  }, {retryLimit: 1});
  expect(result.state).toBe('complete');
  expect(result.level).toBe(2);
  expect(waits).toBe(1);
  expect(result.billing.pending).toBe(1);
  expect(result.retries.used).toBe(1);
  expect(log).toHaveLength(5);
  expect(log.at(-1).slice().sort()).toEqual(jpgs(root+'/_keep/_level-002'));
  expect(jpgs(root + '/_keep/_level-002')).toHaveLength(2);
  const seal = () => JSON.parse(fs.readFileSync(workspace + '/level-001/seal.json'));
  expect(seal().billing.open).toHaveLength(1);
  const first = seal();
  const ledger = await open();
  const role = failedLuna ? 'luna' : 'meta';
  expect(first.billing.open[0].bound).toBe(ledger.get('1-0')[role].reserve);
  expect((await run(() => { throw Error('unexpected send'); })).cumulative).toEqual(ledger.used);
  expect(seal()).toEqual(first);
  const { receiptBinding } = await import('../src/pair/ownership.js');
  const item = first.billing.open[0];
  const j = await open();
  j.set('settlements',{ records: [{entry:{role, attempt:item.attempt, micros:123},
    binding: receiptBinding(j,item)}] });
  const settled = await run(() => { throw Error('replay should stay local'); });
  expect(settled.billing).toMatchObject({pending:0,settledMicros:123});
  expect(settled.cumulative).toEqual(ledger.used);
  expect(seal()).toEqual(first);
  expect(log).toHaveLength(5);
});

test.each(['view_12345678901_o-2.jpg','20250101T133000123456Z-DSCF1234.jpg'])(
  'two metered label errors recover only the designated replacement for %s', async name => {
    const {run, workspace, root, log} = await setup(10, {}, name);
    const open = await enableLevel(workspace);
    let metaCalls = 0;
    const result = await run((luna, files) => {
      if (luna) return uniform(true, files, 'aside');
      metaCalls++;
      const altered = files.map(f => f.replace('_12345678901_o','').replace('123456Z','123000Z'));
      return reply(false, files, JSON.stringify({
        minutes: [{ speaker:'A', text:'Which next?' }],
        decisions: altered.map((filename,i) => ({filename, reason:'Form',
          decision: metaCalls === 2 || files[i] === name ? 'keep' : 'aside'})),
      }));
    }, {retryLimit: 1});
    expect(result.state).toBe('complete');
    expect(metaCalls).toBe(2);
    const lane = (await open()).get('1-0').meta;
    expect(lane.receipt.correction.target).toBe(name);
    expect(jpgs(root+'/_keep')).toHaveLength(10);
    expect((await run(() => {throw Error('unexpected send');})).state).toBe('complete');
    expect(log).toHaveLength(3);
    const raw = JSON.parse(fs.readFileSync(workspace+'/level-001/replies/'+lane.receipt.hash+'.json'));
    const { describeReply } = await import('../src/core/pairReadback.js');
    expect(lane.decisions.map(d=>d.filename)).toContain(name);
    expect(describeReply('meta', lane, raw, loadPlan(workspace).plan.policy))
      .toContain(name.replace('12345678901','[phone]'));
  }
);

test('a contrary second vote keeps this group open without another repeat',async()=>{
  const name='view_12345678901_o-2.jpg';
  const {run,workspace,root,log}=await setup(10,{},name);
  await enableLevel(workspace);
  let n=0;
  const read=async()=>run((luna,files)=>luna?uniform(true,files,'keep'):
    uniform(false,files.map(x=>x.replace('_12345678901_o','')),++n===1?'aside':'keep'),{retryLimit:2});
  expect((await read()).state).toBe('held');
  expect((await read()).state).toBe('held');
  expect(log).toHaveLength(3);
  expect(jpgs(root)).toHaveLength(10);
});

test('a late intact response wins before sending the funded successor', async () => {
  let now = Date.now();
  const { run, workspace, log } = await setup(5, {
    now: () => now, setTimer: (wake, delay) => setTimeout(async () => {
      const { meta } = (await open()).get('1-0');
      const late = await uniform(false, meta.wire.files, 'keep').json();
      fs.writeFileSync(path.join(workspace, 'level-001', 'replies', meta.attempts[0].hash+'.json'),
        JSON.stringify(late), { mode: 0o600 });
      now += delay;
      wake();
    }, 0),
  });
  const open = await enableLevel(workspace);
  const answer = (luna, files) => luna ? uniform(true, files, 'aside') : new Response('', {status:504});
  const result = await run(answer, {retryLimit:1});
  expect(result.state).toBe('complete');
  expect(result.retries.used).toBe(1);
  expect(result.billing.pending).toBe(0);
  expect((await open()).get('1-0').meta.attempts).toHaveLength(1);
  expect((await run(answer)).state).toBe('complete');
  expect(log).toHaveLength(2);
});

test.each(['level-001/luna.json', 'level-001/seal.json', 'level-002/order.json'])(
  'restart after publishing %s reuses both ballots and the same child', async checkpoint => {
    let now = Date.now(), first = true;
    const {run, root, workspace, log} = await setup(5, {
      now: () => now,
      setTimer: (wake, delay) => setTimeout(() => { now += delay; wake(); }, 0),
    });
    const open = await enableLevel(workspace);
    const journal = await import('../src/pair/journal.js');
    const publish = journal.put;
    const fault = vi.spyOn(journal,'put').mockImplementation((file,value) => {
      publish(file,value);
      if (file === path.join(workspace,checkpoint)) throw Error('lost checkpoint acknowledgement');
    });
    try {
      await expect(run(luna => {
        if (luna && first) { first=false; return new Response('',{status:504}); }
      },{retryLimit:1})).rejects.toThrow('lost checkpoint acknowledgement');
    } finally {
      fault.mockRestore();
    }
    const before = await open();
    const saved = before.get('level-billing-1');
    expect(saved.open).toHaveLength(1);
    expect(log).toHaveLength(3);
    const result = await run(() => undefined);
    const after = await open();
    expect(result).toMatchObject({state:'complete',level:2,billing:{pending:1},retries:{used:1}});
    expect(after.get('1-0')).toEqual(before.get('1-0'));
    expect(after.get('level-billing-1')).toEqual(saved);
    expect(log.slice(3)).toEqual([log[3],log[3]]);
    expect(log[3].slice().sort()).toEqual(jpgs(root+'/_keep/_level-002'));
    expect(jpgs(root+'/_keep/_level-002')).toEqual(jpgs(root+'/_keep/_keep'));
    expect(fs.existsSync(workspace+'/level-003')).toBe(false);
  }, 25000
);

test('adaptive queue drains on interrupt, rebuilds from the journal, and classic rollback reuses the votes',async()=>{
  const controller=new AbortController();
  const env={signal:controller.signal};
  const {run,root,log,workspace}=await setup(21,env,null,true);
  const paused=await run((luna,files)=>{controller.abort();return uniform(luna,files,'keep')});
  expect(paused.state).toBe('paused');
  expect(paused.schedule?.sending).toEqual({luna:0,meta:0});
  expect(paused.schedule.performance.retained).toBe(0);
  env.signal=new AbortController().signal;
  const result=await run((luna,files)=>uniform(luna,files,'keep'));
  expect(result.state).toBe('complete');
  expect(log.length).toBe(6);
  expect(jpgs(root+'/_keep')).toEqual(jpgs(root+'/_level-001'));
  await run(()=>{throw Error('Duplicate reading')},{'throughput-policy':'classic'});
  expect(log.length).toBe(6);
},60000);
