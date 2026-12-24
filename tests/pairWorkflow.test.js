import { it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import sharp from 'sharp';
import { main } from '../src/pair/cli.js';

let root, source, workspace, flags, approve, transport, attempts;
beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pair-work-')));
  source = path.join(root, 'source');
  workspace = path.join(root, 'duo');
  fs.mkdirSync(source);
  const photo = await sharp({ create: { width: 12, height: 9, channels: 3, background: 'orange' } })
    .jpeg()
    .toBuffer();
  for (let i = 0; i < 13; i++) fs.writeFileSync(path.join(source, i + '.jpg'), photo);
  flags = [
    '--dir',
    source,
    '--workspace',
    workspace,
    '--basis',
    'fresh',
    '--no-people',
    '--curators',
    'A, B',
    '--budget-usd',
    '4',
    '--request-limit',
    '12',
    '--luna-account',
    'test-a',
    '--meta-account',
    'test-b',
    '--no-recurse',
  ];
  approve = [
    '--workspace',
    workspace,
    '--accept-private-inputs',
    '--accept-retention',
    '--allow-cold',
    '--allow-repair',
    '--confirm-editorial-review',
  ];
  attempts = [];
  transport = {
    key: 'synthetic-key',
    fetcher: async (url, req) => {
      const body = JSON.parse(req.body);
      const luna = url.includes('api.openai.com');
      const files = (luna ? body.input.at(-1) : body.messages[1]).content
        .filter((x) => x.text?.startsWith('{"filename"'))
        .map((x) => JSON.parse(x.text).filename);
      attempts.push({ luna, files });
      return reply(luna, files);
    },
  };
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
let serial = 0;
function reply(luna, files, override) {
  const content =
    override ??
    JSON.stringify({
      minutes: [{ speaker: 'A', text: 'Who appears next?' }],
      decisions: files.map((filename, i) => ({
        filename,
        decision: i === (luna ? 0 : 1) ? 'keep' : 'aside',
        reason: 'Spacing',
      })),
    });
  return Response.json(
    luna
      ? {
          id: 'resp_' + ++serial,
          model: 'gpt-6-luna',
          status: 'completed',
          service_tier: 'flex',
          output: [{ type: 'message', content: [{ type: 'output_text', text: content }] }],
          usage: {
            input_tokens: 1000,
            output_tokens: 100,
            input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
          },
        }
      : {
          id: 'm' + ++serial,
          model: 'muse-ember-1.1',
          choices: [{ finish_reason: 'stop', message: { content } }],
          usage: { prompt_tokens: 1000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 0 } },
        }
  );
}
async function plan(args = flags) {
  const p = await main(['plan', ...args]);
  approve.push('--approve', p.digest);
  return p;
}

it('plans offline, requires exact consent, joins only matched groups and restarts without new charges', async () => {
  const p = await plan();
  expect(p.photos).toBe(13);
  expect(p.groups).toBe(2);
  expect(attempts).toEqual([]);
  await expect(main(['run', ...approve.slice(0, -2)], transport)).rejects.toThrow();
  const result = await main(['run', ...approve], transport);
  expect(result.state).toBe('complete');
  expect(result.votes).toEqual({ luna: 2, meta: 2, neither: 9, both: 0 });
  for (const a of attempts)
    expect(attempts.find((b) => b.luna !== a.luna && b.files.length === a.files.length).files).toEqual(a.files);
  expect(attempts.length).toBe(4);
  expect((await main(['resume', ...approve], transport)).state).toBe('complete');
  expect(attempts.length).toBe(4);
  expect(fs.readdirSync(source).length).toBe(13);
  expect(JSON.stringify(await main(['status', '--workspace', workspace]))).not.toContain('.jpg');
});

it('holds a 520 without repeating it, permits other groups and binds replacement to its attempt', async () => {
  await plan();
  const normal = transport.fetcher;
  let first = true;
  transport.fetcher = async (url, req) => {
    const res = await normal(url, req);
    if (first && url.includes('meta.ai')) {
      first = false;
      return new Response('', { status: 520 });
    }
    return res;
  };
  const held = await main(['run', ...approve], transport);
  expect(held.state).toBe('held');
  expect(held.filedGroups).toBe(1);
  expect(attempts).toHaveLength(4);
  const again = await main(['resume', ...approve], transport);
  expect(attempts).toHaveLength(4);
  expect(again.holds).toHaveLength(1);
  const done = await main(['resume', ...approve, '--replace', again.holds[0].attempt], transport);
  expect(done.state).toBe('complete');
  expect(attempts).toHaveLength(5);
  expect(attempts[4].luna).toBe(false);
});

