import fs from 'node:fs';
import path from 'node:path';
import { check, digest } from '../core/anthropic.js';
import { makeGroups, roles } from '../core/pairedPlan.js';
import { DEFAULT_PROMPT_PATH } from '../templates.js';
import { peoplePaths } from '../selectionPeople.js';
import { destination } from '../study/store.js';
import { exclusive, Journal, put, readSafe } from './journal.js';
import { resolveInput, inventory, prepareItem, checkInventory } from './inputs.js';
import { PAIR_PROFILE, createWire, readWire } from './wire.js';
import { adoptLuna, loadAdopted } from './adopt.js';

const defaults = ['Ingeborg Gerdes', 'Alexandra Munroe', 'Deborah Treisman', 'Warren Sack'];
const fileHash = (file) => digest(fs.readFileSync(file));
const implementation = () =>
  digest(
    [
      './wire.js',
      '../core/pairWire.js',
      '../templates.js',
      '../core/finalizeCurators.js',
      '../core/anthropic.js',
      '../core/frontier.js',
      '../core/promptCaching.js',
      '../core/studyAdapters.js',
      '../core/pairedPlan.js',
      '../core/openaiProfiles.js',
      '../core/contextLinks.js',
      '../lib/people.js',
      '../providers/frontier.js',
      '../providers/study.js',
    ].map((name) => fileHash(new URL(name, import.meta.url)))
  );
const renderer = () => ({
  identity: process.env.PHOTO_SELECT_IDENTITY_POLICY || 'passthrough',
  min: process.env.PHOTO_SELECT_MINUTES_FACTOR_MIN || '1.5',
  max: process.env.PHOTO_SELECT_MINUTES_FACTOR_MAX || '2.5',
  prompt: fileHash(DEFAULT_PROMPT_PATH),
});

export function positive(x, max = 1e9) {
  check(/^[1-9]\d*$/.test(x) && Number(x) <= max, 'Expected a positive integer within limits.');
  return Number(x);
}
function amount(x) {
  const n = Math.round(Number(x) * 1e6);
  check(/^\d+(\.\d{1,6})?$/.test(x) && Number.isSafeInteger(n) && n > 0, 'Invalid USD ceiling.');
  return n;
}

function terms(o) {
  const total = {
    micros: o['budget-usd'] ? amount(o['budget-usd']) : 0,
    requests: o['request-limit'] ? positive(o['request-limit']) : 0,
  };
  const caps = { total },
    workers = {},
    accounts = {};
  for (const r of roles) {
    caps[r] = {
      micros: o[r + '-budget-usd'] ? amount(o[r + '-budget-usd']) : total.micros,
      requests: o[r + '-request-limit'] ? positive(o[r + '-request-limit']) : total.requests,
    };
    workers[r] = positive(o[r + '-workers'] ?? (r === 'luna' ? 4 : 2), 64);
    accounts[r] = o[r + '-account'] ?? null;
    check(!accounts[r] || /^[a-zA-Z0-9_.@-]{1,80}$/.test(accounts[r]), 'Invalid account label.');
  }
  const curators = o.curators === undefined ? defaults : o.curators.split(',').map((n) => n.trim());
  check(curators.every(Boolean) && new Set(curators).size === curators.length, 'Empty or repeated curator.');
  return {
    curators,
    caps,
    workers,
    accounts,
    seed: o.seed ?? 'pair-v1',
    shuffle: 'sha256-order-v1',
    rounds: positive(o.rounds ?? 12, 100),
    recurse: !o['no-recurse'],
    target: o['target-level-size'] ? positive(o['target-level-size']) : null,
    approval: 'private-inputs+retention+one-parse-repair+cold-meta+editorial-v1',
    profile: PAIR_PROFILE,
    renderer: renderer(),
    implementation: implementation(),
  };
}

