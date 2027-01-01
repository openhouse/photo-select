import path from 'node:path';
import { constants } from 'node:fs';
import { open, realpath, lstat, readdir } from 'node:fs/promises';
import { check, digest } from '../core/anthropic.js';
import { finalizeCurators } from '../core/finalizeCurators.js';
import { PAIR_PROFILE, readWire, packet } from '../core/pairWire.js';
import { chargeUnits, unitsPerUSD, verifiedRead, queuedCachePolicy } from '../core/openaiProfiles.js';
import {
  holdReport,
  rebuildSettledPeers,
  partitionLegacy,
  nativeAdapter,
  ordinaryWire,
} from '../core/pairLegacy.js';
import { countGithubTextTokens } from '../core/githubBrief.js';
import { computeOutputBudget } from '../tokenEstimate.js';
import { buildPrompt, DEFAULT_PROMPT_PATH } from '../templates.js';
import { schemaForBatch } from '../chatClient.js';
import { safeId, extractStructured } from '../providers/openai-batch.js';
import { additionalSettlements, readPriorHold } from '../providers/flexWindow.js';
import { reviewedGroups } from '../providers/settleFlex.js';
import { reconcileDecisionFilenames } from '../core/reconcileDecisionFilenames.js';
import { recoveryReceipts, verifyRecovery, verifySettledFlex } from './legacyReceipts.js';
import { auditLuna } from './adopt.js';

export async function auditLegacy({ dir, level = 1 }) {
  const observedAt = new Date().toISOString();
  const a = await auditLuna({ dir, level });
  const counts = {};
  try {
    requireProof(level === 1);
    const base = path.join(await realpath(dir), '_level-001', '.batch');
    const tickets = await readdir(path.join(base, 'tickets'));
    const events = lines(await read(path.join(base, 'jobs.ndjson'))).map((line) => JSON.parse(line));
    const batches = new Map();
    for (const e of events) if (['submitted', 'status'].includes(e.event)) batches.set(e.custom_id, e.status);
    counts.primaryTickets = tickets.filter((f) => f.endsWith('.ticket.json')).length;
    counts.writerClaims = tickets.filter((f) => /^flex-v1-/.test(f)).length;
    counts.batchTickets = batches.size;
    counts.batchWithoutCompletion = [...batches.values()].filter((v) => v !== 'completed').length;
    counts.deliveryErrors = events.filter((e) => e.event === 'submit_error').length;
    counts.settledPhotos = 0;
    for (const f of await readdir(base)) {
      if (/^flex-settled-(v1|v2-[a-f0-9]{64})\.json$/.test(f))
        counts.settledPhotos += (await json(base, f)).record.moves.length;
    }
  } catch {
    a.holds.push('MOVING_OR_UNREADABLE');
  }
  return {
    ...a,
    ...counts,
    state: 'OBSERVATION',
    observedAt,
    completedAt: new Date().toISOString(),
    moving: a.active,
    authoritative: false,
    next: 'Only a drained, locked catch-up plan can establish reuse.',
  };
}

const model = PAIR_PROFILE.luna.model;
const requireProof = (ok) => check(ok, 'Unverified predecessor evidence.');
const optional = async (operation) =>
  operation.catch((e) => {
    if (e.code !== 'ENOENT') throw e;
  });
const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const read = async (file) => {
  requireProof((await realpath(file)) === file);
  const handle = await open(file, flags);
  try {
    const st = await handle.stat();
    requireProof(st.isFile() && st.nlink === 1 && st.size <= 256 * 1024 * 1024);
    return await handle.readFile('utf8');
  } finally {
    await handle.close();
  }
};
const json = async (...parts) => JSON.parse(await read(path.join(...parts)));
const catalog = ['inputs', 'tickets', 'status', 'results'];
const lines = (s) => s.split('\n').filter(Boolean);
const claimFile = (paths) => 'flex-v1-' + digest([paths, false]) + '.json';
const moveFile = (source, name, vote) => {
  const key = digest(name);
  return path.join(source, '_' + vote, '.photo-materialization', key.slice(0, 2), key + '.json');
};