it('refuses to dispatch when the pair ceiling cannot cover both readers', async () => {
  flags[flags.indexOf('--budget-usd') + 1] = '0.20';
  await plan();
  expect((await main(['run', ...approve], transport)).state).toBe('budget');
  expect(attempts.length).toBe(0);
});

it('rejects added files, aliases and a changed source context before dispatch', async () => {
  const file = path.join(root, 'secret.txt');
  fs.writeFileSync(file, 'private');
  await expect(
    main(['plan', ...flags.map((x) => (x === workspace ? path.join(source, 'inside') : x))])
  ).rejects.toThrow();
  await plan([...flags, '--context', file]);
  fs.writeFileSync(file, 'revised');
  await expect(main(['run', ...approve], transport)).rejects.toThrow();
  fs.writeFileSync(file, 'private');
  fs.copyFileSync(path.join(source, '0.jpg'), path.join(source, 'extra.jpg'));
  await expect(main(['run', ...approve], transport)).rejects.toThrow();
  expect(attempts.length).toBe(0);
});

it('routes the real launcher without injecting an implicit selection folder', () => {
  const run = (...args) =>
    spawnSync(path.resolve('photo-select-here.sh'), ['pair', ...args], {
      cwd: root,
      env: { PATH: process.env.PATH, HOME: root },
      encoding: 'utf8',
    });
  const p = run('plan', ...flags);
  expect(p.stderr).not.toContain('private');
  expect(p.status, p.stderr).toBe(0);
  expect(JSON.parse(p.stdout).photos).toBe(13);
  const s = run('status', '--workspace', workspace);
  expect(s.status, s.stderr).toBe(0);
  expect(JSON.parse(s.stdout).state).toBe('planned');
  expect(run('run', '--workspace', workspace, '--github-all').status).not.toBe(0);
}, 20000);

it('reuses released headroom when two cold reservations cannot coexist', async () => {
  flags[flags.indexOf('--budget-usd') + 1] = '0.55';
  await plan();
  const result = await main(['run', ...approve], transport);
  expect(result.state).toBe('complete');
  expect(attempts).toHaveLength(4);
});

it('allows one charged parse repair, holds a second failure and never retries invalid votes', async () => {
  await plan();
  const normal = transport.fetcher;
  transport.fetcher = async (url, req) => {
    const res = await normal(url, req);
    const { luna, files } = attempts.at(-1);
    if (!luna) return reply(false, files, files.length === 10 ? '{' : '{}');
    return res;
  };
  const result = await main(['run', ...approve], transport);
  expect(result.state).toBe('held');
  expect(result.readers.meta.attempted).toBe(3);
  expect(result.holds.map((x) => x.issue).sort()).toEqual(['invalid', 'parse']);
  expect(result.holds.find((x) => x.issue === 'parse').repair.type).toBe('repair_suggestion');
  expect(fs.existsSync(path.join(workspace, 'level-001', 'seal.json'))).toBe(false);
  await main(['resume', ...approve], transport);
  expect(attempts).toHaveLength(5);
});

it('re-evaluates only joint keeps and respects the bounded level count', async () => {
  await plan([...flags.slice(0, -1), '--rounds', '2']);
  const res = await main(['run', ...approve], transport);
  expect(res.state).toBe('round-limit');
  expect(res.level).toBe(2);
  expect(res.photos).toBe(4);
  expect(res.filedGroups).toBe(1);
  const seal = (n) => JSON.parse(fs.readFileSync(path.join(workspace, 'level-00' + n, 'seal.json')));
  expect(seal(2).previous).toBe(seal(1).digest);
  expect(new Set([...seal(2).keep, ...seal(2).aside])).toEqual(new Set(seal(1).keep));
  expect(attempts).toHaveLength(6);
  expect((await main(['resume', ...approve], transport)).state).toBe('round-limit');
  expect(attempts).toHaveLength(6);
});

it('drains both lanes on stop and verifies raw evidence before resuming', async () => {
  flags.push('--luna-workers', '1', '--meta-workers', '1');
  const ac = new AbortController();
  await plan();
  const t = transport.fetcher;
  const paused = await main(['run', ...approve], {
    ...transport,
    signal: ac.signal,
    fetcher: async (...args) => {
      const res = await t(...args);
      if (attempts.length === 2) ac.abort();
      return res;
    },
  });
  expect(paused.state).toBe('paused');
  expect(attempts).toHaveLength(2);
  const dir = path.join(workspace, 'level-001', 'replies');
  const f = path.join(dir, fs.readdirSync(dir)[0]);
  const keep = fs.readFileSync(f);
  fs.writeFileSync(f, '{}');
  await expect(main(['resume', ...approve], transport)).rejects.toThrow();
  expect(attempts).toHaveLength(2);
  fs.writeFileSync(f, keep);
  const done = await main(['resume', ...approve], transport);
  expect(done.state).toBe('complete');
  expect(attempts).toHaveLength(4);
});

