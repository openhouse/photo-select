// The shortcut chooses only the next existing pair command. All paid work,
// verification, escrow, signal handling in queues and publication stay in v2.
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { check, digest } from '../core/anthropic.js';
import { parseShortcut } from '../core/pairShortcut.js';
import { SUPPORTED_EXTENSIONS } from '../config.js';
import { withReadback } from '../../scripts/pair-readback.mjs';
import { main } from './cli.js';
import { freshPeople } from './freshPeople.js';
import { put } from './journal.js';
import { resolveProject } from './project.js';

import { exposure } from './cacheRecovery.js';
const terms = ['--accept-private-inputs', '--accept-retention', '--allow-cold', '--allow-repair'];
const confirm = ['--confirm-editorial-review'];
const transfers =
  'OpenAI Flex and Meta direct receive photos, context, roster and any people tags (possibly contact details). Provider retention and global processing may apply. Allow cold pricing and one parse repair.';
const transfer = transfers + ' No automatic transport retries.';
const cap = (c) => '$' + c.micros / 1e6 + ' estimated base USD and ' + c.requests + ' requests';

async function prepare(o, env, home, workspace) {
  const workers = o.workers,
    budgetUsd = Number(o.budgetUsd);
  const size = fs
    .readdirSync(o.dir)
    .filter((f) => SUPPORTED_EXTENSIONS.includes(path.extname(f).toLowerCase())).length;
  check(size > 0, 'No photographs in the source directory.');
  const proposed = {
    version: 2,
    accounts: { luna: 'openai', meta: 'meta' },
    budgetUsd,
    requestLimit: 140000,
    reserveBytes: 1073741824,
    workers: { shared: workers, luna: workers, meta: workers },
    rounds: size <= 10 && !o.levelRecovery ? 1 : 30,
    ...(!o.levelRecovery && { targetLevelSize: 10 }),
    pilot: { groups: 3, budgetUsd: Math.min(budgetUsd, 2), requestLimit: 12 },
    editorial: { minGain: 1, maxExtraUsd: 5, maxReviews: 50 },
  };
  // An unsuccessful plan must not permanently bind a folder to a bad cap.
  const policy = path.join(home, 'policy-' + digest(proposed) + '.json');
  put(policy, proposed);
  const people = o.noPeople
    ? ['--no-people']
    : [
        '--people-file',
        o.peopleFile ||
          (await freshPeople({ dir: o.dir, home, signal: env.signal, onProgress: env.progress })),
      ];
  return main(
    [
      'plan',
      '--workspace',
      workspace,
      '--basis',
      'fresh',
      '--dir',
      o.dir,
      '--context',
      o.context,
      '--curators',
      o.curators,
      '--schedule',
      o.schedule,
      ...(o.resourceProfile ? ['--resource-profile',o.resourceProfile] : []),
      ...(o.throughputPolicy ? ['--throughput-policy',o.throughputPolicy] : []),
      ...(o.cacheRecovery ? ['--cache-recovery','auto'] : []),
      ...(o.levelRecovery ? ['--level-recovery', 'auto'] : []),
      '--policy',
      policy,
      ...people,
    ],
    env
  );
}