// Evidence is read under the handoff locks. Recheck both ledger entries and
// materialization receipts at resume. No pictures or labels enter this report.
async function snapshot(inv) {
  const base = path.join(inv.archiveDir, '.batch');
  const names = (await readdir(base)).sort();
  const files = [],
    entries = {};
  requireProof((await realpath(base)) === base);
  for (const name of names) {
    if (!catalog.includes(name)) {
      requireProof(
        /^(jobs\.ndjson|queued-order-v1\.json|prior-hold-v1\.json|flex-(settled|review)-(v1|v2-[a-f0-9]{64})\.json|flex-writer\.lock)$/.test(
          name
        )
      );
      if (name !== 'flex-writer.lock') files.push(path.join(base, name));
    } else {
      const folder = path.join(base, name);
      requireProof((await lstat(folder)).isDirectory());
      entries[name] = new Set((await readdir(folder)).sort());
      for (const leaf of entries[name]) files.push(path.join(folder, leaf));
    }
  }
  for (const name of catalog) entries[name] ??= new Set();
  for (const item of inv.items) {
    requireProof(
      path.basename(item.filename) === item.filename && ['source', 'keep', 'aside'].includes(item.location)
    );
    if (item.location !== 'source') files.push(moveFile(inv.sourceDir, item.filename, item.location));
  }
  const stamps = [];
  for (let i = 0; i < files.length; i += 32)
    stamps.push(
      ...(await Promise.all(
        files.slice(i, i + 32).map(async (file) => {
          const s = await optional(lstat(file, { bigint: true }));
          if (!s) return [file, null];
          requireProof(s.isFile() && s.nlink === 1n);
          return [file, String(s.dev), String(s.ino), String(s.ctimeNs), String(s.mtimeNs), String(s.size)];
        })
      ))
    );
  return {
    base,
    entries,
    names,
    sourceDigest: digest([base, names.filter((n) => n !== 'flex-writer.lock'), stamps]),
  };
}
export async function verifyLegacy(inv, report, supplement) {
  if (inv.basis && inv.basis !== 'catch-up') return;
  try {
    if (report?.supplementDigest) {
      requireProof(supplement && digest(supplement) === report.supplementDigest);
      await verifyRecovery(supplement.directory, supplement.manifest);
    }
    requireProof(report?.sourceDigest && (await snapshot(inv)).sourceDigest === report.sourceDigest);
  } catch {
    throw Error('Original Luna evidence changed. Reconcile before continuing.');
  }
}

async function moved(inv, item, vote) {
  requireProof((vote === 'keep' || vote === 'aside') && item.location === vote);
  const state = await json(moveFile(inv.sourceDir, item.filename, vote));
  const move = state.current;
  requireProof(
    state.name === item.filename &&
      !state.pending &&
      move?.role === '_' + vote &&
      move.outcome === 'moved' &&
      move.sha256 === item.hash &&
      move.sourcePath === path.join(inv.sourceDir, item.filename)
  );
  requireProof(
    !(await optional(lstat(moveFile(inv.sourceDir, item.filename, vote === 'keep' ? 'aside' : 'keep'))))
  );
}

// Original panel v1 had a strict response schema and only the default prompt.
// Reproduce both on replay. Never append a modern editorial instruction.
async function renderedGroup(group, items, context, limits) {
  const files = items.map((i) => i.filename),
    curators = group.roster;
  const rendered = await buildPrompt(DEFAULT_PROMPT_PATH, { images: files, curators, contextText: context });
  const { prompt, promptCachePrefix: prefix, minutesMin, minutesMax } = rendered;
  requireProof(context && prefix?.endsWith(context));
  const panel = schemaForBatch(files, curators, { minutesMin, minutesMax });
  const schema = JSON.stringify(panel.schema);
  const { content } = packet({ items, roster: curators }, prompt, prefix);
  const metadata = content.map((b) => b.text || '').join('');
  const estimatedInputTokens =
    limits.prefixTokens +
    countGithubTextTokens(prompt.slice(prefix.length) + schema + metadata) +
    4096 * files.length;
  const budget = computeOutputBudget({
    model,
    effort: 'max',
    estimatedInputTokens,
    minutesMin,
    minutesMax,
    decisionsCount: items.length,
    imageCount: items.length,
    curatorCount: curators.length,
    baseCuratorCount: limits.base,
    dynamicCuratorCount: curators.length - limits.base,
    promptChars: prompt.length,
    schemaChars: schema.length,
    verbosity: limits.verbosity,
  });
  const request = ordinaryWire(
    { items, roster: curators },
    rendered,
    limits.prefixTokens,
    { ...limits, computed: budget.maxOutputTokens },
    panel
  );
  return { request, prompt, content, minutesMin, minutesMax };
}

export async function bindLegacy(group, wires, items, context) {
  if (group.legacy !== 'reuse') return wires;
  const proof = group.proof;
  requireProof(
    proof.native &&
      proof.limits.prefixTokens === wires.luna.prefixTokens &&
      digest(items.map((i) => i.id)) === digest(group.ids)
  );
  const { request, prompt, content } = await renderedGroup(group, items, context, proof.limits);
  requireProof(digest(request) === proof.requestHash);
  const promptHash = digest(prompt);
  // Repeat the prompt's existing output whitelist on the user channel.
  // No old answers or new editorial directions travel to the second reader.
  const format =
    'Allowed JSON keys: minutes, decisions. Speakers: ' +
    JSON.stringify(group.roster) +
    '. Filenames: ' +
    JSON.stringify(items.map((i) => i.filename)) +
    '.';
  const messages = [
    { role: 'system', content: prompt },
    {
      role: 'user',
      content: [
        { type: 'text', text: format },
        ...content.map((b) =>
          b.type === 'input_text'
            ? { type: 'text', text: b.text }
            : { type: 'image_url', image_url: { url: b.image_url } }
        ),
      ],
    },
  ];
  const meta = { ...wires.meta.request, messages };
  return {
    luna: {
      ...wires.luna,
      request,
      promptHash,
      requestHash: proof.requestHash,
      ...(proof.nativeReceipt && { nativeReceipt: proof.nativeReceipt }),
      cacheKey: request.prompt_cache_key,
    },
    meta: { ...wires.meta, request: meta, promptHash, requestHash: digest(meta) },
  };
}