// Serialize handoff with ordinary selection and each existing Flex writer.
// All locks release with their file descriptors, including on process death.
export async function handoff(options, run) {
  const source = fs.realpathSync(options.dir);
  const { dir } = await peoplePaths(source);
  const { priorArchiveDirs, archiveDir } = await resolveInput(options);
  // A plain, previously unseen source has no pin yet. Take the very same
  // private lock as withSelectionPeople, without creating a source marker.
  const writer = path.join(dir, 'selection.lock');
  check(dir !== source && !dir.startsWith(source + path.sep), 'Use private people storage outside the source.');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(dir);
  check(st.isDirectory() && !(st.mode & 0o077) && st.uid === process.getuid(), 'Unsafe people storage.');
  fs.closeSync(
    fs.openSync(writer, fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, 0o600)
  );
  const paths = [
    source,
    writer,
    ...[...priorArchiveDirs, archiveDir].map((d) => path.join(d, '.batch', 'flex-writer.lock')),
  ];
  const acquire = (i) =>
    i === paths.length
      ? run()
      : fs.existsSync(paths[i])
        ? exclusive(paths[i], () => acquire(i + 1))
        : acquire(i + 1);
  return acquire(0);
}

export function loadPlan(workspace) {
  const root = destination(workspace);
  const doc = readSafe(path.join(root, 'plan.json'));
  check(doc.plan.root === root && digest(doc.plan) === doc.digest, 'Plan changed or misplaced.');
  return doc;
}

export function checkPlan(plan) {
  check(
    digest(plan.policy.profile) === digest(PAIR_PROFILE) && plan.policy.implementation === implementation(),
    'Provider or rendering implementation changed. Review the plan.'
  );
  verifyText(plan);
}

export function verifyText(plan) {
  check(
    digest(plan.policy.renderer) === digest(renderer()) &&
      (!plan.context || fileHash(plan.context) === plan.contextHash),
    'Context, identity policy or prompt changed.'
  );
}

// Prepare once per group, share those exact bytes, and discard after the two sends.
export async function buildGroup(group, map, context) {
  const items = [];
  for (const id of group.ids) items.push(await prepareItem(map.get(id)));
  const args = { group: { ...group, items }, context };
  const luna = await createWire({ ...args, role: 'luna' });
  const meta = await createWire({ ...args, role: 'meta' });
  check(luna.promptHash === meta.promptHash, 'Readers received different prompts.');
  return { luna, meta };
}

export async function verifyLuna(group, wire) {
  const proof = group.proof;
  check(proof.requestHash === wire.requestHash, 'The saved Luna request differs from this plan.');
  const raw = await loadAdopted(proof);
  const vote = readWire(wire, raw);
  check(proof.spentMicros >= vote.costMicros, 'Unverified prior Luna spend.');
  return { vote, raw };
}

