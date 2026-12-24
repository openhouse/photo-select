import { parseArgs } from 'node:util';
import { check } from '../core/anthropic.js';
import { auditLuna } from './adopt.js';
import { exclusive } from './journal.js';
import { checkPlan, handoff, loadPlan, planPair, positive } from './plan.js';

const usage = `photo-select pair audit --dir DIR [--level N] [--luna-proof FILE]
photo-select pair plan --dir DIR --workspace NEW --basis fresh|adopt-luna
  [--level N] [--luna-proof FILE] [--context FILE] [--curators CSV]
  [--people-file FILE] [--people-policy FILE] [--no-people] [--seed TEXT]
  [--target-level-size N] [--rounds N] [--no-recurse]
  [--budget-usd USD --request-limit N --luna-account LABEL --meta-account LABEL]
  [--luna-workers N] [--meta-workers N] [--luna-budget-usd USD] [--meta-budget-usd USD]
  [--luna-request-limit N] [--meta-request-limit N]
photo-select pair status --workspace DIR
photo-select pair run|resume --workspace DIR --approve DIGEST --accept-private-inputs
  --accept-retention --allow-cold --allow-repair --confirm-editorial-review
  [--replace ATTEMPT (resume only)]
Audit, plan and status are local. Approval covers the plan's photos, context, tags and
roster on OpenAI Flex and Meta direct, including cold pricing and a single parse repair.
Use account labels, never credentials, on the command line. See docs/specs/luna-meta.md.`;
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
    audit: [paths, []],
    plan: [
      [
        'workspace',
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
    status: [['workspace'], []],
    run: [['workspace', 'approve'], consent],
    resume: [['workspace', 'approve', 'replace'], consent],
  }[cmd] ?? [[], []];
  check(strings.length, 'Expected pair audit, plan, run, status or resume.');
  const kinds = Object.fromEntries([
    ...strings.map((k) => [k, { type: 'string' }]),
    ...flags.map((k) => [k, { type: 'boolean' }]),
  ]);
  const { values, tokens } = parseArgs({ args, options: kinds, strict: true, tokens: true });
  check(
    tokens.length === Object.keys(values).length && Object.values(values).every(Boolean),
    'Duplicate or empty option.'
  );
  check(cmd === 'audit' ? values.dir : values.workspace, 'Specify the directory or workspace.');
  return values;
}

export async function main([cmd, ...args], env = {}) {
  const o = options(cmd, args);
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
    if (!['planned', 'complete', 'CANDIDATE'].includes(result.state) && args[0] !== 'status')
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