function originalRequestId(archiveDir, group, items, rendered, limits) {
  const rel = path.relative(process.cwd(), archiveDir);
  const key = rel && !rel.startsWith('..') ? rel : archiveDir;
  const hash = digest(
    [
      key,
      model,
      rendered.prompt,
      group.roster.join(','),
      'max',
      limits.verbosity || '',
      rendered.minutesMin,
      rendered.minutesMax,
      ...items.map((i) => i.filename),
    ].join('')
  );
  return 'ps:' + key + '|sha256:' + hash;
}

function checkLabels(body, names) {
  const frame = body.input.at(-1);
  const labels = frame.content
    .filter((b) => b.type === 'input_text' && b.text.startsWith('{'))
    .map((b) => JSON.parse(b.text).filename);
  const pictures = frame.content.filter((b) => b.type === 'input_image');
  requireProof(
    frame.role === 'user' && labels.length === pictures.length && digest(labels) === digest(names)
  );
  return pictures;
}

async function readAnswer(ctx, ticket, record, rawPath, line, claim, settledV1 = false) {
  const { inv, policy, context, priorAccount, byName, base, ledger } = ctx;
  const names = ticket.used_images;
  const id = ticket.custom_id,
    role = ticket.cache_role;
  const budget = ticket.output_budget;
  const status = await json(base, 'status', safeId(id) + '.status.json');
  const result = JSON.parse(line),
    raw = result.response?.body;
  const events = ledger.get(id) ?? [];
  const [event] = events.filter((e) => e.event === 'completed');
  requireProof(
    event &&
      events.every(
        (e) =>
          e === event ||
          (e.event === 'reused' && e.batch_id === ticket.batch_id) ||
          (e.event === 'submit_error' && e.status === 429 && e.ts <= event.ts)
      ) &&
      event.batch_id === ticket.batch_id &&
      event.endpoint === '/v1/responses' &&
      event.status === 'completed' &&
      event.service_tier === 'flex' &&
      event.cache_role === role &&
      digest(event.output_budget) === digest(budget) &&
      record.custom_id === id &&
      record.url === ticket.endpoint &&
      record.method === 'POST' &&
      record.url === event.endpoint &&
      record.body.service_tier === 'flex' &&
      [ticket.model, record.body.model, budget.model].every((m) => m === model) &&
      record.body.reasoning?.effort === budget.effort &&
      record.body.max_output_tokens === budget.max_output_tokens &&
      ticket.status === 'completed' &&
      ['seed', 'probe', 'reader'].includes(role) &&
      result.custom_id === id &&
      result.response.status_code === 200 &&
      [raw, status].every(
        (v) =>
          v.id === ticket.batch_id &&
          v.status === 'completed' &&
          v.service_tier === 'flex' &&
          digest(v.usage) === digest(event.usage)
      ) &&
      !raw.error &&
      !raw.incomplete_details &&
      (raw.model === model || /^gpt-6-luna-\d{4}-\d{2}-\d{2}$/.test(raw.model)) &&
      (!raw.reasoning?.effort || raw.reasoning.effort === budget.effort)
  );
  const required = Math.ceil(ctx.prefixTokens * queuedCachePolicy.minimumReadFraction);
  if (settledV1) {
    checkLabels(record.body, names);
    ctx.charge(raw, id);
    return;
  }
  const oldWindow =
    ctx.supplement && claim && event.window !== undefined && !Object.hasOwn(ticket, 'required_cached_tokens');
  const minimum = oldWindow ? required : ticket.required_cached_tokens;
  const incomplete =
    ctx.supplement &&
    claim &&
    Object.keys(claim).sort().join(',') === 'digest,role' &&
    ctx.current.has(digest(names)) &&
    names.every((n) => byName.get(n).location === 'source');
  if (claim || ticket.required_cached_tokens !== undefined || event.window !== undefined) {
    requireProof(
      (incomplete || (claim?.id === ticket.batch_id && claim.result === digest(line))) &&
        claim.role === role &&
        claim.digest === digest([id, record.body]) &&
        Number.isSafeInteger(minimum) &&
        minimum > 0 &&
        verifiedRead(event.usage, minimum, role === 'seed')
    );
  }
  const spentMicros = ctx.charge(raw, id);
  const pictures = checkLabels(record.body, names);
  const original = extractStructured(raw).text;
  const fixed = ctx.supplement
    ? reconcileDecisionFilenames(original, names, { repairCameraTime: true })
    : null;
  const answer = JSON.parse(fixed?.reply ?? original);
  const items = names.map((n) => byName.get(n));
  if (incomplete) {
    const votes = answer.decisions.map((d) => d.filename);
    requireProof(votes.length !== names.length || !names.every((n) => votes.includes(n)));
    return { names, legacy: 'replace', reason: 'INVALID_METERED_REPLY' };
  }
  const covered = await checkFiling(ctx, names, answer.decisions);
  if (!covered) for (const n of names) ctx.verifiedOrdinary.add(n);
  requireProof(priorAccount && priorAccount === policy.accounts.luna);
  requireProof(!inv.peopleEdition || inv.peopleEdition === 'disabled' || inv.peopleEdition === inv.peoplePin);
  const replace = (reason) => ({ names, legacy: 'replace', reason });
  if (covered) return replace('COVERED_ORIGINAL');
  if (fixed?.repairs.length) return replace('CORRECTED_FILENAME');
  if (budget.effort !== 'max') return replace('OTHER_EFFORT');
  const { finalCurators: roster } = finalizeCurators(policy.curators, items);
  const prepared = items.map((i, n) => ({ ...i, dataUrl: pictures[n].image_url }));
  for (const [idx, item] of prepared.entries()) {
    const bytes = Buffer.from(item.dataUrl.split(',')[1], 'base64');
    const historical = { hash: digest(bytes), bytes: bytes.length };
    // This receipt may be a candidate. Only a new render of the pinned original can verify it.
    if (inv.pilotFirst) {
      const prior = items[idx].priorPreparation;
      requireProof(!prior || digest(prior) === digest(historical));
      items[idx].priorPreparation = historical;
    }
    if (
      item.dataUrl !== 'data:image/jpeg;base64,' + bytes.toString('base64') ||
      (!inv.pilotFirst && (historical.hash !== item.preparedHash || bytes.length !== item.preparedBytes))
    )
      return hold(names, 'DIFFERENT_PREPARATION');
  }
  const limits = {
    adapter: nativeAdapter,
    verbosity: record.body.text.verbosity,
    base: policy.curators.length,
    max: record.body.max_output_tokens,
    prefixTokens: ctx.prefixTokens,
  };
  if (!required || (claim && required !== minimum)) return replace('DIFFERENT_CONTEXT');
  requireProof(verifiedRead(event.usage, required, role === 'seed'));
  let rendered;
  try {
    rendered = await renderedGroup({ roster }, prepared, context, limits);
  } catch {
    return replace('DIFFERENT_PROFILE');
  }
  const requestHash = digest(record.body);
  if (digest(rendered.request) !== requestHash) return replace('DIFFERENT_WIRE');
  requireProof(originalRequestId(inv.archiveDir, { roster }, items, rendered, limits) === id);
  const nativeReceipt = ctx.supplement ? { adapter: nativeAdapter, rawHash: digest(raw), requestHash } : null;
  let dialogueReview = false;
  try {
    const vote = readWire(
      {
        role: 'luna',
        requestHash,
        nativeReceipt,
        files: names,
        roster,
        prefixTokens: ctx.prefixTokens,
        cacheKey: record.body.prompt_cache_key,
      },
      raw
    );
    dialogueReview = !!vote.dialogueReview;
  } catch {
    return replace('DIFFERENT_OUTPUT_CONTRACT');
  }
  return {
    names,
    legacy: 'reuse',
    proof: {
      native: true,
      requestHash,
      rawHash: digest(raw),
      rawPath,
      repair: false,
      spentMicros,
      limits,
      ...(nativeReceipt && { nativeReceipt, dialogueReview }),
    },
  };
}

