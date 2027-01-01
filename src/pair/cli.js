import {validateResources,resourceOptions} from '../core/resourcePolicy.js';
import { parseArgs } from 'node:util';
import { check } from '../core/anthropic.js';
import { auditLuna } from './adopt.js';
import { exclusive } from './journal.js';
import { checkPlan, handoff, loadPlan, planPair, positive } from './plan.js';

const usage = `photo-select pair audit --dir DIR [--level N] [--luna-proof FILE]
photo-select pair audit --dir DIR --legacy
photo-select pair plan --dir DIR --workspace NEW --basis fresh|catch-up --policy FILE [--schedule auto|lend|fixed]
  [--context FILE] [--curators CSV] [--people-file FILE] [--people-policy FILE] [--seed TEXT]
photo-select pair takeover --workspace DIR --approve PLAN_DIGEST [--accept-replacements]
photo-select pair ready --workspace DIR
Paired automatic plan, upgrade, run or resume: --resource-profile interactive|balanced|intensive
  Run or resume overrides: --image-concurrency N --native-threads N --prepared-groups N
  --preparation-memory-mib N --image-cache verified|off --image-cache-dir PATH --image-cache-max-gib N
photo-select pair verify --workspace DIR [--isolate-decode-errors [--per-group] [--first-group N] [--upgrade-plan PLAN_DIGEST]]
photo-select pair pilot --workspace DIR --approve PILOT_DIGEST --accept-private-inputs
  --accept-retention --allow-cold --allow-repair [--replace ATTEMPT]
photo-select pair approve --workspace DIR --approve REVIEW_DIGEST --review FILE [--accept-image-holds] [--accept-per-group]
  --accept-private-inputs --accept-retention --allow-cold --allow-repair --confirm-editorial-review
photo-select pair settle --workspace DIR --approve PLAN_DIGEST --settlement FILE
photo-select pair release --workspace DIR --approve PLAN_DIGEST [--acknowledge-prior-spend] [--settlement FILE]
photo-select pair plan --dir DIR --workspace NEW --basis fresh|adopt-luna
  [--level N] [--luna-proof FILE] [--context FILE] [--curators CSV]
  [--people-file FILE] [--people-policy FILE] [--no-people] [--seed TEXT]
  [--target-level-size N] [--rounds N] [--no-recurse]
  [--budget-usd USD --request-limit N --luna-account LABEL --meta-account LABEL]
  [--luna-workers N] [--meta-workers N] [--luna-budget-usd USD] [--meta-budget-usd USD]
  [--luna-request-limit N] [--meta-request-limit N]
Use --throughput-policy adaptive on automatic v2 plans or during a reviewed upgrade. Resume with classic to disable tuning.
Full v2 automatic plans may use --cache-recovery auto. A resume can request manual holds with --cache-recovery manual.\nFresh recursive v2 Finder plans may use --level-recovery auto. Supply --working-root on run.
photo-select pair status --workspace DIR
photo-select pair upgrade --workspace DIR --approve PLAN_DIGEST --release RELEASE_DIGEST --workers N [--service-recovery | --transport-recovery --stopped-tip HASH | --working-root DIR --stopped-tip HASH | --recover-held --stopped-tip HASH [--review-copy SHA256] | --recover-filename ATTEMPT --stopped-tip HASH | --routine-recovery --stopped-tip HASH | --throughput-recovery --stopped-tip HASH | --capacity-recovery --stopped-tip HASH | --worker-recovery --stopped-tip HASH | --deferral-recovery --stopped-tip HASH | --backoff-recovery --stopped-tip HASH | --desktop-recovery --stopped-tip HASH | --overnight-recovery --stopped-tip HASH --new-retry-limit N | --daytime-recovery --stopped-tip HASH | --level-recovery auto --stopped-tip HASH [--accept-preview DIGEST] | --scale-recovery --stopped-tip HASH [--accept-preview DIGEST] | --plain-filenames --stopped-tip HASH [--accept-preview DIGEST] | --canonical-filenames --stopped-tip HASH [--accept-preview DIGEST] | --independent-recovery --new-retry-limit N --stopped-tip HASH [--accept-preview DIGEST] | --cache-recovery auto --stopped-tip HASH [--accept-preview DIGEST]] [--dry-run]
photo-select pair run|resume --workspace DIR --approve DIGEST --accept-private-inputs
  --accept-retention --allow-cold --allow-repair --confirm-editorial-review
  [--working-root ABSOLUTE_SIBLING] [--retry-limit N (v2 only) | --replace ATTEMPT (resume only)]
  [--defer-meta] (v2 resume only; resume without it to catch up)
  [--intake-people-file FILE] [--approve-intake DIGEST] (resume only)
For a per-group v2 plan only, explicit owner authorization can replace --review FILE and
--confirm-editorial-review with --skip-editorial-review PLAN_DIGEST on approve, run and resume.
All other approvals and checks still apply. Audit, plan and status are local. Approval covers the plan's photos, context, tags and
roster on OpenAI Flex and Meta direct, including cold pricing and a single parse repair.
Use account labels, never credentials, on the command line. See docs/specs/luna-meta-v2.md.`;
const consent = [
  'accept-private-inputs',
  'accept-retention',
  'allow-cold',
  'allow-repair',
  'confirm-editorial-review',
];
function options(cmd, args) {
  const paths = ['dir', 'level', 'luna-proof'];
  const [strings, flags] = {
    audit: [paths, ['legacy']],
    takeover: [['workspace', 'approve'], ['accept-replacements']],
    settle: [['workspace', 'approve', 'settlement'], []],
    release: [['workspace', 'approve', 'settlement'], ['acknowledge-prior-spend']],
    ready: [['workspace'], []],
    verify: [['workspace', 'first-group', 'upgrade-plan'], ['isolate-decode-errors', 'per-group']],
    pilot: [['workspace', 'approve', 'replace'], consent.slice(0, 4)],
    approve: [['workspace', 'approve', 'review', 'skip-editorial-review'], [...consent, 'accept-image-holds', 'accept-per-group']],
    plan: [
      [
        'workspace',
        'policy',
        'level-recovery',
        'cache-recovery', 'throughput-policy', 'throughput-features',
        'schedule',
        ...paths,
        'basis',
        'context',
        'curators',
        'people-file',
        'people-policy',
        'seed',
        'target-level-size',
        'rounds',
        'budget-usd',
        'request-limit',
        ...['luna', 'meta'].flatMap((r) =>
          ['workers', 'account', 'budget-usd', 'request-limit'].map((s) => r + '-' + s)
        ),
      ],
      ['no-people', 'no-recurse'],
    ],
    upgrade: [['workspace','approve','workers','release','stopped-tip','working-root','review-copy','recover-filename','new-retry-limit','level-recovery','cache-recovery','throughput-policy','accept-preview'],['service-recovery','transport-recovery','recover-held','routine-recovery','throughput-recovery','capacity-recovery','worker-recovery','deferral-recovery','backoff-recovery','desktop-recovery','overnight-recovery','daytime-recovery','scale-recovery','independent-recovery','canonical-filenames','plain-filenames','dry-run']],
    status: [['workspace'], []],
    run: [['workspace', 'approve', 'skip-editorial-review', 'working-root', 'cache-recovery', 'throughput-policy', 'retry-limit'], consent],
    resume: [['workspace', 'approve', 'replace', 'skip-editorial-review', 'working-root', 'approve-intake', 'intake-people-file', 'cache-recovery', 'throughput-policy', 'retry-limit'], [...consent, 'defer-meta']],
  }[cmd] ?? [[], []];
  if (['plan','upgrade','run','resume'].includes(cmd)) strings.push('resource-profile');
  if (['run','resume'].includes(cmd)) strings.push(...resourceOptions);
  check(strings.length, 'Unknown paired command. Use pair --help.');
  const kinds = Object.fromEntries([
    ...strings.map((k) => [k, { type: 'string' }]),
    ...flags.map((k) => [k, { type: 'boolean' }]),
  ]);
  const { values, tokens } = parseArgs({ args, options: kinds, strict: true, tokens: true });
  check(
    tokens.length === Object.keys(values).length && Object.values(values).every(Boolean),
    'Duplicate or empty option.'
  );
  validateResources(values);
  if(values['resource-profile'] && cmd!=='upgrade')values['throughput-policy']='adaptive';
  check(cmd === 'audit' ? values.dir : values.workspace, 'Specify the directory or workspace.');
  if (values['throughput-policy']) check(values['throughput-policy']==='adaptive' ||
    (cmd!=='upgrade'&&values['throughput-policy']==='classic'),'Use --throughput-policy adaptive or classic. Upgrades require adaptive.');
  if (values['cache-recovery']) check(values['cache-recovery']==='auto' ||
    (cmd==='resume' && values['cache-recovery']==='manual'), 'Use --cache-recovery auto for automatic paired selection.');
  if (values['level-recovery']) check(values['level-recovery']==='auto', 'Use --level-recovery auto.');
  if (cmd === 'upgrade') {
    check(values.approve && values.release && values.workers,
      'Specify the original plan, reviewed release and worker count.');
    if (values['accept-preview']) check((values['resource-profile'] || values['throughput-policy'] || values['level-recovery'] || values['scale-recovery'] || values['independent-recovery'] || values['canonical-filenames'] || values['plain-filenames'] || values['cache-recovery']) && !values['dry-run'] &&
      /^[0-9a-f]{64}$/.test(values['accept-preview']), 'Use the exact recovery preview digest.');
    const stopped = ['transport-recovery', 'working-root', 'recover-held', 'recover-filename', 'routine-recovery', 'throughput-recovery', 'capacity-recovery', 'worker-recovery', 'deferral-recovery','backoff-recovery','desktop-recovery','overnight-recovery','daytime-recovery','level-recovery','scale-recovery','independent-recovery','canonical-filenames','plain-filenames','cache-recovery','throughput-policy','resource-profile']
      .filter(key => values[key]);
    check(stopped.length === Number(!!values['stopped-tip']) && !(stopped.length && values['service-recovery']),
      'Specify exactly one recovery and its stopped tip.');
    check(!!(values['overnight-recovery'] || values['independent-recovery']) === !!values['new-retry-limit'],
      'Specify the new cumulative retry limit only for overnight or independent recovery.');
  }
  check(!values['defer-meta'] || !values.replace, 'Use a direct replacement separately from --defer-meta.');
  if (values['retry-limit']) {
    check(!values.replace && !values['approve-intake'] && !values['intake-people-file'],
      'Use --retry-limit separately from replacement and intake.');
    values.retryLimit = positive(values['retry-limit']);
    delete values['retry-limit'];
  }
  if (values['recover-filename']) check(/^[a-f0-9]{64}$/.test(values['recover-filename']),
    'Use --recover-filename with an exact attempt digest.');
  if (values['review-copy']) check(values['recover-held'] && /^[a-f0-9]{64}$/.test(values['review-copy']),
    'Use --review-copy SHA256 only with --recover-held.');
  if (values['approve-intake']) check(!values.replace && /^[a-f0-9]{64}$/.test(values['approve-intake']),
    'Use the exact intake digest separately from any replacement.');
  return values;
}

