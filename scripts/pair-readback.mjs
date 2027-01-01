// Private, read-only observer. Never attach to the writer's stdin, acquire locks or load .env.
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { check, digest } from '../src/core/anthropic.js';
import { compact, describeReply, joint, progress, readerPhase } from '../src/core/pairReadback.js';
import { resolveImageHold } from '../src/pair/imageHolds.js';
import { readSafe } from '../src/pair/journal.js';

function load(root) {
  const { plan, digest: id } = readSafe(path.join(root, 'plan.json'));
  check(plan.root === root && digest(plan) === id, 'Plan changed.');
  const tags = new Map();
  for (const item of plan.inv?.items ?? []) if (item.people?.length) tags.set(item.filename, item.people);
  return { id, policy: plan.policy, tags };
}

export function follow(root, { summary = false, color = false, pilot = false } = {}) {
  const { id, policy, tags } = load(root);
  const file = path.join(root, 'events.ndjson');
  const holds = new Map();
  const state = { policy, rows: new Map(), imageHolds: 0 };
  let hash = id, bytes = 0, initial = true, lastTime = 0, identity;
  function render(key, row, old = {}) {
    const [l, i] = key.split('-').map(Number);
    const label = 'Level ' + l + ' · Group ' + (i + 1) + ' · ';
    const lines = [];
    for (const role of ['luna', 'meta']) {
      const s = row[role];
      if (s?.held && !old[role]?.held) lines.push(label + role + ' held for review');
      if (!s?.receipt || s.receipt.hash === old[role]?.hash) continue;
      check(/^[a-f0-9]{64}$/.test(s.receipt.hash), 'Bad receipt.');
      const raw = readSafe(path.join(root, 'level-' + String(l).padStart(3, '0'), 'replies', s.receipt.hash + '.json'));
      lines.push(label + describeReply(role, s, raw, policy, color, tags));
    }
    if (row.joined && !old.joined) lines.push(label + joint(row));
    return lines;
  }
  async function poll(now = Date.now()) {
    const tip = readSafe(path.join(root, 'tip.json')),
      st = fs.lstatSync(file);
    identity ??= st.ino;
    check(
      st.ino === identity &&
        st.isFile() &&
        st.nlink === 1 &&
        st.uid === process.getuid() &&
        !(st.mode & 0o077) &&
        Number.isSafeInteger(tip.bytes) &&
        st.size >= tip.bytes &&
        tip.bytes >= bytes,
      'Journal changed.',
    );
    const heldBefore = state.imageHolds;
    const lines = [], previous = state.status, prior = state.schedule;
    if (bytes < tip.bytes) {
      const input = fs.createReadStream(file, { start: bytes, end: tip.bytes - 1 });
      for await (const line of createInterface({ input, crlfDelay: Infinity })) {
        const [key, row, h] = JSON.parse(line);
        check(digest([hash, key, row]) === h, 'Broken journal chain.');
        hash = h;
        bytes += Buffer.byteLength(line) + 1;
        if (key === 'status') {
          if (state.status && row.level !== state.status.level) {
            holds.clear();
            state.imageHolds = 0;
          }
          state.status = row;
        }
        if (key === 'schedule') state.schedule = row;
        if (key === 'launch') state.full = true;
        if (key === 'settlements') state.settlements = new Map(row.records.map(({entry}) => [entry.attempt, entry.micros]));
        if (/^(decode-part|group-check)-/.test(key)) for (const x of row.rows) if (x.hold) {
          holds.set(x.index, x.hold);
          state.imageHolds += x.hold.ids.length;
        }
        if (key === 'recovery-upgrade' && row.reviewCopy)
          state.imageHolds -= resolveImageHold(root, id, row, holds).ids.length;
        if (!/^\d+-\d+$/.test(key)) continue;
        const old = state.rows.get(key);
        state.rows.set(key, compact(row));
        if (!initial && !summary) lines.push(...render(key, row, old));
      }
    }
    check(bytes === tip.bytes && hash === tip.hash && (state.status || (pilot && !state.full && !state.rows.size)), 'Incomplete checkpoint.');
    if (!state.status) {
      const message = initial ? 'Waiting for the first pilot decisions.\n' : '';
      initial = false;
      return message;
    }
    // Show a recovery change even if neither reader has a new reply yet.
    const transition = heldBefore !== state.imageHolds || prior?.draining !== state.schedule?.draining ||
      ['luna', 'meta'].some(r => readerPhase(prior, r) !== readerPhase(state.schedule, r));
    if (!initial && !transition && !lines.length && now - lastTime < 60000 && state.status === previous) return '';
    lastTime = now;
    initial = false;
    lines.push(new Date(now).toLocaleTimeString('en-US') + ' · ' + progress(state, now));
    return lines.join('\n') + '\n';
  }
  return {
    poll,
    get stopped() {
      return state.status?.state !== 'started';
    },
  };
}

// The foreground CLI owns the signal handlers, writer locks and all request decisions.
// Only the saved journal can produce dialogue. A failed display must never abort paid work.
export async function withReadback([cmd, flag, ...args], cli, out = process.stdout) {
  if (!out.isTTY || flag !== '--readback' || args[0] !== '--workspace' || !args[1]) {
    console.error('Use pair run|resume --readback --workspace DIR in a private Terminal.');
    process.exitCode = 1;
    return;
  }
  let view, snapshot;
  try {
    view = follow(fs.realpathSync(args[1]), { pilot: cmd === 'pilot', color: !process.env.NO_COLOR && process.env.TERM !== 'dumb' });
    snapshot = await view.poll();
  } catch {
    console.error('Readback could not verify the saved checkpoint. No job started.');
    process.exitCode = 1;
    return;
  }
  out.write('Private Photo Select · new replies only · simulated speakers · Control-C pauses the job.\n');
  out.write('Exact turns match the recorded speaker label. Base USD includes the pilot and excludes prior Luna work and future replacements.\n');
  out.write('Saved checkpoint\n' + snapshot + 'Checking the workspace and preparing the queues…\n');
  let timer, pending, failed = false, done = false;
  async function tick() {
    try {
      const text = await view.poll();
      if (text) out.write(text);
      if (!done) timer = setTimeout(() => { pending = tick(); }, 1500);
    } catch {
      failed = true;
      console.error('Readback stopped. Check pair status separately. No change to the writer.');
    }
  }
  try {
    pending = tick();
    await cli([cmd, ...args]);
  } finally {
    done = true;
    clearTimeout(timer);
    await pending;
    if (!failed) await tick();
  }
}

async function main() {
  const { values: v } = parseArgs({ options: { workspace: { type: 'string' }, summary: { type: 'boolean' }, help: { type: 'boolean' } } });
  if (v.help) return console.log('pair readback --workspace DIR [--summary]');
  if (!process.stdout.isTTY && !v.summary) throw Error('Private terminal required.');
  const view = follow(fs.realpathSync(v.workspace), { ...v, color: !process.env.NO_COLOR && process.env.TERM !== 'dumb' });
  if (!v.summary)
    console.log(
      'PHOTO SELECT   ·   PRIVATE READBACK   ·   Control-C stops only this view\n' +
        'Simulated speakers. Exact turns match the recorded label.\nBase USD includes the pilot and excludes earlier Luna work, reservations and future replacements.',
    );
  for (;;) {
    const text = await view.poll();
    if (text) console.log(text);
    if (v.summary || view.stopped) break;
    await wait(1500);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(() => {
    console.error('Readback unavailable. Use a private terminal, check --help and verify the saved workspace. The runner was left alone.');
    process.exitCode = 1;
  });