const hold = (names, reason) => ({ names, legacy: 'hold', reason });
const usableNames = (ctx, names) =>
  Array.isArray(names) &&
  names.length > 0 &&
  names.length <= 10 &&
  new Set(names).size === names.length &&
  names.every((n) => typeof n === 'string' && ctx.byName.has(n));

// The signed successor owns the filing where it superseded an earlier
// request. Keep the old meter and inspect every unaffected filing as usual.
async function checkFiling(ctx, names, decisions) {
  const votes = new Map(decisions.map((d) => [d.filename, d.decision]));
  const covered = names.some((n) => ctx.superseded.has(n));
  requireProof(covered || (decisions.length === names.length && votes.size === names.length));
  await Promise.all(
    names.map((n) => {
      if (ctx.superseded.has(n)) return;
      requireProof(decisions.filter((d) => d.filename === n).length === 1);
      return moved(ctx.inv, ctx.byName.get(n), votes.get(n));
    })
  );
  return covered;
}

async function settleGroups(ctx, packet, closed) {
  requireProof(
    packet.version === closed.version &&
      packet.level === ctx.inv.archiveDir &&
      packet.order === closed.order &&
      packet.prior === closed.prior &&
      digest(packet) === closed.packet
  );
  reviewedGroups(packet, new Set(closed.moves.map(([name]) => name)));
  const moves = new Map(closed.moves.map(([name, vote, , hash]) => [name, { vote, hash }]));
  requireProof(moves.size === closed.moves.length);
  for (const group of packet.groups) {
    const { used, apply, request, response, reply, raw } = group;
    requireProof(
      usableNames(ctx, used) &&
        usableNames(ctx, apply) &&
        ['recovered', 'replacement'].includes(group.kind) &&
        group.model === model &&
        typeof request === 'string' &&
        /^resp_[\w-]+$/.test(response) &&
        !ctx.settled.has(request)
    );
    const votes = new Map(reply.decisions.map((d) => [d.filename, d.decision]));
    for (const n of apply) {
      const move = moves.get(n),
        item = ctx.byName.get(n);
      requireProof(
        used.includes(n) &&
          move &&
          move.vote === votes.get(n) &&
          item.hash === move.hash &&
          item.location === move.vote &&
          moves.delete(n) &&
          !ctx.applied.has(n)
      );
      ctx.applied.add(n);
    }
    ctx.settled.set(request, group);
    // Recovery may have changed the cohort or corrected a filename. Never
    // elevate the corrected votes to original ordinary Max answers.
    const row = { names: apply, legacy: 'replace', reason: 'SETTLED_SUCCESSOR' };
    if (closed.version === 2) {
      requireProof(
        raw?.id === response &&
          raw.service_tier === 'flex' &&
          raw.status === 'completed' &&
          digest(raw) === group.evidence &&
          digest(used) === digest(apply) &&
          ctx.settledClaims.get(group.requestDigest) ===
            claimFile(used.map((n) => path.join(ctx.inv.sourceDir, n))) &&
          ctx.current.has(digest(used)) &&
          (raw.model === model || /^gpt-6-luna-\d{4}-\d{2}-\d{2}$/.test(raw.model)) &&
          (!raw.reasoning?.effort || raw.reasoning.effort === group.effort)
      );
      const corrected = reconcileDecisionFilenames(extractStructured(raw).text, used, {
        repairCameraTime: group.kind === 'recovered',
      });
      requireProof(
        digest(JSON.parse(corrected.reply)) === digest(reply) &&
          digest(corrected.repairs) === digest(group.repairs ?? [])
      );
      if (group.kind === 'replacement') {
        const { claim, receipt, text } = group.replacement;
        requireProof(
          claim?.custom_id === request &&
            claim.digest === group.requestDigest &&
            receipt.approval === claim.approval &&
            receipt.claimHash === digest(claim) &&
            receipt.id === response &&
            receipt.status === 200 &&
            receipt.responseHash === digest(text) &&
            digest(JSON.parse(text)) === group.evidence
        );
        if (ctx.supplement) {
          const events = ctx.ledger.get(request);
          requireProof(
            events?.length === 1 &&
              events[0].event === 'submit_error' &&
              events[0].status === 520 &&
              events[0].service_tier === 'flex' &&
              !events[0].batch_id
          );
          ctx.uncertain.set(request, group.requestDigest);
          requireProof(ctx.uncertain.size <= ctx.policy.recovery.maxUncertainRequests);
          row.reason = 'SETTLED_520';
        } else Object.assign(row, hold(apply, 'ORIGINAL_DELIVERY_UNCERTAIN'));
      }
      ctx.charge(raw, request);
    } else if (ctx.supplement) {
      if (group.kind === 'replacement') {
        ctx.charge(await ctx.supplement.replacement(group), request);
        for (const n of apply) ctx.superseded.add(n);
        ctx.successors.push(apply);
        continue;
      }
      ctx.v1.set(request, packet);
    } else if (
      !ctx.events.some((e) => e.event === 'completed' && e.batch_id === response && e.custom_id === request)
    ) {
      Object.assign(row, hold(apply, 'UNMETERED_SETTLEMENT'));
    }
    if (!ctx.priorAccount || ctx.priorAccount !== ctx.policy.accounts.luna)
      Object.assign(row, hold(apply, 'ACCOUNT_EVIDENCE'));
    ctx.rows.push(row);
  }
  requireProof(!moves.size);
}

