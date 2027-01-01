// RFC 0025. Parsing and comparison have no side effects or implicit environmental defaults.
import {validateResources,resourceOptions} from './resourcePolicy.js';
import { parseArgs } from 'node:util';
import { check, digest } from './anthropic.js';
import { CURATORS } from './knowledgeLive.js';
import { MAX_PAIR_WORKERS } from './pairPolicy.js';
import { PAIR_PROFILE } from './pairWire.js';

const required = [
  'dir',
  'model',
  'reasoning-effort',
  'second-model',
  'second-reasoning-effort',
  'selection',
  'workers',
  'budget-usd',
  'context',
];
const options = Object.fromEntries([
  ...[...required, 'curators', 'provider', 'schedule', 'workspace', 'people-file', 'review', 'retry-limit', 'level-recovery', 'cache-recovery','throughput-policy','resource-profile',...resourceOptions].map((name) => [
    name,
    { type: 'string' },
  ]),
  ...['verbose', 'no-people', 'preflight'].map((name) => [name, { type: 'boolean' }]),
]);
for (const [key, short] of Object.entries({
  dir: 'd',
  model: 'm',
  context: 'x',
  curators: 'c',
  verbose: 'v',
}))
  options[key].short = short;

function checkProfile(o) {
  const { luna, meta } = PAIR_PROFILE;
  check(
    o.model === luna.model &&
      o.reasoningEffort === luna.effort &&
      o.secondModel === meta.model &&
      o.secondReasoningEffort === meta.effort,
    'Use gpt-6-luna max with muse-ember-1.1 xhigh for paired selection.'
  );
  check(o.selection === 'union', 'Paired selection requires --selection union.');
}

function micros(value) {
  const message = 'Use a positive --budget-usd amount with up to six decimal places.';
  check(/^\d+(?:\.\d{1,6})?$/.test(value), message);
  const [usd, fraction = ''] = value.split('.');
  const n = Number(usd) * 1e6 + Number(fraction.padEnd(6, '0'));
  // The v2 policy writer accepts a Number. Reject a ceiling that would change in transit.
  check(n > 0 && Number.isSafeInteger(n) && n === Math.round(Number(value) * 1e6), message);
  return n;
}

function roster(value) {
  const names = value.split(',').map((name) => name.trim());
  check(
    names.every(Boolean) && new Set(names).size === names.length,
    'Empty or repeated name in --curators.'
  );
  return names;
}

export function parseShortcut(argv) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options, strict: true, allowPositionals: false, tokens: true });
  } catch {
    // Parser diagnostics can include private positional arguments.
    check(false, 'Invalid paired option or missing value. See photo-select --help.');
  }
  const { values: v, tokens } = parsed;
  check(
    tokens.length === Object.keys(v).length && Object.values(v).every((x) => x === true || x.trim()),
    'Duplicate, empty or stray paired option.'
  );
  for (const key of required) check(v[key], 'Paired selection requires --' + key + '.');
  check(!v.provider || v.provider === 'openai-batch', 'Omit --provider or use openai-batch for Luna Flex.');
  check(
    /^[1-9]\d*$/.test(v.workers) && Number(v.workers) <= MAX_PAIR_WORKERS,
    `Use --workers from 1 to ${MAX_PAIR_WORKERS}.`
  );
  const schedule = v.schedule ?? 'auto';
  check(['auto', 'lend', 'fixed'].includes(schedule), 'Use --schedule auto, lend or fixed.');
  check(!(v['people-file'] && v['no-people']), 'Cannot combine --people-file and --no-people.');
  micros(v['budget-usd']);
  validateResources(v);
  if(v['resource-profile'])v['throughput-policy']='adaptive';
  if(v['throughput-policy'])check(schedule==='auto'&&['classic','adaptive'].includes(v['throughput-policy']),'Use --throughput-policy adaptive or classic with --schedule auto.');
  if (v['cache-recovery'] !== undefined) check(v['cache-recovery'] === 'auto' && schedule === 'auto',
    'Use --cache-recovery auto with --schedule auto.');
  if (v['level-recovery'] !== undefined) check(v['level-recovery'] === 'auto', 'Use --level-recovery auto.');
  const limit = v['retry-limit'];
  check(limit === undefined || (/^[1-9]\d*$/.test(limit) && Number(limit) <= 140000),
    'Use --retry-limit with a positive number of requests up to 140000.');
  const result = {
    ...(v['resource-profile']&&{resourceProfile:v['resource-profile'],
      resourceArgs:resourceOptions.flatMap(k=>v[k]?['--'+k,v[k]]:[])}),
    dir: v.dir,
    ...(v['throughput-policy']&&{throughputPolicy:v['throughput-policy']}),
    ...(v['cache-recovery'] && {cacheRecovery:'auto'}),
    ...(v['level-recovery'] && {levelRecovery:'auto'}),
    ...(limit && { retryLimit: Number(limit) }),
    model: v.model,
    reasoningEffort: v['reasoning-effort'],
    secondModel: v['second-model'],
    secondReasoningEffort: v['second-reasoning-effort'],
    selection: v.selection,
    workers: Number(v.workers),
    schedule,
    budgetUsd: v['budget-usd'],
    verbose: !!v.verbose,
    curators: (v.curators === undefined ? CURATORS : roster(v.curators)).join(', '),
    context: v.context,
    workspace: v.workspace,
    peopleFile: v['people-file'],
    noPeople: !!v['no-people'],
    preflight: !!v.preflight,
    review: v.review,
  };
  checkProfile(result);
  return result;
}

// Caller supplies a digest-verified loadPlan result and canonical paths. An omitted
// --people-file on resume retains the original frozen edition without a new lookup.
export function compareShortcut(o, { plan }) {
  checkProfile(o);
  const { inv, policy } = plan;
  check(
    plan.version === 2 && digest(policy.profile) === digest(PAIR_PROFILE),
    'Expected the paired v2 Luna Max and Meta Xhigh profile.'
  );
  check(o.dir === inv.dir && (!o.workspace || o.workspace === plan.root), 'Source or workspace changed.');
  check(
    o.context === plan.context && o.contextHash && o.contextHash === plan.contextHash,
    'Context path or contents changed.'
  );
  check(digest(roster(o.curators)) === digest(policy.curators), 'Curators or their order changed.');
  check(
    o.noPeople === inv.noPeople &&
      (o.noPeople ? !inv.peopleFile : inv.peopleFile) &&
      (!o.peopleFile || o.peopleFile === inv.peopleFile),
    'People settings changed.'
  );
  check(!o.resourceProfile || policy.resourceProfile,'Review the resource plan or stopped upgrade first.');
  check(o.throughputPolicy!=='adaptive'||policy.throughputPolicy==='adaptive','Review the adaptive plan or stopped upgrade first.');
  check(!o.cacheRecovery || policy.cacheRecovery === 'auto', 'Review a stopped cache recovery upgrade first.');
  check(o.workers === policy.sharedWorkers && o.schedule === policy.schedule, 'Workers or schedule changed.');
  check(micros(o.budgetUsd) === policy.caps.total.micros, 'Total budget differs from the saved plan.');
  return true;
}