export async function planPair(o, env) {
  check(['fresh', 'adopt-luna'].includes(o.basis) && o.dir, 'Choose --dir and --basis fresh or adopt-luna.');
  const policy = terms(o);
  const context = o.context ? fs.realpathSync(o.context) : null;
  const proofFile = o['luna-proof'] ? path.resolve(o['luna-proof']) : null;
  check(!proofFile || fs.realpathSync(proofFile) === proofFile, 'Use the original proof file.');
  check(!proofFile || o.basis === 'adopt-luna', 'A Luna proof requires adoption.');
  const opts = {
    dir: path.resolve(o.dir),
    basis: proofFile ? 'fresh' : o.basis,
    level: positive(o.level ?? 1, 999),
    peopleFile: o['people-file'],
    policyPath: o['people-policy'],
    noPeople: !!o['no-people'],
  };
  const sources = [opts.dir, context, proofFile, opts.peopleFile, opts.policyPath];
  destinationCheck(o.workspace, sources);
  return handoff(opts, async () => {
    const text = context ? fs.readFileSync(context, 'utf8') : '';
    const inv = await inventory({ ...opts, onProgress: env.progress, signal: env.signal });
    const proofs = o.basis === 'adopt-luna' ? await adoptLuna({ ...inv, proofFile }) : null;
    const groups = makeGroups(inv.items, policy, inv.level, proofs);
    const map = new Map(inv.items.map((x) => [x.id, x]));
    let sunk = 0;
    for (const [i, g] of groups.entries()) {
      env.signal?.throwIfAborted();
      if (proofs) g.proof = proofs[i];
      const wires = await buildGroup(g, map, text);
      if (proofs) {
        await verifyLuna(g, wires.luna);
        sunk += g.proof.spentMicros;
      }
      g.hashes = roles.map((r) => wires[r].requestHash);
      if ((i + 1) % 100 === 0) env.progress?.({ preparedGroups: i + 1, total: groups.length });
    }
    const plan = {
      version: 1,
      root: path.join(
        fs.realpathSync(path.dirname(path.resolve(o.workspace))),
        path.basename(path.resolve(o.workspace))
      ),
      policy,
      basis: o.basis,
      context,
      contextHash: digest(text),
      inv,
      groups,
      sunk,
    };
    checkPlan(plan);
    await checkInventory(inv);
    const root = destination(o.workspace, sources, true);
    check(root === plan.root, 'Workspace changed.');
    const id = digest(plan);
    await Journal.open(root, id, true);
    put(path.join(root, 'plan.json'), { digest: id, plan });
    return preview(plan, id);
  });
}

function destinationCheck(workspace, inputs) {
  check(!fs.existsSync(workspace), 'Choose a new, private sibling workspace.');
  const dest = path.join(
    fs.realpathSync(path.dirname(path.resolve(workspace))),
    path.basename(path.resolve(workspace))
  );
  for (const f of inputs.filter(Boolean)) {
    const source = fs.realpathSync(f);
    check(!dest.startsWith(source + path.sep) && source !== dest, 'Workspace overlaps input.');
  }
  for (let p = path.dirname(dest); ; p = path.dirname(p)) {
    check(!fs.existsSync(path.join(p, '.git')), 'Use a private workspace outside Git.');
    if (path.dirname(p) === p) break;
  }
}

export function preview(plan, id) {
  const { policy: p, groups, inv } = plan;
  const estimates = {};
  for (const r of roles) {
    const adopted = r === 'luna' && plan.basis === 'adopt-luna';
    const requests = adopted ? 0 : groups.length,
      price = p.profile[r].reserveMicros;
    estimates[r] = {
      model: p.profile[r].model,
      effort: p.profile[r].effort,
      transport: p.profile[r].transport,
      newPhotos: adopted ? 0 : inv.items.length,
      requests,
      maxRequests: requests * 2,
      coldUsd: (requests * price) / 1e6,
      withRepairUsd: (requests * 2 * price) / 1e6,
    };
  }
  return {
    state: 'planned',
    digest: id,
    basis: plan.basis,
    level: inv.level,
    photos: inv.items.length,
    groups: groups.length,
    excludedAsides: inv.excludedAsides,
    reusedLunaGroups: groups.length - estimates.luna.requests,
    reusedLunaPhotos: inv.items.length - estimates.luna.newPhotos,
    heldGroups: 0,
    heldPhotos: 0,
    sunkLunaUsd: plan.sunk / 1e6,
    firstLevel: estimates,
    firstLevelMaxRequests: 2 * (estimates.luna.requests + estimates.meta.requests),
    firstLevelMaxUsd: Number((estimates.luna.withRepairUsd + estimates.meta.withRepairUsd).toFixed(6)),
    ceilings: p.caps,
    rounds: p.rounds,
    recurse: p.recurse,
    target: p.target,
    terms:
      'Worst case at pinned base rates, cold plus one parse repair per new reader. Ceilings in micro-USD span all levels. Both providers receive photos, names and context. No automatic transport retries.',
  };
}