async function settlements(ctx, order) {
  const { inv, entries, base } = ctx;
  const prior = await readPriorHold(inv.archiveDir);
  requireProof(!prior || prior.closed);
  const template = await read(DEFAULT_PROMPT_PATH);
  // Verify the ordinary writer's selection binding before absence of a claim
  // can count as unsubmitted. A completed receipt is checked independently.
  ctx.boundOrder = ['max', 'xhigh'].some((effort) =>
    ['high', undefined, 'medium', 'low'].some(
      (verbosity) =>
        order.flex ===
        digest([
          model,
          effort,
          verbosity,
          ctx.policy.curators,
          ctx.context,
          template,
          ...(prior ? [prior.digest] : []),
        ])
    )
  );

  const packets = await additionalSettlements(inv.archiveDir, order, prior);
  if (prior?.closed) packets.push(prior.closed);
  if (!prior?.closed && ctx.names.includes('flex-review-v1.json')) throw Error('Missing settlement.');
  if (ctx.supplement) {
    const seals = packets.map((x) => digest(x)).sort();
    requireProof(
      digest(seals) === digest([...ctx.policy.recovery.settlements].sort()) &&
        ctx.boundOrder &&
        ctx.priorAccount &&
        ctx.policy.accounts.luna === ctx.priorAccount
    );
  }
  for (const closed of packets) {
    for (const [file, hash] of closed.claims) {
      requireProof(
        entries.tickets.delete(file) &&
          /^flex-v1-[a-f0-9]{64}\.json$/.test(file) &&
          digest(await json(base, 'tickets', file)) === hash
      );
      const claim = await json(base, 'tickets', file);
      requireProof(
        !claim.id &&
          !claim.result &&
          /^[0-9a-f]{64}$/.test(claim.digest) &&
          !ctx.settledClaims.has(claim.digest)
      );
      ctx.settledClaims.set(claim.digest, file);
    }
    const file = closed.version === 1 ? 'flex-review-v1.json' : 'flex-review-v2-' + closed.packet + '.json';
    await settleGroups(ctx, await json(base, file), closed);
  }
  if (prior) {
    for (const row of prior.orphans) {
      requireProof(
        path.basename(row.file) === row.file &&
          entries.inputs.has(row.file) &&
          usableNames(ctx, row.images) &&
          (ctx.supplement || row.images.every((n) => ctx.applied.has(n)))
      );
      const matching = lines(await read(path.join(base, 'inputs', row.file))).find(
        (line) => digest(line) === row.hash
      );
      requireProof(matching && JSON.parse(matching).custom_id === row.custom_id);
      if (ctx.supplement) {
        const { body } = JSON.parse(matching);
        checkLabels(body, row.images);
        for (const n of row.images) if (!ctx.applied.has(n)) ctx.orphanPeers.add(n);
      }
      ctx.resolved.add(row.custom_id);
    }
  }
}