export async function main([cmd, ...args], env = {}) {
  const o = options(cmd, args);
  if (cmd === 'audit' && o.legacy) {
    check(!o['luna-proof'] && (o.level ?? '1') === '1', 'Use --legacy only for Level 1.');
    const { auditLegacy } = await import('./legacy.js');
    return auditLegacy({ dir: o.dir, level: 1 });
  }
  if (cmd === 'audit' || (cmd === 'plan' && o.basis === 'adopt-luna')) {
    check(o.dir, 'Specify --dir.');
    const audit = await auditLuna({
      dir: o.dir,
      level: positive(o.level ?? 1, 999),
      proofFile: o['luna-proof'],
    });
    if (cmd === 'audit' || audit.state === 'HOLD') return audit;
  }
  if (cmd === 'plan') return planPair(o, env);
  const doc = loadPlan(o.workspace);
  const { status, execute } = await import('./runner.js');
  if (cmd === 'status') return status(doc);
  if (doc.plan.version === 2) return (await import('./launch.js')).v2Command(doc, cmd, o, env);
  check(!o['throughput-policy'],'Adaptive preparation requires paired v2.');
  check(!o['cache-recovery'], 'Cache recovery requires paired v2.');
  check(!o['defer-meta'], 'Use --defer-meta only with a v2 resume.');
  check(!o.retryLimit, 'Use --retry-limit only with a v2 run or resume.');
  check(!o['working-root'] && !o['approve-intake'] && !o['intake-people-file'], 'Physical selection requires v2.');
  check(!o['skip-editorial-review'], 'Direct owner authorization requires v2 per-group verification.');
  check(
    doc.plan.version === 1 && ['run', 'resume'].includes(cmd),
    'Use a v2 policy and workspace for this command.'
  );
  check(
    doc.digest === o.approve && consent.every((f) => o[f]),
    'Review the frozen plan, transfer terms and approvals.'
  );
  const { root, inv, policy } = doc.plan;
  check(
    Object.values(policy.accounts).every(Boolean) && policy.caps.total.micros && policy.caps.total.requests,
    'Preview only. Set accounts, budget and request limit on a new plan.'
  );
  check(!o.replace || /^[0-9a-f]{64}$/.test(o.replace), 'Use the exact held attempt from status.');
  checkPlan(doc.plan);
  return exclusive(root, () => handoff(inv, () => execute(doc, cmd, o, env)));
}

