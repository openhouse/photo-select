import path from 'node:path';
import { parseArgs } from 'node:util';
import { destination, locked, read, open } from './store.js';
import { check } from '../core/anthropic.js';
import { create } from './cohort.js';
import { ledger } from './ledger.js';
import { plan, count, execute } from './runner.js';

const args = {
  import: 'from packets',
  freeze: 'dir curators context prompt batch-size groups seed people',
  plan: 'matrix preset budget-usd request-limit workers geo account allow-cold',
  count: 'plan approve-count operator account',
  run: 'plan approve operator account allow-batch-retention revise-limits',
  resume:
    'run collect-only continue allow-repair cancel approve operator account allow-batch-retention revise-limits',
  report: 'view',
  review: 'blind seed',
};
const flags =
  'blind allow-repair collect-only continue cancel allow-batch-retention revise-limits allow-cold'.split(' ');
export async function main([cmd, ...argv], env = {}) {
  check(Object.hasOwn(args, cmd), 'Use study import, freeze, plan, count, run, resume, report or review.');
  const options = Object.fromEntries(
    ('study ' + args[cmd]).split(' ').map((k) => [k, { type: flags.includes(k) ? 'boolean' : 'string' }]),
  );
  const { values: o } = parseArgs({ args: argv, options, strict: true });
  const init = cmd === 'freeze' || cmd === 'import';
  check(o.study && (!init || o.dir || o.from), 'Supply --study and required source.');
  const root = destination(o.study, [o.dir, o.from, o.context, o.people, o.groups, o.prompt, o.packets], init);
  return locked(root, async () => {
    if (init) return create(root, cmd, o);
    const manifest = read(path.join(root, 'manifest.json'));
    check(manifest.format === 'photo-select-study-v1', 'Unrecognized study manifest.');
    const { cohort } = manifest,
      c = open(root, cohort);
    const store = ledger(root);
    if (cmd === 'plan') return plan(store, c, cohort, o);
    if (cmd === 'report' || cmd === 'review') {
      const { publish } = await import('./report.js');
      return publish(store, c, cohort, cmd, o);
    }
    const id = o.run || o.plan,
      p = open(root, id);
    check(
      p.type === 'study' && p.cohort === cohort && !(o.continue && (o['collect-only'] || o.cancel)),
      'Wrong cohort or conflicting resume flags.',
    );
    if (cmd === 'count') return count(store, id, p, o, env);
    return execute(store, id, p, o, env, cmd === 'resume');
  });
}
export async function cli(argv) {
  process.umask(0o077);
  if (argv.includes('--help') || !argv.length) {
    console.log(
      Object.entries(args)
        .map(([k, v]) => 'study ' + k + ' --study DIR --' + v.replaceAll(' ', ' --'))
        .join('\n'),
    );
    return;
  }
  try {
    console.log(JSON.stringify(await main(argv), null, 2));
  } catch (e) {
    console.error(e.safe ? e.message : 'Study held. Check arguments, private paths, credentials and receipts.');
    process.exitCode = 1;
  }
}