async function ticketRow(ctx, file) {
  const { base, entries } = ctx;
  const ticket = await json(base, 'tickets', file);
  const id = ticket.custom_id,
    names = ticket.used_images;
  requireProof(
    typeof id === 'string' &&
      file === safeId(id) + '.ticket.json' &&
      !ctx.seen.has(id) &&
      usableNames(ctx, names)
  );
  ctx.seen.add(id);
  const paths = names.map((n) => path.join(ctx.inv.sourceDir, n));
  const key = claimFile(paths);
  const status = safeId(id) + '.status.json',
    input = safeId(id) + '.jsonl';
  const claim = entries.tickets.delete(key) ? await json(base, 'tickets', key) : null;
  const filed = entries.status.delete(status);
  const assigned = ctx.settled.get(id);
  if (ticket.service_tier !== 'flex') {
    // Old Batch submissions share input and output files. An incomplete
    // status or an absent result must never be promoted to new work.
    requireProof(
      !claim &&
        ticket.endpoint === '/v1/responses' &&
        ticket.model === model &&
        /^batch_[a-zA-Z0-9_-]+$/.test(ticket.batch_id)
    );
    ctx.batches.set(id, ticket);
    return;
  }
  const result = ticket.batch_id + '.jsonl';
  const rawPath = path.join(base, 'results', result);
  try {
    requireProof(
      /^resp_[\w-]+$/.test(ticket.batch_id) &&
        filed &&
        entries.inputs.delete(input) &&
        entries.results.delete(result)
    );
    const line = await read(rawPath);
    const inputText = await read(path.join(base, 'inputs', input));
    const req = JSON.parse(inputText);
    if (assigned && ctx.v1.has(id)) {
      const packet = ctx.v1.get(id);
      const text = (...p) => read(path.join(base, ...p));
      await verifySettledFlex({
        ticket,
        group: assigned,
        packet,
        inputText,
        resultText: line,
        ticketText: await text('tickets', file),
        statusText: await text('status', status),
        jobsText: ctx.log,
        orderText: await text('queued-order-v1.json'),
        claimText: packet.addendum?.request === id ? await text('tickets', key) : null,
      });
      await readAnswer(ctx, ticket, req, rawPath, line, claim, true);
      return;
    }
    if (assigned) {
      const answer = JSON.parse(line);
      requireProof(
        assigned.response === ticket.batch_id &&
          digest(assigned.used) === digest(names) &&
          req.custom_id === id &&
          (!assigned.requestDigest || assigned.requestDigest === digest([id, req.body])) &&
          answer.custom_id === id &&
          answer.response.status_code === 200 &&
          digest(answer.response.body) === assigned.evidence &&
          answer.response.body.id === ticket.batch_id
      );
      ctx.charge(answer.response.body, id);
      return;
    }
    requireProof(!ctx.current.has(digest(names)) || claim);
    ctx.rows.push(await readAnswer(ctx, ticket, req, rawPath, line, claim));
  } catch {
    ctx.rows.push(
      hold(
        names,
        !ctx.priorAccount || ctx.priorAccount !== ctx.policy.accounts.luna
          ? 'ACCOUNT_EVIDENCE'
          : 'FLEX_RECONCILIATION'
      )
    );
  }
}

// Batch used the same photo format but a different service tier. It never
// proves a Max Flex vote. Quote a replacement only after every ticket, meter,
// input, output, status and filing in the shared job is independently closed.
async function accountBatch(ctx) {
  const batchResults = new Map();
  for (const file of ctx.entries.results) {
    if (!/^batch_[a-zA-Z0-9_-]+\.jsonl$/.test(file)) {
      ctx.report.holds.push('UNBOUND_RESULT');
      continue;
    }
    const data = lines(await read(path.join(ctx.base, 'results', file)));
    requireProof(data.length > 0);
    for (const line of data) {
      const row = JSON.parse(line);
      const ticket = ctx.batches.get(row.custom_id);
      requireProof(ticket?.batch_id + '.jsonl' === file && !batchResults.has(row.custom_id));
      batchResults.set(row.custom_id, row);
    }
  }
  for (const [id, ticket] of ctx.batches) {
    const saved = ctx.external.get(id);
    if (saved) {
      requireProof(!batchResults.has(id));
      ctx.charge(saved.row.response.body, id);
    }
    const names = ticket.used_images;
    if (ctx.settled.has(id)) {
      requireProof(digest(ctx.settled.get(id).used) === digest(names));
      // A v1 review without a provider meter remains held even when filed.
      continue;
    }
    try {
      const events = ctx.ledger.get(id) ?? [];
      const status = await json(ctx.base, 'status', safeId(id) + '.status.json');
      const result = saved?.row ?? batchResults.get(id),
        raw = result?.response?.body;
      requireProof(
        ctx.batchInputs.has(id) &&
          (saved
            ? ticket.status === 'in_progress' && status.status === 'in_progress'
            : ticket.status === 'completed' && status.status === 'completed') &&
          status.id === ticket.batch_id &&
          status.input_file_id === ticket.input_file_id &&
          events[0]?.event === 'submitted' &&
          events.at(-1)?.status === status.status &&
          events.every((e, i) => e.batch_id === ticket.batch_id && (i === 0 || e.event === 'status')) &&
          result?.response?.status_code === 200 &&
          /^resp_[a-zA-Z0-9_-]+$/.test(raw.id) &&
          raw.status === 'completed' &&
          ['default', 'batch', 'auto'].includes(raw.service_tier) &&
          !raw.error &&
          !raw.incomplete_details &&
          (raw.model === model || /^gpt-6-luna-\d{4}-\d{2}-\d{2}$/.test(raw.model))
      );
      ctx.charge(raw, id);
      const decisions = JSON.parse(extractStructured(raw).text).decisions;
      const covered = await checkFiling(ctx, names, decisions);
      requireProof(ctx.priorAccount && ctx.priorAccount === ctx.policy.accounts.luna);
      ctx.rows.push({
        names,
        legacy: 'replace',
        reason: covered ? 'COVERED_ORIGINAL' : 'OTHER_SERVICE_TIER',
      });
    } catch {
      ctx.rows.push(hold(names, 'BATCH_RECONCILIATION'));
    }
  }
}

