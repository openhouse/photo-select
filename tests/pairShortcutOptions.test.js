import { expect, it } from 'vitest';
import { parseShortcut, compareShortcut } from '../src/core/pairShortcut.js';
import { PAIR_PROFILE } from '../src/core/pairWire.js';
import { digest } from '../src/core/anthropic.js';

const required = {
  dir: '/photos here',
  model: 'gpt-6-luna',
  'reasoning-effort': 'max',
  'second-model': 'muse-ember-1.1',
  'second-reasoning-effort': 'xhigh',
  selection: 'union',
  workers: '64',
  'budget-usd': '1500.00',
  context: '/notes',
  curators: ' One,  Two ',
};
const argv = (change = {}) =>
  Object.entries({ ...required, ...change })
    .filter(([, value]) => value !== undefined)
    .flatMap(([k, v]) => ['--' + k, v]);
const contextHash = digest('synthetic text');
const plan = {
  version: 2,
  root: '/work',
  inv: { dir: required.dir, noPeople: false, peopleFile: '/snapshot' },
  context: '/notes',
  contextHash,
  policy: {
    profile: PAIR_PROFILE,
    curators: ['One', 'Two'],
    schedule: 'auto',
    sharedWorkers: 64,
    caps: { total: { micros: 1500000000 } },
  },
};
const compare = (change, doc = { plan }) =>
  compareShortcut({ ...parseShortcut(argv()), contextHash, ...change }, doc);

it('recognizes the RFC command, including the previous provider spelling', () => {
  const o = parseShortcut([...argv(), '--provider=openai-batch', '--verbose', '--preflight']);
  expect(o).toMatchObject({
    dir: required.dir,
    model: 'gpt-6-luna',
    reasoningEffort: 'max',
    secondModel: 'muse-ember-1.1',
    secondReasoningEffort: 'xhigh',
    selection: 'union',
    workers: 64,
    budgetUsd: '1500.00',
    verbose: true,
    preflight: true,
    schedule: 'auto',
    context: '/notes',
    noPeople: false,
  });
  expect(o.curators).toBe('One, Two');
  expect(
    parseShortcut([
      '-v',
      '-m',
      required.model,
      '-d',
      required.dir,
      '-x',
      required.context,
      '-c',
      required.curators,
      ...argv({ model: undefined, dir: undefined, context: undefined, curators: undefined }),
    ])
  ).toEqual({ ...o, preflight: false });
  expect(parseShortcut([...argv(), '--no-people']).noPeople).toBe(true);
  expect(
    parseShortcut(argv({ 'people-file': '/snapshot', workspace: '/work', review: '/review' }))
  ).toMatchObject({
    peopleFile: '/snapshot',
    workspace: '/work',
    review: '/review',
    verbose: false,
    preflight: false,
  });
});

it.each([1, 64, 65, 128, 192, 256, 257, 2000])('parses a shared pool of %i paired workers', (workers) => {
  expect(parseShortcut(argv({ workers: String(workers) })).workers).toBe(workers);
});

it('rejects omissions, incompatible flags and stray arguments before touching a project', () => {
  expect(parseShortcut(argv({ curators: undefined })).curators).toBe(
    'Ingeborg Gerdes, Alexandra Munroe, Deborah Treisman, Warren Sack'
  );
  for (const name of Object.keys(required).filter((key) => key !== 'curators'))
    expect(() => parseShortcut(argv({ [name]: undefined }))).toThrow('--' + name);
  for (const tail of [
    ['--no-people', '--people-file', '/people'],
    ['--provider=openai'],
    ['--replace=x'],
    ['--verbose', '--verbose'],
    ['-v', '--verbose'],
    ['--model=gpt-6-luna'],
    ['--workspace= '],
    ['stray'],
    ['--'],
    ['--constructor'],
    ['--review'],
  ])
    expect(() => parseShortcut([...argv(), ...tail])).toThrow();
  for (const [key, values] of Object.entries({
    model: ['other'],
    'reasoning-effort': ['xhigh'],
    'second-model': ['other'],
    'second-reasoning-effort': ['max'],
    selection: ['intersection'],
    schedule: ['unknown'],
    workers: ['0', '2001', '1.5', '1e1'],
    curators: ['One,One ', 'One, ', ', Two'],
    'budget-usd': ['0', '-1', '1e3', '0.0000001', '9007199254.740993', 'NaN'],
  }))
    for (const value of values) expect(() => parseShortcut(argv({ [key]: value }))).toThrow();
});

it('reuses frozen people, equivalent USD amounts and unchanged context, independently of output mode', () => {
  expect(compare({ workspace: '/work', budgetUsd: '1500', verbose: true })).toBe(true);
  expect(compare({ peopleFile: '/snapshot', preflight: true })).toBe(true);
  expect(compare({ noPeople: true }, { plan: { ...plan, inv: { dir: required.dir, noPeople: true } } })).toBe(
    true
  );
});

it('refuses to reinterpret a saved plan or change frozen settings', () => {
  for (const change of [
    { model: 'incorrect' },
    { reasoningEffort: 'low' },
    { secondModel: 'incorrect' },
    { secondReasoningEffort: 'max' },
    { selection: 'intersection' },
    { dir: '/different' },
    { workspace: '/different' },
    { context: '/different' },
    { contextHash: digest('changed') },
    { contextHash: undefined },
    { noPeople: true },
    { peopleFile: '/different' },
    { workers: 63 },
    { schedule: 'fixed' },
    { curators: 'Two, One' },
    { budgetUsd: '1499.999999' },
    { budgetUsd: '1500.000001' },
  ])
    expect(() => compare(change)).toThrow();
  expect(() => compare({}, { plan: { ...plan, version: 1 } })).toThrow();
  const changed = structuredClone(plan);
  changed.policy.profile.luna.transport = 'batch';
  expect(() => compare({}, { plan: changed })).toThrow();
});

it('keeps stray private inputs out of parse diagnostics', () => {
  try {
    parseShortcut([...argv(), '/private/sensitive-path']);
    throw Error('Expected a parser failure.');
  } catch (error) {
    expect(error.safe).toBe(true);
    expect(error.message).not.toContain('sensitive-path');
  }
});

it('accepts an explicit bounded paired allowance and rejects ambiguous values', () => {
  expect(parseShortcut(argv({'retry-limit':'2'})).retryLimit).toBe(2);
  for (const x of ['0', '1.2', '9e3', '-1', 'Infinity', '140001'])
    expect(() => parseShortcut(argv({'retry-limit':x}))).toThrow();
});

it('accepts only automatic paired tuning and rejects conflicting masks',()=>{
  expect(parseShortcut(argv({'throughput-policy':'adaptive'})).throughputPolicy).toBe('adaptive');
  expect(()=>parseShortcut(argv({'throughput-policy':'adaptive',schedule:'fixed'}))).toThrow();
  expect(()=>parseShortcut(argv({'throughput-policy':'fast'}))).toThrow();
});
it('accepts resource profiles for automatic adaptive selection only',()=>{
  expect(parseShortcut(argv({'resource-profile':'balanced'}))).toMatchObject({resourceProfile:'balanced',throughputPolicy:'adaptive'});
  for(const args of [{'resource-profile':'other'},{'resource-profile':'interactive',schedule:'fixed'},{'image-concurrency':'9999'}])
    expect(()=>parseShortcut(argv(args))).toThrow();
});