it('prevents an ambiguous resume from repeating either paid call after process death', async () => {
  flags.push('--luna-workers', '1', '--meta-workers', '1');
  await plan();
  const fixture = path.join(root, 'kill.mjs');
  fs.writeFileSync(fixture, "globalThis.fetch=async()=>{process.kill(process.pid,'SIGKILL')};");
  const proc = spawnSync(process.execPath, ['--import', fixture, 'src/index.js', 'pair', 'run', ...approve], {
    env: {
      PATH: process.env.PATH,
      HOME: root,
      OPENAI_API_KEY: 'synthetic-key',
      META_API_KEY: 'synthetic-key',
      DOTENV_CONFIG_PATH: path.join(root, 'unset'),
    },
    encoding: 'utf8',
    timeout: 15000,
  });
  expect(proc.signal, proc.stderr).toBe('SIGKILL');
  const result = await main(['resume', ...approve], transport);
  expect(result.state).toBe('held');
  expect(result.holds[0].issue).toBe('uncertain');
  expect(attempts.length + result.holds.length).toBe(4);
}, 25000);

it('pauses immediately on unknown metering and retains the full reservation', async () => {
  flags.push('--luna-workers', '1', '--meta-workers', '1');
  await plan();
  const original = transport.fetcher;
  transport.fetcher = async (url, req) => {
    const raw = await (await original(url, req)).json();
    if (url.includes('meta.ai')) delete raw.usage;
    return Response.json(raw);
  };
  const res = await main(['run', ...approve], transport);
  expect(res.state).toBe('meter');
  expect(res.cumulative.meta.micros).toBe(95801);
  expect(attempts.length).toBeLessThanOrEqual(2);
});

it('refuses same-source concurrent planning and unrelated or repeated options', async () => {
  for (const pair of [['--github-all'], ['--no-people'], ['--budget-usd', '0'], ['--field-notes']])
    await expect(main(['plan', ...flags, ...pair])).rejects.toThrow();
  const { exclusive } = await import('../src/pair/journal.js');
  await exclusive(source, () => expect(main(['plan', ...flags])).rejects.toThrow(/writer/));
});

it('recovers from one malformed response without duplicating its other reader', async () => {
  await plan();
  const t = transport.fetcher;
  let first = true;
  transport.fetcher = async (url, req) => {
    const res = await t(url, req);
    if (first && url.includes('meta.ai')) {
      first = false;
      return reply(false, attempts.at(-1).files, '{');
    }
    return res;
  };
  const result = await main(['run', ...approve], transport);
  expect(result.state).toBe('complete');
  expect(result.readers.meta.recovered).toBe(1);
  expect(result.readers.luna.attempted).toBe(2);
  expect(result.cumulative.meta.requests).toBe(3);
});

it('pauses when a probe misses the large shared prefix and sends no reader after the miss', async () => {
  const context = path.join(root, 'long.md');
  fs.writeFileSync(context, 'A quiet meeting. '.repeat(300));
  for (let i = 13; i < 31; i++) fs.copyFileSync(path.join(source, '0.jpg'), path.join(source, i + '.jpg'));
  await plan([...flags, '--context', context]);
  const t = transport.fetcher;
  let sent = 0;
  transport.fetcher = async (url, req) => {
    const raw = await (await t(url, req)).json();
    if (url.includes('openai.com')) {
      raw.usage.input_tokens = 5500;
      raw.usage.input_tokens_details.cache_write_tokens = sent++ === 0 ? 5000 : 0;
    }
    return Response.json(raw);
  };
  const held = await main(['run', ...approve], transport);
  expect(held.state).toBe('cache');
  expect(sent).toBe(2);
  expect(held.readers.luna.cacheMeasured).toBe(2);
  expect(fs.existsSync(path.join(workspace, 'level-001', 'seal.json'))).toBe(false);
});

it('claims the ordinary writer lock even for a first selection without a pin', async () => {
  const { handoff } = await import('../src/pair/plan.js');
  const { withSelectionPeople } = await import('../src/selectionPeople.js');
  const before = fs.readdirSync(source);
  await handoff({ dir: source, level: 1, basis: 'fresh' }, async () => {
    await expect(withSelectionPeople({ root: source, disabled: true }, async () => 1)).rejects.toThrow(
      /reader/
    );
  });
  expect(fs.readdirSync(source)).toEqual(before);
});