async function outstanding(ctx) {
  const { base, entries } = ctx;
  for (const file of entries.inputs) {
    requireProof(file.endsWith('.jsonl'));
    const data = lines(await read(path.join(base, 'inputs', file)));
    requireProof(data.length > 0);
    for (const line of data) {
      const { custom_id: id, body } = JSON.parse(line);
      const names = body.input
        .at(-1)
        .content.filter((b) => b.type === 'input_text' && b.text.startsWith('{'))
        .map((b) => JSON.parse(b.text).filename);
      requireProof(usableNames(ctx, names));
      if (ctx.batches.has(id)) {
        const ticket = ctx.batches.get(id);
        requireProof(
          !ctx.batchInputs.has(id) &&
            digest(ticket.used_images) === digest(names) &&
            body.model === model &&
            ticket.output_budget.effort === body.reasoning.effort &&
            body.max_output_tokens === ticket.output_budget.max_output_tokens
        );
        if (ctx.supplement && (ctx.v1.has(id) || ticket.status !== 'completed')) {
          const saved = await ctx.supplement.batch(ticket, line, ctx.settled.get(id) ?? null);
          ctx.external.set(id, saved);
        }
        ctx.batchInputs.add(id);
        continue;
      }
      if (ctx.resolved.has(id)) continue;
      const linked = ctx.settled.get(id);
      if (linked && digest(linked.used) === digest(names) && linked.requestDigest === digest([id, body])) {
        if (ctx.uncertain.has(id)) {
          requireProof(
            !ctx.originals.has(id) &&
              body.model === model &&
              body.service_tier === 'flex' &&
              body.reasoning?.effort === linked.effort &&
              body.max_output_tokens <= PAIR_PROFILE.luna.max
          );
          ctx.originals.add(id);
        }
        continue;
      }
      if (
        ctx.applied.size &&
        names.every((n) => ctx.applied.has(n)) &&
        ctx.settledClaims.has(digest([id, body]))
      ) {
        ctx.resolved.add(id);
        continue;
      }
      ctx.rows.push(hold(names, 'UNACKNOWLEDGED_INPUT'));
    }
  }
  for (const e of ctx.events) {
    if (ctx.seen.has(e.custom_id) || ctx.resolved.has(e.custom_id)) continue;
    if (ctx.settled.has(e.custom_id) && e.event === 'submit_error' && e.status === 520) continue;
    ctx.report.holds.push('UNRESOLVED_EVENT');
  }
  for (const g of ctx.settled.values()) {
    if (g.kind === 'recovered' && !ctx.seen.has(g.request)) ctx.report.holds.push('MISSING_SETTLED_TICKET');
  }
  requireProof(ctx.uncertain.size === ctx.originals.size);
  if (ctx.supplement) {
    for (const id of ctx.v1.keys()) if (ctx.batches.has(id)) requireProof(ctx.external.has(id));
  }
  await accountBatch(ctx);
  if (entries.tickets.size || entries.status.size) ctx.report.holds.push('UNBOUND_CLAIM');
}

