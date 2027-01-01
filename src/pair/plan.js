import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { readTerms, partition, pilotSelection, fits, pilotBound } from '../core/pairPolicy.js';
import { checkOwner } from './ownership.js';
import path from 'node:path';
import { check, digest } from '../core/anthropic.js';
import { plainFilenames } from '../core/pairLabels.js';
import { makeGroups, roles } from '../core/pairedPlan.js';
import { DEFAULT_PROMPT_PATH } from '../templates.js';
import { peoplePaths } from '../selectionPeople.js';
import {validateResources} from '../core/resourcePolicy.js';
import { destination } from '../study/store.js';
import { exclusive, Journal, put, readSafe } from './journal.js';
import { resolveInput, inventory, prepareItem, checkInventory } from './inputs.js';
import { PAIR_PROFILE, createWire, readWire } from './wire.js';
import { exposure } from './cacheRecovery.js';
import { adoptLuna, loadAdopted } from './adopt.js';

const defaults = ['Ingeborg Gerdes', 'Alexandra Munroe', 'Deborah Treisman', 'Warren Sack'];
const fileHash = (file) => digest(fs.readFileSync(file));
export const implementation = () =>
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
export async function handoff(options, run, doc = null, transition = false) {
  const source = fs.realpathSync(options.dir);
  const { dir } = await peoplePaths(source);
  const { priorArchiveDirs, archiveDir } = await resolveInput(options);
  // A plain, previously unseen source has no pin yet. Take the very same
  // private lock as withSelectionPeople, without creating a source marker.
  const writer = path.join(dir, 'selection.lock');
  check(
    dir !== source && !dir.startsWith(source + path.sep),
    'Use private people storage outside the source.'
  );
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
  const guarded = () => {
    if (!transition) checkOwner(source, doc);
    return run();
  };
  const acquire = (i) =>
    i === paths.length
      ? guarded()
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

export function checkPlan(plan, scan) {
  check(
    digest(plan.policy.profile) === digest(PAIR_PROFILE) && plan.policy.implementation === implementation(),
    'Provider or rendering implementation changed. Review the plan.'
  );
  if (plan.version === 2) {
    readSafe(plan.policyPath);
    check(
      fs.realpathSync(plan.policyPath) === plan.policyPath &&
        fileHash(plan.policyPath) === plan.policyHash &&
        (scan ? plan.policy.pilotFirst && scan.from === plan.runtime && scan.to === runtimeDigest() &&
          (scan.from === scan.to || scan.from === '2544a189b10d8af0ba020dc96a5e8acc6da3b46c563b53a235caa48df5af13bb')
          : plan.runtime === runtimeDigest()),
      'Policy or paired implementation changed.'
    );
    if(plan.policy.resourceProfile) {
      validateResources({'resource-profile':plan.policy.resourceProfile});
      check(plan.policy.throughputPolicy==='adaptive','Missing adaptive scheduling.');
    }
    if(plan.policy.throughputPolicy) check(plan.policy.schedule==='auto' && plan.policy.throughputPolicy==='adaptive' &&
      Number.isInteger(plan.policy.throughputFeatures)&&plan.policy.throughputFeatures>=1&&plan.policy.throughputFeatures<=7,
      'Invalid preparation policy.');
    if (plan.policy.cacheRecovery) check(plan.policy.schedule === 'auto' && plan.policy.cacheRecovery === 'auto' &&
      digest(plan.policy.cachePolicy) === digest(exposure()), 'Cache recovery policy changed.');
    partition(plan.inv, plan.groups);
    check(!!plan.policy.pilotFirst === !!plan.inv.pilotFirst, 'Inconsistent verification mode.');
    if (plan.policy.pilotFirst) {
      const { groups, pilot, policy } = plan;
      check(plan.basis === 'catch-up' && pilot.length === policy.pilot.groups &&
        new Set(pilot).size === pilot.length && pilot.every(i => groups[i]?.hashes?.length === 2 &&
          !groups[i].candidate && (groups[i].legacy !== 'reuse' || groups[i].proof)) &&
        digest(pilotBound(groups, policy, pilot)) === digest(plan.pilotBound), 'Invalid staged pilot.');
    }
  }
  verifyText(plan);
}

export function runtimeDigest() {
  return digest(
    [
      './cli.js',
      './decodeScan.js',
      './groupCheck.js',
      './reviewCopy.js',
      './imageHolds.js',
      './dispatch.js',
      './routine.js',
      './levelRecovery.js',
      './cacheRecovery.js',
      '../core/pairLabels.js',
      './localBallot.js',
      './filename.js',
      './speakerUpgrade.js',
      './inputs.js',
      './journal.js',
      './runner.js',
      '../finder/working.js',
      '../finder/intake.js',
      '../storage/native.js',
      './plan.js',
      './legacy.js',
      './legacyReceipts.js',
      '../core/pairLegacy.js',
      '../tokenEstimate.js',
      '../chatClient.js',
      '../providers/openai-batch.js',
      '../providers/flexResume.js',
      '../core/providerErrors.js',
      './adopt.js',
      './ownership.js',
      './launch.js',
      './queues.js',
      './performance.js',
      './preparedQueue.js',
      './hardware.js',
      './imageStore.js',
      '../core/resourcePolicy.js',
      '../core/preparationPolicy.js',
      '../core/serviceHealth.js',
      '../core/pairPolicy.js',
      '../core/pairAllocation.js',
      '../core/pairRecovery.js',
      '../core/pairSalvage.js',
      '../core/pairReceipt.js',
      '../core/pairAdopt.js',
      '../imagePreprocessor.js',
      '../selectionPeople.js',
      '../../package-lock.json',
    ].map((name) => fileHash(new URL(name, import.meta.url)))
  );
}

export function verifyText(plan) {
  check(
    digest(plan.policy.renderer) === digest(renderer()) &&
      (!plan.context || fileHash(plan.context) === plan.contextHash),
    'Context, identity policy or prompt changed.'
  );
}

// Prepare once per group, share those exact bytes, and discard after the two sends.
export async function buildGroup(group, map, context, binding, failures, record, hardware) {
  const prepare = id => prepareItem(map.get(id), binding, failures, record, hardware?.store);
  // Deferred first verification can update an image hold. Preserve its exact failure order.
  const items = hardware && !failures ? await hardware.pool.ordered(group.ids,prepare) : [];
  if (!hardware || failures) for (const id of group.ids) items.push(await prepare(id));
  if (failures?.length) return null; // All peers were checked. Never construct a shortened request.
  const start=performance.now();
  const args = { group: { ...group, items }, context };
  let luna = await createWire({ ...args, role: 'luna' });
  // A portable receipt pins the exact request, including its schema.
  if (group.proof && !group.legacy && !group.shortLabels && !group.canonicalFilenames &&
      luna.requestHash !== group.proof.requestHash) {
    // Match the signed historical body before considering a later edition.
    for (const format of [{ canonicalFilenames: true }, plainFilenames]) {
      Object.assign(args.group, format);
      luna = await createWire({ ...args, role: 'luna' });
      if (luna.requestHash === group.proof.requestHash) break;
    }
    check(luna.requestHash === group.proof.requestHash, 'The saved Luna request differs from this plan.');
  }
  const meta = await createWire({ ...args, role: 'meta' });
  record?.('serialize',performance.now()-start);
  check(luna.promptHash === meta.promptHash, 'Readers received different prompts.');
  if (group.legacy === 'reuse') {
    const { bindLegacy } = await import('./legacy.js');
    return bindLegacy(group, { luna, meta }, items, context);
  }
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
  const v2 = !!o.policy;
  if(o['resource-profile']){
    validateResources(o);
    check(o['throughput-policy']==='adaptive','Use adaptive scheduling with resource profiles.');
  }
  if(o['throughput-policy']) check(v2&&o.basis==='fresh'&&(o.schedule??'auto')==='auto'&&
    ['adaptive','classic'].includes(o['throughput-policy']),'Use automatic fresh v2 for adaptive preparation.');
  if(o['throughput-features']) check(o['throughput-policy']==='adaptive'&&/^[1-7]$/.test(o['throughput-features']),
    'Expected an adaptive feature mask between 1 and 7.');
  if (o['cache-recovery']) check(v2 && o.basis==='fresh' && o['cache-recovery']==='auto' &&
    (o.schedule ?? 'auto')==='auto', 'Cache recovery requires a fresh automatic v2 plan or reviewed upgrade.');
  if (o['level-recovery']) check(v2 && o['level-recovery'] === 'auto' && o.basis === 'fresh',
    'Automatic level recovery requires a fresh v2 plan. Use a reviewed upgrade for existing work.');
  check(
    (v2 ? ['fresh', 'catch-up'] : ['fresh', 'adopt-luna']).includes(o.basis) && o.dir,
    'Choose an available basis. Catch-up requires --policy.'
  );
  check(!o.schedule || v2, 'A schedule requires a private v2 policy.');
  const policy = terms(o);
  let policyPath, policyHash;
  if (v2) {
    check(
      Object.keys(o).every((k) =>
        [
          'workspace',
          'dir',
          'policy',
          'basis',
          'level',
          'context',
          'curators',
          'seed',
          'people-file',
          'people-policy',
          'no-people',
          'schedule',
          'level-recovery',
          'cache-recovery','throughput-policy','throughput-features','resource-profile',
        ].includes(k)
      ),
      'Set all caps and stop conditions inside the v2 policy.'
    );
    policyPath = path.resolve(o.policy);
    check(fs.realpathSync(policyPath) === policyPath, 'Use the original private policy file.');
    policyHash = fileHash(policyPath);
    Object.assign(policy, readTerms(readSafe(policyPath), o.schedule ?? 'auto'));
    if(o['resource-profile'])policy.resourceProfile=o['resource-profile'];
    if(o['throughput-policy']==='adaptive')Object.assign(policy,{throughputPolicy:'adaptive',throughputFeatures:Number(o['throughput-features']??7)});
    if (o['cache-recovery']) Object.assign(policy,{cacheRecovery:'auto',cachePolicy:exposure()});
    if (o['level-recovery']) {
      check(policy.recurse, 'Use automatic recovery on a recursive Finder project.');
      policy.levelRecovery = 'auto';
    }
    check(!policy.recovery || o.basis === 'catch-up', 'Historical recovery requires a catch-up plan.');
    check(fileHash(policyPath) === policyHash, 'Policy changed while reading.');
    check(Number(o.level ?? 1) === 1, 'Version 2 requires a full Level 1 inventory.');
  }
  const context = o.context ? fs.realpathSync(o.context) : null;
  const proofFile = o['luna-proof'] ? path.resolve(o['luna-proof']) : null;
  check(!proofFile || fs.realpathSync(proofFile) === proofFile, 'Use the original proof file.');
  check(!proofFile || o.basis === 'adopt-luna', 'A Luna proof requires adoption.');
  const opts = {
    ...(v2 && { version: 2 }),
    dir: path.resolve(o.dir),
    basis: proofFile ? 'fresh' : o.basis,
    level: positive(o.level ?? 1, 999),
    peopleFile: o['people-file'],
    policyPath: o['people-policy'],
    noPeople: !!o['no-people'],
  };
  const sources = [opts.dir, context, proofFile, opts.peopleFile, opts.policyPath, policyPath];
  destinationCheck(o.workspace, sources);
  return handoff(opts, async () => {
    const text = context ? fs.readFileSync(context, 'utf8') : '';
    const inv = await inventory({ ...opts, pilotFirst: policy.pilotFirst, onProgress: env.progress, signal: env.signal });
    const proofs = o.basis === 'adopt-luna' ? await adoptLuna({ ...inv, proofFile }) : null;
    let groups, report, supplement;
    if (o.basis === 'catch-up') {
      const { classifyLegacy } = await import('./legacy.js');
      ({ groups, report, supplement } = await classifyLegacy(inv, policy, text, {
        priorAccount: policy.priorAccount,
        signal: env.signal,
        onProgress: env.progress,
      }));
      if (report.heldGroups || report.holds.length)
        return {
          state: 'HOLD',
          report,
          next: 'Reconcile the held groups before takeover. The source is unchanged.',
        };
    } else groups = makeGroups(inv.items, policy, inv.level, proofs);
    // Catch-up and adoption keep their historical request formats.
    if (o.basis === 'fresh') for (const g of groups) Object.assign(g, plainFilenames);
    if (v2) partition(inv, groups);
    const map = new Map(inv.items.map((x) => [x.id, x]));
    let sunk = 0,
      cached = false;
    // The first non-adopted wire determines whether a cache probe is required.
    const pending = policy.pilotFirst ? pilotSelection(groups, policy, false) : null;
    const order = pending ?? groups.keys();
    for (const i of order) {
      const g = groups[i];
      env.signal?.throwIfAborted();
      if (proofs) g.proof = proofs[i];
      const wires = await buildGroup(g, map, text, pending ? inv : undefined);
      if (pending && i === pending[0] && !g.proof && wires.luna.cacheKey)
        pending.splice(1, pending.length - 1, ...pilotSelection(groups, policy, true).slice(1));
      if (g.proof) {
        await verifyLuna(g, wires.luna);
        sunk += g.proof.spentMicros;
      }
      if (v2 && !g.proof && wires.luna.cacheKey) cached = true;
      g.hashes = roles.map((r) => wires[r].requestHash);
      if ((i + 1) % 100 === 0) env.progress?.({ preparedGroups: i + 1, total: groups.length });
    }
    const plan = {
      version: v2 ? 2 : 1,
      ...(v2 && {
        generation: randomUUID(),
        runtime: runtimeDigest(),
        policyPath,
        policyHash,
        report: report ?? null,
        ...(supplement && { supplement }),
        cached,
        pilot: pilotSelection(groups, policy, cached),
      }),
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
      sunk: report?.sunkMicros ?? sunk,
    };
    if (v2) {
      if (pending) {
        check(digest(pending) === digest(plan.pilot), 'Staged pilot membership changed.');
        for (const g of groups) if (!g.hashes && g.proof) {
          g.candidate = g.proof;
          delete g.proof;
        }
      }
      plan.pilotBound = pilotBound(groups, policy, plan.pilot);
      check(
        groups.every((g) => fits(g, policy, policy.caps)),
        'Cannot reserve a whole group under these limits.'
      );
    }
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

function provisionalReport({reusedGroups, reusedPhotos, ...rest}) {
  return { ...rest, candidateGroups: reusedGroups, candidatePhotos: reusedPhotos };
}

export function preview(plan, id) {
  const { policy: p, groups, inv } = plan;
  const estimates = {};
  for (const r of roles) {
    const needed = groups.filter(g => !g.imageHold && (r !== 'luna' || !g.proof));
    const requests = needed.length,
      price = p.profile[r].reserveMicros;
    estimates[r] = {
      model: p.profile[r].model,
      effort: p.profile[r].effort,
      transport: p.profile[r].transport,
      newPhotos: needed.reduce((n, g) => n + g.ids.length, 0),
      requests,
      maxRequests: requests * 2,
      coldUsd: (requests * price) / 1e6,
      withRepairUsd: (requests * 2 * price) / 1e6,
    };
  }
  return {
    state: 'planned',
    ...(plan.version === 2 && {
      version: 2,
      report: !p.pilotFirst ? plan.report : provisionalReport(plan.report),
      ...(p.pilotFirst && { pilotFirst: true, verification: 'Pilot groups only. Other reuse is provisional.',
        pendingPhotos: inv.items.length - plan.pilot.reduce((n,i) => n+groups[i].ids.length,0) }),
      policy: p.schedule,
      accounts: p.accounts,
      destinations: roles.map((r) => p.profile[r].endpoint),
      pilotBound: plan.pilotBound,
      pilotGroups: plan.pilot.length,
      pilotCap: p.pilot.cap,
      sharedWorkers: p.sharedWorkers,
      workers: p.workers,
      adaptiveApproved: p.adaptiveApproved,
      next: 'Review the local plan and take exclusive ownership before pilot.',
    }),
    digest: id,
    basis: plan.basis,
    level: inv.level,
    photos: inv.items.length,
    groups: groups.length,
    excludedAsides: inv.excludedAsides,
    reusedLunaGroups: estimates.meta.requests - estimates.luna.requests,
    reusedLunaPhotos: estimates.meta.newPhotos - estimates.luna.newPhotos,
    heldGroups: 0,
    heldPhotos: 0,
    sunkLunaUsd: plan.sunk / 1e6,
    ...(plan.report?.priorReserveMicros && {
      priorUncertainUsd: plan.report.priorReserveMicros / 1e6,
      priorNote:
        'Unconfirmed older delivery. Estimated reserve shown separately from verified spend and new limits.',
    }),
    firstLevel: estimates,
    firstLevelMaxRequests: 2 * (estimates.luna.requests + estimates.meta.requests),
    firstLevelMaxUsd: Number((estimates.luna.withRepairUsd + estimates.meta.withRepairUsd).toFixed(6)),
    ...(p.cacheRecovery && {cacheRecovery:'auto',cachePolicy:p.cachePolicy}),
    ...(p.levelRecovery && {levelRecovery:p.levelRecovery}),
    ceilings: p.caps,
    rounds: p.rounds,
    recurse: p.recurse,
    target: p.target,
    terms: p.levelRecovery ?
      'Original filenames and local recovery. Extra readings require a cumulative retry grant and fit within all ceilings. Both providers receive photos, names and context.' :
      'Worst case at pinned base rates, cold plus one parse repair per new reader. Ceilings in micro-USD span all levels. Both providers receive photos, names and context. No automatic transport retries.',
  };
}