// Kill just after atomic publication, before the caller can record its next transition.
it.each(['replies', 'votes', 'seal.json'])(
  'resumes after death publishing %s without resending either response',
  async (boundary) => {
    flags.push('--luna-workers', '1', '--meta-workers', '1');
    await plan();
    const fixture = path.join(root, 'crash.mjs'),
      file = path.join(root, 'attempts.ndjson');
    fs.writeFileSync(
      fixture,
      [
        "import fs from 'node:fs';",
        'const move=fs.renameSync;',
        'let count=0;',
        "fs.renameSync=(a,b)=>{move(a,b);if(b.includes('/level-001/'+process.env.BOUNDARY) && (++count===2||process.env.BOUNDARY!=='replies'))process.kill(process.pid,'SIGKILL')};",
        'const reply=' + reply.toString() + ';',
        'let serial=100;',
        'globalThis.fetch=async(url,req)=>{',
        "const body=JSON.parse(req.body), luna=url.includes('api.openai.com');",
        "const files=(luna ? body.input.at(-1) : body.messages[1]).content.filter(x=>x.text?.startsWith('{')).map(x=>JSON.parse(x.text).filename);",
        "fs.appendFileSync(process.env.ATTEMPTS,JSON.stringify({luna,files})+'\\n');",
        'return reply(luna,files);};',
      ].join('\n')
    );
    const proc = spawnSync(process.execPath, ['--import', fixture, 'src/index.js', 'pair', 'run', ...approve], {
      env: {
        PATH: process.env.PATH,
        HOME: root,
        OPENAI_API_KEY: 'synthetic-key',
        META_API_KEY: 'synthetic-key',
        DOTENV_CONFIG_PATH: path.join(root, 'unset'),
        BOUNDARY: boundary,
        ATTEMPTS: file,
      },
      encoding: 'utf8',
      timeout: 15000,
    });
    expect(proc.signal, proc.stderr).toBe('SIGKILL');
    const result = await main(['resume', ...approve], transport);
    const prior = fs
      .readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s));
    expect(result.state).toBe('complete');
    expect([...prior, ...attempts]).toHaveLength(4);
    expect(new Set([...prior, ...attempts].map((a) => JSON.stringify(a))).size).toBe(4);
    expect(result.filedGroups).toBe(2);
  },
  25000
);

it('preserves a later group that returned first when an earlier group reuses its response ID', async () => {
  await plan();
  const t = transport.fetcher;
  let finish;
  const ready = new Promise((resolve) => {
    finish = resolve;
  });
  transport.fetcher = async (url, req) => {
    const normal = await t(url, req);
    if (!url.includes('meta.ai')) return normal;
    const raw = await normal.json();
    raw.id = 'same-meta-id';
    if (JSON.parse(raw.choices[0].message.content).decisions.length === 10) await ready;
    else setTimeout(finish, 20);
    return Response.json(raw);
  };
  const result = await main(['run', ...approve], transport);
  expect(result.holds[0].issue).toBe('duplicate');
  expect(result.filedGroups).toBe(1);
  transport.fetcher = t;
  const done = await main(['resume', ...approve, '--replace', result.holds[0].attempt], transport);
  expect(done.state).toBe('complete');
  expect(attempts.length).toBe(5);
});

it('retains every original group on a confirmed successor plan and shows new reader costs separately', async () => {
  await plan();
  await main(['run', ...approve], transport);
  const other = path.join(root, 'other');
  const replacement = flags.map((x) => (x === workspace ? other : x === 'fresh' ? 'adopt-luna' : x));
  const p = await main([
    'plan',
    ...replacement,
    '--luna-proof',
    path.join(workspace, 'level-001', 'luna.json'),
  ]);
  expect(p.reusedLunaPhotos).toBe(13);
  expect(p.firstLevel.luna.requests).toBe(0);
  expect(p.firstLevel.meta.requests).toBe(2);
  expect(p.sunkLunaUsd).toBeGreaterThan(0);
  const result = await main(
    ['run', ...approve.map((x) => (x === workspace ? other : x === approve.at(-1) ? p.digest : x))],
    transport
  );
  expect(result.votes).toEqual({ luna: 2, meta: 2, neither: 9, both: 0 });
  expect(result.readers.luna.adopted).toBe(2);
  expect(attempts.filter((x) => x.luna)).toHaveLength(2);
});