// Keep the replay bounded to one original request at a time. All accesses
// here are local reads. The caller owns project, people, level and workspace.
async function inspect(inv, policy, context, opts) {
  const report = { ...holdReport(inv.items.length), heldPhotos: 0, holds: [], sunkRequests: 0 };
  const charged = new Map(),
    ledger = new Map();
  const ctx = {
    ...(await snapshot(inv)),
    inv,
    policy,
    context,
    report,
    priorAccount: opts.priorAccount,
    rows: [],
    byName: new Map(inv.items.map((i) => [i.filename, i])),
    seen: new Set(),
    batches: new Map(),
    batchInputs: new Set(),
    current: new Map(),
    ledger,
    applied: new Set(),
    settled: new Map(),
    settledClaims: new Map(),
    resolved: new Set(),
    supplement: policy.recovery ? await recoveryReceipts(policy.recovery.directory) : null,
    orphanPeers: new Set(),
    verifiedOrdinary: new Set(),
    v1: new Map(),
    external: new Map(),
    successors: [],
    superseded: new Set(),
    uncertain: new Map(),
    originals: new Set(),
    charge(raw, request) {
      const fingerprint = digest([request, raw]);
      if (charged.has(raw.id)) requireProof(charged.get(raw.id) === fingerprint);
      const amount = Math.ceil(chargeUnits(model, raw.usage) / (unitsPerUSD / 1e6));
      requireProof(amount > 0);
      if (!charged.has(raw.id)) {
        charged.set(raw.id, fingerprint);
        report.sunkMicros += amount;
        report.sunkRequests++;
        requireProof(Number.isSafeInteger(report.sunkMicros));
      }
      return amount;
    },
  };
  const { base, entries } = ctx;
  report.sourceDigest = ctx.sourceDigest;
  const order = await json(base, 'queued-order-v1.json');
  requireProof(
    order.batchSize === 10 &&
      /^[a-f0-9]{64}$/.test(order.flex) &&
      Array.isArray(order.queue) &&
      new Set(order.queue).size === order.queue.length &&
      order.orderHash === digest(order.queue)
  );
  report.orderedPhotos = order.queue.length;
  for (let i = 0; i < order.queue.length; i += 10) {
    const paths = order.queue.slice(i, i + 10);
    const names = paths.map((f) => path.basename(f));
    requireProof(usableNames(ctx, names) && paths.every((f, i) => f === path.join(inv.sourceDir, names[i])));
    ctx.current.set(digest(names), { names, paths });
  }
  const log = await optional(read(path.join(base, 'jobs.ndjson')));
  ctx.log = log;
  ctx.events = lines(log ?? '').map((s) => JSON.parse(s));
  for (const event of ctx.events) {
    const id = event.custom_id;
    requireProof(typeof id === 'string');
    if (!ledger.has(id)) ledger.set(id, []);
    ledger.get(id).push(event);
  }
  const rendered = await buildPrompt(DEFAULT_PROMPT_PATH, {
    curators: policy.curators,
    contextText: context,
  });
  ctx.prefixTokens = rendered.promptCachePrefix ? countGithubTextTokens(rendered.promptCachePrefix) : 0;
  await settlements(ctx, order);
  const tickets = [...entries.tickets].filter((f) => f.endsWith('.ticket.json'));
  for (const [i, file] of tickets.entries()) {
    opts.signal?.throwIfAborted();
    entries.tickets.delete(file);
    await ticketRow(ctx, file);
    if ((i + 1) % 100 === 0) opts.onProgress?.({ inspectedTickets: i + 1, total: tickets.length });
  }
  const known = new Set(ctx.rows.map((r) => digest(r.names)));
  for (const [key, { names, paths }] of ctx.current) {
    if (known.has(key)) continue;
    if (names.every((n) => ctx.superseded.has(n))) continue;
    if (entries.tickets.delete(claimFile(paths))) ctx.rows.push(hold(names, 'INTERRUPTED_CLAIM'));
    else if (names.every((n) => ctx.byName.get(n).location === 'source')) {
      ctx.rows.push(ctx.boundOrder ? { names, legacy: 'fresh' } : hold(names, 'ORDER_BINDING'));
    } else ctx.rows.push(hold(names, 'MISSING_TICKET'));
  }
  await outstanding(ctx);
  let supplement;
  if (ctx.supplement) {
    for (const n of ctx.orphanPeers) requireProof(ctx.verifiedOrdinary.has(n));
    const rebuilt = rebuildSettledPeers({
      rows: ctx.rows,
      queue: [...ctx.current.values()].map((g) => g.names),
      successors: ctx.successors,
      maxOverlapPhotos: policy.recovery.maxOverlapPhotos,
    });
    ctx.rows = rebuilt.rows;
    report.dialogueReviewGroups = ctx.rows.filter((r) => r.proof?.dialogueReview).length;
    report.repeatReasons = {};
    for (const r of ctx.rows)
      if (r.legacy === 'replace')
        report.repeatReasons[r.reason] = (report.repeatReasons[r.reason] ?? 0) + r.names.length;
    if (ctx.supplement.manifest().length)
      supplement = { directory: policy.recovery.directory, manifest: ctx.supplement.manifest() };
    Object.assign(report, {
      ...(supplement && { supplementDigest: digest(supplement) }),
      externalRows: ctx.external.size,
      overlapPhotos: rebuilt.overlapPhotos,
      restoredGroups: rebuilt.restoredGroups,
      uncertainOriginalRequests: ctx.uncertain.size,
      priorReserveMicros: ctx.uncertain.size * PAIR_PROFILE.luna.reserveMicros,
    });
  }
  await verifyLegacy(inv, report, supplement);
  const result = partitionLegacy(inv, policy, ctx.rows, report);
  if (supplement) result.supplement = supplement;
  report.liabilityKnown = report.holds.length === 0 && !ctx.uncertain.size;
  // No budget is released by a hold. This is a provisional set-aside per
  // held assignment. It does not bound unassigned or unmetered old traffic.
  report.heldReserveMicros = report.heldGroups * PAIR_PROFILE.luna.reserveMicros;
  return result;
}
export async function classifyLegacy(inv, policy, text, opts = {}) {
  try {
    return await inspect(inv, policy, text, opts);
  } catch {
    opts.signal?.throwIfAborted();
    return { groups: [], report: holdReport(inv.items.length, 'UNVERIFIED_EVIDENCE') };
  }
}