export async function cli(args) {
  if (!args.length || args.includes('--help')) return console.log(usage);
  const stop = new AbortController();
  const pause = () => stop.abort();
  process.on('SIGINT', pause);
  process.on('SIGTERM', pause);
  try {
    const result = await main(args, {
      signal: stop.signal,
      progress: (data) => console.error(JSON.stringify(data)),
    });
    console.log(JSON.stringify(result, null, 2));
    if (
      ![
        'upgraded',
        'upgrade-preview',
        'planned',
        'verified',
        'verified-with-holds',
        'per-group-ready',
        'owned',
        'READY',
        'accepted',
        'released',
        'settled',
        'PILOT_ONLY',
        'pilot-complete',
        'complete',
        'CANDIDATE',
        'OBSERVATION',
      ].includes(result.state) &&
      args[0] !== 'status'
    )
      process.exitCode = 2;
  } catch (e) {
    console.error(
      stop.signal.aborted
        ? 'Paused. Inspect pair status.'
        : e.safe || e.code === 'PAIR_INPUT_HELD'
          ? e.message
          : 'Pair held. Check options, private files, and the journal. Use pair --help.'
    );
    process.exitCode = 1;
  } finally {
    process.off('SIGINT', pause);
    process.off('SIGTERM', pause);
  }
}