export async function shortcut(args, env = {}) {
  const o = parseShortcut(args);
  for (const key of ['dir', 'context', 'workspace', 'peopleFile'])
    if (o[key]) o[key] = fs.realpathSync.native(o[key]);
  check(
    fs.statSync(o.dir).isDirectory() && fs.statSync(o.context).isFile(),
    'Check the source directory and context file.'
  );
  o.contextHash = digest(fs.readFileSync(o.context));
  const project = await resolveProject(o, (home, root) => prepare(o, env, home, root), env.home);
  const { workspace, policy, state, digest: id, photos } = project;
  const automatic = policy?.levelRecovery === 'auto' || project.autoLevel ||
    (state === 'fresh' && o.levelRecovery === 'auto');
  check(!o.levelRecovery || automatic || state === 'fresh', 'Existing plan requires a reviewed recovery upgrade.');
  const workingRoot = project.workingRoot ?? (automatic ? o.dir + ' — Photo Select' : undefined);
  const caching = policy?.cacheRecovery || (state === 'fresh' && o.cacheRecovery);
  const info = { workspace, state, photos, ...((o.throughputPolicy||policy?.throughputPolicy)&&{throughputPolicy:o.throughputPolicy??policy.throughputPolicy}), ...(caching && {cacheRecovery:'auto',cachePolicy:exposure()}), ...(project.billingPending && {billingPending:project.billingPending}), ...(automatic && {levelRecovery:'auto', workingRoot}) };
  if (o.preflight)
    return {
      ...info,
      preflight: true,
      model: o.model,
      reasoningEffort: o.reasoningEffort,
      secondModel: o.secondModel,
      secondReasoningEffort: o.secondReasoningEffort,
      selection: o.selection,
      workers: o.workers,
      people: !o.noPeople,
      schedule: o.schedule,
      budgetUsd: o.budgetUsd,
      requestLimit: policy?.caps.total.requests ?? 140000,
      heldGroups: project.heldGroups,
      retries: project.retries,
      requestedRetryLimit: o.retryLimit,
      next: project.next,
      reason: project.reason,
    };
  if (['active', 'complete', 'HOLD'].includes(state))
    return { ...info, next: project.next, reason: project.reason };
  const ask = async (action, message) => (await env.ask?.(action, message))?.trim() ?? '';
  const hold = (next, extra) => ({ workspace, state: 'HOLD', next, ...extra });
  const approved = async (action, message) =>
    (await ask(action, message + ' Type yes to continue. ')) === 'yes';
  const out = env.out ?? process.stdout;
  const call = async (cmd, ...flags) => {
    env.signal?.throwIfAborted();
    const args = ['--workspace', workspace, ...flags,
      ...(['run','resume'].includes(cmd)&&o.resourceProfile ? ['--resource-profile',o.resourceProfile,...o.resourceArgs] : []),
      ...(['run','resume'].includes(cmd)&&o.throughputPolicy ? ['--throughput-policy',o.throughputPolicy] : [])];
    if (!o.verbose || !out.isTTY || !['run', 'resume', 'pilot'].includes(cmd))
      return main([cmd, ...args], env);
    let result;
    await withReadback(
      [cmd, '--readback', ...args],
      async (argv) => {
        result = await main(argv, env);
      },
      out
    );
    return result ?? hold('Readback could not start. Inspect pair status.');
  };
  const editorial = project.owner ? ['--skip-editorial-review', id] : confirm;
  const retryFlags = o.retryLimit ? ['--retry-limit', String(o.retryLimit)] : [];
  const retryTerms = 'Allow up to ' + o.retryLimit + ' additional requests across both readers and all levels ' +
    'inside the existing caps. The original and replacement may both be billed. This limit persists on resume.';
  if (state === 'resume') {
    if (o.retryLimit && !project.retries.limit && !(await approved('retry', retryTerms)))
      return hold('Confirm the retry allowance in Terminal or omit --retry-limit.');
    return call('resume', '--approve', project.launch, ...terms, ...editorial, ...retryFlags);
  }

  if (state === 'planned') {
    if (
      !(await approved(
        'takeover',
        'Plan ' +
          id +
          ' for ' +
          photos +
          ' photos. Claim exclusive ownership of ' +
          JSON.stringify(o.dir) +
          '?'
      ))
    )
      return hold('Review the plan and rerun in Terminal to claim this selection.', { digest: id });
    await call('takeover', '--approve', id);
  }
  let ready = await call('ready');
  if (ready.state === 'PILOT_ONLY') {
    if (
      !(await approved(
        'pilot',
        transfer + ' Pilot only, up to ' + project.pilot + ' groups within ' + cap(policy.pilot.cap) + '.'
      ))
    )
      return hold('Rerun in Terminal to authorize the pilot.');
    const result = await call('pilot', '--approve', ready.pilotDigest, ...terms);
    if (result.state !== 'pilot-complete') return result;
    ready = await call('ready');
  }
  // READY requires a persisted acceptance. A review digest can also appear
  // on a capacity hold. Only the explicit editorial gate accepts a review.
  const review =
    ready.state === 'HOLD' &&
    ready.next === 'Review the pilot, cost and blind editorial evidence before approval.' &&
    ready.reviewDigest;
  if (!review && ready.state !== 'READY') return ready;
  const file =
    review &&
    (o.review ||
      (await ask(
        'review',
        'Pilot complete. Review digest ' +
          review +
          '. Enter the private blind review JSON path or press Return to pause. '
      )));
  if (review && !file)
    return hold('Supply --review FILE for this pilot. See docs/specs/paired-command.md.', {
      reviewDigest: review,
      remaining: ready.remaining,
      warning: ready.warning,
    });
  const projection = Object.values(ready.remaining).map((r) => r.estimatedUsd);
  const estimate = projection.every(Number.isFinite)
    ? ' Estimated remaining first level $' + projection.reduce((a, b) => a + b, 0).toFixed(2) + '.'
    : '';
  if (
    !(await approved(
      'run',
      (o.retryLimit ? transfers + ' ' + retryTerms : transfer) +
        (automatic ? ' Auto recovery. Backed-up Finder working copy at ' + workingRoot + '.' : '') +
        ' Full run for ' +
        photos +
        ' photos, up to ' +
        policy.rounds +
        ' levels. Total including pilot limited to ' +
        cap(policy.caps.total) +
        '.' +
        estimate +
        ' ' +
        ready.warning
    ))
  )
    return hold('Rerun in Terminal to approve the full run.');
  const accepted = review
    ? await call('approve', '--approve', review, '--review', file, ...terms, ...confirm)
    : ready;
  check(accepted.launchDigest, 'Missing full launch approval.');
  return call(
    'run',
    '--approve',
    accepted.launchDigest,
    ...(automatic ? ['--working-root', workingRoot] : []),
    ...terms,
    ...retryFlags,
    ...(accepted.editorialReview === 'skipped' ? ['--skip-editorial-review', id] : confirm)
  );
}

export async function shortcutCli(argv) {
  const stop = new AbortController();
  const pause = () => stop.abort();
  process.on('SIGINT', pause);
  process.on('SIGTERM', pause);
  const ask = async (_, question) => {
    if (!process.stdin.isTTY || !process.stderr.isTTY) return '';
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    rl.on('SIGINT', pause);
    try {
      return await rl.question(question, { signal: stop.signal });
    } finally {
      rl.close();
    }
  };
  try {
    const result = await shortcut(argv, {
      signal: stop.signal,
      ask,
      progress: (event) => console.error(JSON.stringify(event)),
    });
    console.log(JSON.stringify(result, null, 2));
    if (!result.preflight && !['active', 'complete'].includes(result.state)) process.exitCode = 2;
  } catch (e) {
    const safe = e.safe || ['PAIR_INPUT_HELD', 'PEOPLE_SNAPSHOT_HELD'].includes(e.code);
    console.error(
      'Paired selection · ' +
        (stop.signal.aborted
          ? 'Paused. Use the same command to resume.'
          : safe
            ? e.message
            : 'Check the source, context, private workspace and journal. Use --help.')
    );
    process.exitCode = 1;
  } finally {
    process.off('SIGINT', pause);
    process.off('SIGTERM', pause);
  }
}
