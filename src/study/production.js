import fs from 'node:fs';
import path from 'node:path';
import { budget, capacity, check, digest, profile, progress, units } from '../core/anthropic.js';
import { credentialLike } from '../core/githubBridge.js';
import { ledger, opaque, dispatch, recover } from './ledger.js';
import { locked, open } from './store.js';
import { packet } from './cohort.js';
import { transport } from '../providers/anthropic.js';

export async function selection(o) {
  const { listImages } = await import('../imageSelector.js');
  const setting = profile({ model: o.model, transport: o.transport, effort: o.reasoningEffort, geo: o.geo });
  const cap = budget(o.budgetUsd),
    limit = Number(o.requestLimit ?? Math.floor(cap / capacity(setting)));
  check(
    Number.isSafeInteger(limit) &&
      limit >= 0 &&
      !o.openaiBudgetUsd &&
      !o.retryNeedsReview &&
      !o.adaptiveWorkers &&
      !o.githubAll &&
      !o.knowledgeLive &&
      !o.knowledgeDiscover &&
      !o.knowledgeResearchOnly &&
      !o.solPairedProbe,
    'Incompatible options or invalid request cap.',
  );
  const files = await listImages(o.dir);
  check(!o.saveIo, 'Claude uses the private journal instead of --save-io.');
  check(
    !credentialLike([o.account, o.operator]) &&
      [o.account, o.operator].every((x) => x === undefined || /^[A-Za-z0-9._@-]{1,100}$/.test(x)),
    'Invalid operator or workspace label.',
  );
  const context = o.context ? fs.readFileSync(o.context) : Buffer.alloc(0);
  const prompt = fs.readFileSync(o.prompt);
  check(!credentialLike([context.toString(), prompt.toString(), o.curators]), 'Unsafe configuration.');
  const config = {
    setting,
    limit,
    cap,
    account: o.account,
    operator: o.operator,
    repair: !!o.allowRepair,
    cold: !!o.allowCold,
    batchRetention: !!o.allowBatchRetention,
  };
  const scope = {
    ...config,
    dir: pathDigest(o.dir),
    context: digest(context),
    template: digest(prompt),
    curators: o.curators,
    identityPolicy: process.env.PHOTO_SELECT_IDENTITY_POLICY,
    fields: o.fieldNotes,
    people: !o.disablePhotoFilter,
    batchSize: o.batchSize ?? 10,
    recurse: o.recurse,
  };
  const id = digest(scope);
  if (o.preflight) {
    console.log(
      JSON.stringify({
        id,
        setting,
        files: files.length,
        batchSize: scope.batchSize,
        workers: o.workers,
        maximumPerRequestUSD: capacity(setting) / units,
        requestLimit: limit,
        budgetUSD: cap / units,
        destination: 'api.anthropic.com',
        scope:
          'Count and send full context, roster, people and images, including recursive groups and any notebook phases.',
        retention: 'Batch can expire after 24h. Inputs and results may be retained for 29 days.',
        next: 'Review --account, --operator, --allow-batch-retention and --request-limit before preflight. Approve matching --approve-count and --approve digests.',
      }),
    );
    return;
  }
  check(
    !process.env.PHOTO_SELECT_DISABLE_ANTHROPIC &&
      limit > 0 &&
      cap >= capacity(setting) &&
      o.account &&
      o.operator &&
      o.approveCount === id &&
      o.approve === id &&
      (setting.transport !== 'batch' || o.allowBatchRetention),
    'Preflight first. Approve both scopes, operator, account, retention and cumulative limits.',
  );
  return { ...config, id };
}
const pathDigest = (dir) => digest(fs.realpathSync(dir));

export async function production(driver, request) {
  const { journal, config, env } = driver;
  const s = config.setting;
  await request.verifyInputs();
  const g = await packet(request, true),
    body = driver.prepare(g, s),
    wire = digest(body);
  await request.verifyInputs();
  const key = digest([wire, request.levelDir, request.expectedSourceHashes, s]);
  const api = transport(env);
  const root = path.join(journal.root, '.claude');
  fs.mkdirSync(root, { mode: 0o700, recursive: true });
  check(!fs.lstatSync(root).isSymbolicLink(), 'Unsafe journal.');
  // Coalesce concurrent orchestrator workers behind one durable spending authority.
  const work = async () =>
    locked(root, async () => {
      const store = ledger(root),
        { db, commit } = store;
      const id = config.id || digest(config);
      const run = (db.runs[id] ??= { id, config });
      check(!db.account || db.account === config.account, 'Account changed.');
      db.account = config.account;
      const prefix = digest([s, g.prefix, g.phase, db.account]);
      const history = Object.values(db.attempts);
      let a;
      for (let attempt = 0; attempt <= 1; attempt++) {
        const trial = digest([key, attempt]);
        a = Object.values(db.attempts).find((x) => x.trial === trial);
        if (!a) {
          check(
            !history.some((x) => x.state !== 'ok' && !x.repaired && x.trial !== digest([key, 0])),
            'Unresolved earlier selection.',
          );
          await journal.verifyCodeIdentity();
          await request.verifyInputs();
          const prior = history.filter((x) => x.prefix === prefix);
          if (g.prefix && !config.cold && prior.length && !attempt && prior[0].estimate >= 4096) {
            check(
              progress(
                prior.map((a) => a.usage),
                prior[0].estimate,
              ) > 0,
              'Cache proof failed. Review costs before approving cold requests.',
            );
          }
          const estimate = g.prefix
            ? (prior[0]?.estimate ??
              (await api.count({
                ...body,
                system: [body.system[0]],
                messages: [{ role: 'user', content: 'OK' }],
              })))
            : 0;
          const count = await api.count(body);
          const r = { id: opaque(), trial, packet: g, body, s, estimate, count, prefix };
          await dispatch(store, api, config, run, [r]);
          a = db.attempts[r.id];
        } else if (a.state !== 'ok') {
          check(a.run === id && a.wire === wire, 'Recover with the original selection approvals.');
          await recover(store, api, [{ id: a.id, packet: g }]);
        }
        if (a.state === 'ok') {
          const json = open(root, a.answer);
          const event = attempt ? 'retry_recovered' : 'completed';
          if (attempt) {
            Object.values(db.attempts).find((x) => x.trial === digest([key, 0])).repaired = a.id;
            commit();
            console.log('retry_recovered');
          }
          await journal.save(key, {
            status: 'completed',
            event,
            json,
            model_sha256: digest(s.model),
            request: wire,
            filenames: g.files.map(digest),
            usage: a.usage,
            attempt: a.id,
            phase: g.phase,
          });
          return { raw: JSON.stringify(json), json };
        }
        if (a.state !== 'parse' || !config.repair || attempt) break;
      }
      if (a?.suggestion) throw Object.assign(Error('Malformed JSON held.'), { repairSuggestion: a.suggestion });
      check(false, 'Claude receipt held. Resume to collect known jobs.');
    });
  const result = (driver.tail || Promise.resolve()).then(work);
  driver.tail = result;
  return result;
}
