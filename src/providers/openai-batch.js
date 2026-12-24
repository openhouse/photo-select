import { openPlan, submitFlex } from './openaiPlan.js';
import { planWave, chargeUSD, unitsPerUSD } from '../core/openaiProfiles.js';
import { OpenAI } from 'openai';
import { withFlexLock, rememberPriorHold } from './flexResume.js';
import { FlexWindow, checkHistory, dispatchFlex, readPriorHold } from './flexWindow.js';
import { queuedResponses, resumeOrder, existing } from './openaiQueue.js';
import { openAIProfile, checkBatchModel, verifiedRead, prefixEstimate, queuedCachePolicy, cachePolicyFor } from '../core/openaiProfiles.js';
import { countGithubTextTokens } from '../core/githubBrief.js';
import { sha256, CURATORS } from '../core/knowledgeLive.js';
import { buildPrompt, DEFAULT_PROMPT_PATH } from '../templates.js';
import { listImages } from '../imageSelector.js';
import { mkdir, writeFile, appendFile, readFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { AsyncResource } from 'node:async_hooks';
import path from 'node:path';
import crypto from 'node:crypto';
import { buildInput, buildMessages, schemaForBatch } from '../chatClient.js';
import { buildReplySchema } from '../replySchema.js';
import { computeMaxOutputTokens, computeOutputBudget, estimateInputTokens } from '../tokenEstimate.js';
import { delay } from '../config.js';
import { debugBatch } from '../../scripts/debug-batch.mjs';
import {
  buildCacheableResponsesPrompt,
  promptCacheHitFromUsage,
  stabilizeResponseSchemaForPromptCache,
} from '../core/promptCaching.js';
import {
  OPENAI_BATCH_MAX_REQUESTS,
  planCacheSeededBatches,
} from '../core/batchAggregation.js';
import {
  AdaptiveConcurrencyController,
  readRateLimitSnapshot,
} from '../core/adaptiveConcurrency.js';
import {
  isBillingLimitError,
  providerErrorSummary,
} from '../core/providerErrors.js';

const DEFAULT_COMPLETION_WINDOW = process.env.PHOTO_SELECT_BATCH_COMPLETION_WINDOW || '24h';
const DEFAULT_POLL_MS = Number(process.env.PHOTO_SELECT_BATCH_CHECK_INTERVAL_MS || 60000);
const DEFAULT_AGGREGATION_MS = Number(
  process.env.PHOTO_SELECT_BATCH_AGGREGATION_MS || 1000
);
const DEFAULT_MAX_BATCH_BYTES = Number(
  process.env.PHOTO_SELECT_BATCH_MAX_INPUT_BYTES || 190 * 1024 * 1024
);
const DEFAULT_ENDPOINT = '/v1/responses';
const FALLBACK_ENDPOINT = '/v1/chat/completions';
const FLEX_SERVICE_TIER = 'flex';
const FLEX_TIMEOUT_MS = Number(process.env.PHOTO_SELECT_FLEX_TIMEOUT_MS || 15 * 60 * 1000);

const TERMINAL_FAILURE = new Set(['failed', 'expired', 'cancelled', 'canceled']);

const MAX_SAFE_ID_LENGTH = 200;

function envBool(name, fallback = false) {
  const value = process.env[name];
  if (value == null || value === '') return fallback;
  return /^(1|true|yes|on)$/i.test(value);
}

function estimatedRateLimitTokens(item) {
  const budget = item.responsesRequest.budget;
  return Number(budget?.inputs?.estimatedInputTokens || 0) +
    Number(budget?.maxOutputTokens || 0);
}

export function safeId(customId) {
  const sanitized = customId.replace(/[^a-zA-Z0-9._-]/g, '_');
  if (sanitized.length <= MAX_SAFE_ID_LENGTH) {
    return sanitized;
  }
  const digest = crypto.createHash('sha256').update(sanitized).digest('hex');
  const suffix = `_${digest.slice(0, 16)}`;
  const sliceLength = Math.max(1, MAX_SAFE_ID_LENGTH - suffix.length);
  const base = sanitized.slice(0, sliceLength);
  const trimmed = base.replace(/[_-]+$/g, '');
  const prefix = trimmed || base;
  return `${prefix}${suffix}`;
}

function levelKey(levelDir) {
  const rel = path.relative(process.cwd(), levelDir);
  return rel && !rel.startsWith('..') ? rel || path.basename(levelDir) : path.resolve(levelDir);
}

async function ensureDirs(levelDir) {
  const base = path.join(levelDir, '.batch');
  const dirs = {
    base,
    inputs: path.join(base, 'inputs'),
    results: path.join(base, 'results'),
    tickets: path.join(base, 'tickets'),
    status: path.join(base, 'status'),
  };
  await Promise.all(
    Object.values(dirs).map((dir) => mkdir(dir, { recursive: true }))
  );
  return dirs;
}

async function appendLedger(baseDir, entry) {
  const file = path.join(baseDir, 'jobs.ndjson');
  const line = JSON.stringify({ ts: new Date().toISOString(), ...entry });
  await appendFile(file, line + '\n');
}

function budgetArtifact(budget) {
  if (!budget) return undefined;
  return {
    max_output_tokens: budget.maxOutputTokens,
    estimated_input_tokens: budget.inputs.estimatedInputTokens,
    visible: budget.visible,
    effort_base: budget.effortBase,
    reasoning_reserve: budget.reasoningReserve,
    context_complexity_reserve: budget.contextComplexityReserve,
    curator_reserve: budget.curatorReserve,
    dynamic_curator_reserve: budget.dynamicCuratorReserve,
    image_reserve: budget.imageReserve,
    complexity_reserve: budget.complexityReserve,
    margin: budget.margin,
    computed: budget.computed,
    recommended_before_clamp: budget.recommendedBeforeClamp,
    hard_cap: budget.hardCap,
    context_remaining: budget.contextRemaining,
    min_useful: budget.minUseful,
    constrained: budget.constrained,
    warnings: budget.warnings,
    model: budget.inputs.model,
    effort: budget.inputs.effort,
    verbosity: budget.inputs.verbosity,
    minutes_min: budget.inputs.minutesMin,
    minutes_max: budget.inputs.minutesMax,
    decisions_count: budget.inputs.decisionsCount,
    image_count: budget.inputs.imageCount,
    curator_count: budget.inputs.curatorCount,
    base_curator_count: budget.inputs.baseCuratorCount,
    dynamic_curator_count: budget.inputs.dynamicCuratorCount,
    prompt_chars: budget.inputs.promptChars,
    schema_chars: budget.inputs.schemaChars,
    limits: budget.limits,
  };
}

function computeCustomId({ levelDir, prompt, model, curators = [], used = [], minutesMin, minutesMax, reasoningEffort, verbosity }) {
  const hash = crypto.createHash('sha256');
  hash.update(levelKey(levelDir));
  hash.update(model || '');
  hash.update(prompt || '');
  if (curators.length) hash.update(curators.join(','));
  if (reasoningEffort) hash.update(reasoningEffort);
  if (verbosity) hash.update(String(verbosity));
  hash.update(String(minutesMin ?? ''));
  hash.update(String(minutesMax ?? ''));
  for (const file of used) {
    hash.update(path.basename(file));
  }
  const digest = hash.digest('hex');
  return `ps:${levelKey(levelDir)}|sha256:${digest}`;
}

export function isResponsesEnvelope(payload) {
  return Boolean(
    payload &&
      typeof payload === 'object' &&
      (payload.object === 'response' ||
        (typeof payload.id === 'string' && payload.id.startsWith('resp_')) ||
        Object.hasOwn(payload, 'status') ||
        Object.hasOwn(payload, 'incomplete_details') ||
        Object.hasOwn(payload, 'error') ||
        payload.text?.format?.schema)
  );
}

function enrichResponseError(err, payload, { customId } = {}) {
  err.response_id = payload?.id;
  err.model = payload?.model;
  err.status = payload?.status;
  err.incomplete_details = payload?.incomplete_details;
  err.usage = payload?.usage;
  err.output_tokens = payload?.usage?.output_tokens;
  err.reasoning_tokens = payload?.usage?.output_tokens_details?.reasoning_tokens;
  err.max_output_tokens = payload?.max_output_tokens;
  err.custom_id = customId;
  err.response = payload;
  return err;
}

export function assertCompletedResponse(body, { customId } = {}) {
  if (isResponsesEnvelope(body) && (body.status !== 'completed' || body.incomplete_details || body.error)) {
    const reason = body.incomplete_details?.reason || body.error?.message || body.status || 'unknown';
    const err = new Error(
      `OpenAI response incomplete for ${customId || 'batch item'}: ${reason}`
    );
    err.code = 'OPENAI_RESPONSE_INCOMPLETE';
    err.reason = reason;
    throw enrichResponseError(err, body, { customId });
  }
}

export function extractStructured(payload, options = {}) {
  if (!payload) {
    const err = new Error('Empty provider payload');
    err.code = 'EMPTY_PROVIDER_PAYLOAD';
    throw err;
  }
  if (typeof payload === 'string') {
    try {
      const parsed = JSON.parse(payload);
      return extractStructured(parsed, options);
    } catch (err) {
      if (err?.code) throw err;
      return { text: payload, json: null };
    }
  }

  if (isResponsesEnvelope(payload)) {
    assertCompletedResponse(payload, options);
  }

  if (typeof payload.output_text === 'string' && payload.output_text.trim()) {
    return { text: payload.output_text, json: null };
  }

  if (Array.isArray(payload.output)) {
    const message = payload.output.find((item) => item.type === 'message');
    if (message && Array.isArray(message.content)) {
      const jsonPart = message.content.find((c) => c.type === 'output_json' && c.json);
      if (jsonPart?.json) {
        return { text: JSON.stringify(jsonPart.json), json: jsonPart.json };
      }
      const textPart = message.content.find((c) => c.type === 'output_text' && c.text?.trim());
      if (textPart?.text) {
        return { text: textPart.text, json: null };
      }
    }
  }

  if (payload.data?.length) {
    try {
      const nested = JSON.parse(payload.data[0]);
      return extractStructured(nested, options);
    } catch (err) {
      if (err?.code) throw err;
    }
  }

  const err = new Error(
    isResponsesEnvelope(payload)
      ? `Completed OpenAI response had no assistant output: ${payload.id || 'unknown response'}`
      : 'Provider payload has no extractable assistant output'
  );
  err.code = isResponsesEnvelope(payload) ? 'OPENAI_RESPONSE_NO_OUTPUT' : 'NO_EXTRACTABLE_ASSISTANT_OUTPUT';
  throw enrichResponseError(err, payload, options);
}

function inferMissingScope(err) {
  const msg = String(
    err?.error?.message ||
    err?.message ||
    err?.response?.data?.error?.message ||
    ''
  );
  const match = msg.match(/api\.[a-z]+\.[a-z]+/i);
  return match ? match[0] : null;
}

async function streamToText(resp) {
  if (typeof resp.text === 'function') {
    return resp.text();
  }
  if (typeof resp.arrayBuffer === 'function') {
    const buf = Buffer.from(await resp.arrayBuffer());
    return buf.toString('utf8');
  }
  if (resp.body && typeof resp.body === 'object' && typeof resp.body.getReader === 'function') {
    const reader = resp.body.getReader();
    const chunks = [];
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  throw new Error('Unsupported response stream from files.content');
}

export default class OpenAIBatchProvider {
  name = 'openai-batch';
  queuedBatch = model => Boolean(this.sharedPlan) || openAIProfile(model)?.transport === 'batch';
  resumeOrder = resumeOrder;
  readPriorHold = readPriorHold;
  async assertFlexDrained(level) {
    const prior=await readPriorHold(level);
    if (prior?.names.size) throw Error('Missing prior hold image. Reconcile before descending.');
    const order=await existing(path.join(level,'.batch','queued-order-v1.json'));
    if (order?.flex) await checkHistory(level,[],order,prior,safeId);
  }
  withLevelLock(level, model, run) {
    return openAIProfile(model)?.transport==='flex' && !this.queuedBatch(model) ? withFlexLock(level,run) : run();
  }
  seeded = new Map();
  supportsAsync = true;
  supportsDeferredPreparation = true;

  constructor({
    client,
    pollIntervalMs = DEFAULT_POLL_MS,
    completionWindow = DEFAULT_COMPLETION_WINDOW,
    aggregationWindowMs = DEFAULT_AGGREGATION_MS,
    maxBatchInputBytes = DEFAULT_MAX_BATCH_BYTES,
    maxBatchRequests = OPENAI_BATCH_MAX_REQUESTS,
    enableFallback = true,
    solPairedProbe = false,
    helpers = {},
    adaptiveConcurrency = envBool('PHOTO_SELECT_ADAPTIVE_WORKERS'),
    adaptiveOptions = {},
  } = {}) {
    this.client = client || new OpenAI();
    this.pollIntervalMs = pollIntervalMs;
    this.completionWindow = completionWindow;
    this.aggregationWindowMs = Math.max(0, Number(aggregationWindowMs) || 0);
    this.maxBatchInputBytes = Math.max(1, Number(maxBatchInputBytes) || 1);
    this.maxBatchRequests = Math.max(1, Number(maxBatchRequests) || 1);
    this.enableFallback = enableFallback;
    this.solPairedProbe = solPairedProbe;
    this.pendingSubmissionGroups = new Map();
    this.adaptiveOptions = adaptiveOptions;
    this.adaptiveController = adaptiveConcurrency
      ? new AdaptiveConcurrencyController({
          minConcurrency: Number(process.env.PHOTO_SELECT_ADAPTIVE_MIN_WORKERS || 1),
          maxConcurrency: Number(process.env.PHOTO_SELECT_ADAPTIVE_MAX_WORKERS || 10),
          ...adaptiveOptions,
        })
      : null;
    this.helpers = {
      buildInput,
      buildMessages,
      schemaForBatch,
      buildReplySchema,
      ...helpers,
    };
  }

  async preflightFlex({levelDir,queue,model,contextPath,fieldNotes,retryNeedsReview,priorHold}) {
    const order = await existing(path.join(levelDir,'.batch','queued-order-v1.json'));
    const eligible = !this.queuedBatch(model) && openAIProfile(model)?.transport==='flex' &&
      contextPath && !fieldNotes && !retryNeedsReview;
    if (priorHold && !eligible) throw Error('Prior hold requires rolling Flex.');
    if (order?.flex && !eligible) throw Error('Resume the original Flex selection.');
    const interrupted = eligible ? await checkHistory(levelDir,queue,order,priorHold,safeId) : undefined;
    return {order,eligible,interrupted};
  }

  async startFlex({levelDir,queue,batchSize,model,workers,contextPath,promptPath=DEFAULT_PROMPT_PATH,curators,
                   reasoningEffort,verbosity,fieldNotes,retryNeedsReview,priorHold}) {
    this.window = null;
    const {order,eligible,interrupted}=await this.preflightFlex({levelDir,queue,model,contextPath,fieldNotes,retryNeedsReview,priorHold});
    if (!eligible || (!order?.flex && (workers<3 || queue.length<=2*batchSize))) {
      if (priorHold) throw Error('Prior hold requires rolling Flex.');
      return;
    }
    const contextText = await readFile(contextPath,'utf8');
    const rendered = await buildPrompt(promptPath,{contextText,curators,images:queue.slice(0,batchSize)});
    if (!contextText.trim() || !rendered.prompt.includes(contextText)) throw Error('Missing selection context.');
    if (this.#countPrefix(rendered.promptCachePrefix)<1024 && !order?.flex) {
      if (priorHold) throw Error('Prior hold requires a cacheable context.');
      return;
    }
    const binding = sha256([model,reasoningEffort,verbosity,curators,contextText,await readFile(promptPath,'utf8'),
      ...(priorHold?[priorHold.digest]:[])]);
    const frozen = await resumeOrder(levelDir,queue,batchSize,binding);
    await rememberPriorHold(levelDir,priorHold);
    this.contextText = contextText;
    const control = new AdaptiveConcurrencyController({...this.adaptiveOptions,
      minConcurrency:Math.min(workers,this.adaptiveController?.minConcurrency ?? 1),
      maxConcurrency:Math.min(workers,this.adaptiveController?.maxConcurrency ?? workers)});
    this.window = new FlexWindow(control);
    return interrupted?.size ? frozen.filter(file=>!interrupted.has(file)) : frozen;
  }

  async submit(options = {}) {
    const {
      levelDir,
      model = 'gpt-5',
      reasoningEffort,
    } = options;
    checkBatchModel(model, reasoningEffort);
    if (this.queuedBatch(model) && this.completionWindow !== '24h') throw Error('Batch requires a 24h window.');
    if (!levelDir) throw new Error('levelDir is required for openai-batch provider');
    const prepare = AsyncResource.bind(async () => {
      const deferred = typeof options.prepare === 'function'
        ? await options.prepare()
        : {};
      const preparedOptions = {
        ...options,
        ...(deferred || {}),
        levelDir,
        model,
      };
      const {
        prompt,
        promptCachePrefix,
        images = [],
        curators = [],
        baseCuratorCount = curators.length,
        dynamicCuratorCount,
        minutesMin = 3,
        minutesMax = 12,
        reasoningEffort: preparedReasoningEffort,
        verbosity = 'low',
      } = preparedOptions;
      checkBatchModel(model, preparedReasoningEffort);
      const dirs = await ensureDirs(levelDir);
      if (this.window) preparedOptions.onProgress?.('encoding');
      const responsesRequest = await this.buildResponsesRequest({
        prompt,
        promptCachePrefix,
        images,
        curators,
        model,
        minutesMin,
        minutesMax,
        reasoningEffort: preparedReasoningEffort,
        verbosity,
        baseCuratorCount,
        dynamicCuratorCount,
      });
      const requestId = computeCustomId({
        levelDir,
        prompt,
        model,
        curators,
        used: responsesRequest.used,
        minutesMin,
        minutesMax,
        reasoningEffort: preparedReasoningEffort,
        verbosity,
      });
      const customId = this.queuedBatch(model) ? 'ps-' + sha256(requestId).slice(0,48) : requestId;
      return {
        dirs,
        customId,
        safe: safeId(customId),
        levelDir,
        prompt,
        images,
        curators,
        model,
        minutesMin,
        minutesMax,
        verbosity,
        responsesRequest,
        onProgress: preparedOptions.onProgress,
      };
    });
    if (this.window) {
      try {
        const item = await prepare();
        item.onProgress?.('queued');
        const line = JSON.stringify({custom_id:item.customId,method:'POST',url:DEFAULT_ENDPOINT,
          body:{...item.responsesRequest.body,service_tier:FLEX_SERVICE_TIER}});
        if (Buffer.byteLength(line)+1>this.maxBatchInputBytes)
          throw Error('Flex input exceeds configured byte limit.');
        const send = async (row,role) => (await this.#submitPreparedFlexGroup([row],role))[0];
        return await dispatchFlex(this.window,item,send,appendLedger,extractStructured);
      } catch (error) {
        this.window.stop(error);
        throw error;
      }
    }
    return this.#enqueueSubmission({ levelDir, model, prepare });
  }

  #enqueueSubmission(item) {
    const groupKey = JSON.stringify([
      path.resolve(item.levelDir),
      item.model,
      this.completionWindow,
    ]);
    let group = this.pendingSubmissionGroups.get(groupKey);
    if (!group) {
      group = { items: [], timer: null };
      this.pendingSubmissionGroups.set(groupKey, group);
    }

    return new Promise((resolve, reject) => {
      group.items.push({ ...item, resolve, reject });
      if (!group.timer) {
        group.timer = setTimeout(() => {
          this.pendingSubmissionGroups.delete(groupKey);
          const flush = () => this.#flushSubmissionGroup(group);
          this.flushing = (this.flushing || Promise.resolve()).then(flush);
        }, this.aggregationWindowMs);
      }
    });
  }

  async #flushSubmissionGroup(group) {
    if (this.held) {
      for (const item of group.items) item.reject(this.held);
      return;
    }
    let items = [];
    const completedHandles = new Map();
    const resolved = new Set();
    const recordHandle = (handle) => {
      completedHandles.set(handle.customId, handle);
      return handle;
    };
    const resolveHandle = (handle) => {
      const item = items.find((candidate) => candidate.customId === handle.customId);
      if (!item || resolved.has(item.customId)) return handle;
      resolved.add(item.customId);
      item.resolve(handle);
      return handle;
    };
    try {
      items = (await Promise.all(group.items.map(async (queued) => {
        try {
          return {
            ...await queued.prepare(),
            resolve: queued.resolve,
            reject: queued.reject,
          };
        } catch (err) {
          if (this.queuedBatch(queued.model)) group.error ??= err;
          queued.reject(err);
          return null;
        }
      }))).filter(Boolean);
      if (group.error) throw group.error;
      if (items.length === 0) return;
      const partitionable = items.map(item => {
        const encode = body => JSON.stringify({
          custom_id:item.customId, method:'POST', url:DEFAULT_ENDPOINT, body,
        }) + '\n';
        return {
          ...item,
          id:item.customId,
          promptCacheKey:item.responsesRequest.body.prompt_cache_options?.mode === 'explicit'
            ? item.responsesRequest.body.prompt_cache_key
            : undefined,
          encode, jsonl:encode(item.responsesRequest.body),
        };
      });
      const limits = { maxRequests:this.maxBatchRequests, maxBytes:this.maxBatchInputBytes };
      if (this.sharedPlan) {
        const shared=await openPlan(this.sharedPlan,items[0].model);
        const flex=shared.transport==='flex';
        for(const item of partitionable) {
          const {body}=item.responsesRequest;
          if(flex) body.service_tier='flex';
          item.jsonl=item.encode(body);
          if(item.promptCacheKey) item.promptCacheKey=sha256([item.dirs.base,shared.transport,
            item.promptCacheKey,body.text,body.reasoning,body.prompt_cache_options]);
        }
        const handles=await queuedResponses(partitionable,{
          limits:{...limits,shared},ledger:appendLedger,seeded:this.seeded,
          submit:(rows,save)=>flex?submitFlex(rows,save,this.client):this.#submitPreparedGroup(rows,save),
          collect:(rows,id)=>this.#collectQueued(rows,id),
        });
        handles.forEach(resolveHandle);
        return;
      }
      const plan = planCacheSeededBatches(partitionable, limits);
      if (this.queuedBatch(items[0].model)) {
        const handles = await queuedResponses(partitionable, {
          limits, ledger:appendLedger, seeded:this.seeded,
          policy:cachePolicyFor(items[0].model,this.solPairedProbe),
          submit:(rows, save) => this.#submitPreparedGroup(rows, save),
          collect:(rows, id) => this.#collectQueued(rows, id),
        });
        handles.forEach(resolveHandle);
        return;
      }
      if (!plan.seeded) {
        const handles = [];
        for (const partition of plan.batches) {
          const submitted = await this.#submitPreparedGroup(partition);
          submitted.forEach(recordHandle);
          handles.push(...submitted);
        }
        handles.forEach(resolveHandle);
        return;
      }

      const seedHandles = await this.#submitPreparedFlexGroup(
        plan.batches[0], 'seed', recordHandle);
      const seedRequired = plan.batches[0][0].responsesRequest.requiredCachedTokens;
      if (!verifiedRead(seedHandles[0].completedResult.usage, seedRequired, true)) {
        throw Object.assign(Error('Flex seed did not verify the prefix.'), {code:'PROMPT_CACHE_SEED_MISS'});
      }
      const probeHandles = await this.#submitPreparedFlexGroup(
        plan.batches[1], 'probe', recordHandle);
      if (!probeHandles[0].adaptiveObservation.cacheHit) {
        const err = new Error(
          'OpenAI prompt-cache probe did not verify the shared prefix; reader fanout was stopped'
        );
        err.code = 'PROMPT_CACHE_PROBE_MISS';
        err.usage = probeHandles[0].completedResult.usage;
        throw err;
      }
      if (this.adaptiveController) {
        this.adaptiveController.observe(probeHandles[0].adaptiveObservation);
      }
      const readerGroups = this.adaptiveController
        ? [await this.#submitPreparedFlexGroup(
            plan.batches.slice(2).flat(), 'reader', recordHandle)]
        : await Promise.all(plan.batches.slice(2).map((partition) =>
            this.#submitPreparedFlexGroup(partition, 'reader', recordHandle)));
      const missedReader = readerGroups.flat().find((handle) =>
        !promptCacheHitFromUsage(handle.completedResult?.usage));
      if (missedReader) {
        const err = new Error(
          'OpenAI Flex reader completed without reporting cached tokens; the cache cohort was stopped'
        );
        err.code = 'PROMPT_CACHE_READER_MISS';
        err.usage = missedReader.completedResult?.usage;
        throw err;
      }
      if (this.adaptiveController) {
        await appendLedger(items[0].dirs.base, {
          event: 'adaptive_parallelism',
          ...this.adaptiveController.snapshot(),
        });
      }

      const handles = [
        ...seedHandles,
        ...probeHandles,
        ...readerGroups.flat(),
      ];
      handles.forEach(resolveHandle);
    } catch (err) {
      if (this.queuedBatch(group.items[0]?.model) || err.code?.startsWith?.('PROMPT_CACHE_')) this.held = err;
      if (isBillingLimitError(err)) {
        for (const handle of completedHandles.values()) resolveHandle(handle);
      }
      for (const item of items) {
        if (!resolved.has(item.customId)) item.reject(err);
      }
    }
  }

  async #submitPreparedFlexGroup(items, cacheRole, onCompleted) {
    const submitOne = async (item) => {
      const requestBody = {
        ...item.responsesRequest.body,
        service_tier: FLEX_SERVICE_TIER,
      };
      const jsonlPath = path.join(item.dirs.inputs, `${item.safe}.jsonl`);
      await writeFile(jsonlPath, JSON.stringify({
        custom_id: item.customId,
        method: 'POST',
        url: DEFAULT_ENDPOINT,
        body: requestBody,
      }) + '\n', 'utf8');

      let response;
      let responseHeaders;
      const submittedAt = new Date().toISOString();
      try {
        if (this.window?.failure) throw Object.assign(Error('Flex held before send.'),
          {code:'FLEX_UNSENT',cause:this.window.failure});
        if (this.window) item.onProgress?.('request');
        const apiPromise = this.client.responses.create(requestBody, {
          ...(this.window ? {maxRetries:0} : {}),
          headers: { 'Idempotency-Key': crypto.randomUUID() },
          timeout: FLEX_TIMEOUT_MS,
        });
        if (typeof apiPromise?.withResponse === 'function') {
          const raw = await apiPromise.withResponse();
          response = raw.data;
          responseHeaders = raw.response?.headers;
        } else {
          response = await apiPromise;
        }
      } catch (err) {
        const summary = providerErrorSummary(err);
        await appendLedger(item.dirs.base, {
          custom_id: item.customId,
          event: 'submit_error',
          endpoint: DEFAULT_ENDPOINT,
          service_tier: FLEX_SERVICE_TIER,
          cache_role: cacheRole,
          ...summary,
        });
        throw err;
      }
      const rateLimits = readRateLimitSnapshot(responseHeaders);
      if (response?.service_tier !== FLEX_SERVICE_TIER) {
        await appendLedger(item.dirs.base, { event:'tier_mismatch', custom_id:item.customId,
          actual:response?.service_tier ?? null, usage:response?.usage });
        throw Object.assign(Error('Flex response tier unverified. Stopping.'), {code:'PROMPT_CACHE_TIER'});
      }
      if (this.window && (!/^resp_[a-zA-Z0-9_-]+$/.test(response?.id) || response.status!=='completed' ||
          !(response.model===item.model || (response.model?.startsWith(item.model+'-') &&
            /^-\d{4}-\d{2}-\d{2}$/.test(response.model.slice(item.model.length)))))) {
        throw Error('Unexpected Flex response identity or status. Reconcile this request.');
      }
      const parsed = extractStructured(response, { customId: item.customId });
      const completedAt = new Date().toISOString();
      const ticketPath = path.join(item.dirs.tickets, `${item.safe}.ticket.json`);
      const statusPath = path.join(item.dirs.status, `${item.safe}.status.json`);
      const resultPath = path.join(item.dirs.results, `${response.id}.jsonl`);
      const ticket = {
        custom_id: item.customId,
        batch_id: response.id,
        model: item.model,
        endpoint: DEFAULT_ENDPOINT,
        service_tier: FLEX_SERVICE_TIER,
        cache_role: cacheRole,
        ...(this.window ? {required_cached_tokens:item.responsesRequest.requiredCachedTokens} : {}),
        status: response.status,
        submitted_at: submittedAt,
        completed_at: completedAt,
        used_images: item.responsesRequest.used.map((file) => path.basename(file)),
        output_budget: budgetArtifact(item.responsesRequest.budget),
        ...(Object.keys(rateLimits).length ? { rate_limits: rateLimits } : {}),
      };
      await writeFile(ticketPath, JSON.stringify(ticket, null, 2));
      await writeFile(statusPath, JSON.stringify({
        id: response.id,
        status: response.status,
        service_tier: response.service_tier || FLEX_SERVICE_TIER,
        usage: response.usage,
        ...(Object.keys(rateLimits).length ? { rate_limits: rateLimits } : {}),
      }, null, 2));
      await writeFile(resultPath, JSON.stringify({
        custom_id: item.customId,
        response: { status_code: 200, body: response },
      }) + '\n', this.window ? {flag:'wx',mode:0o600} : 'utf8');
      await appendLedger(item.dirs.base, {
        custom_id: item.customId,
        event: 'completed',
        ...(this.window ? {window:this.window.control.targetConcurrency, in_flight:this.window.active} : {}),
        batch_id: response.id,
        endpoint: DEFAULT_ENDPOINT,
        service_tier: FLEX_SERVICE_TIER,
        cache_role: cacheRole,
        status: response.status,
        usage: response.usage,
        ...(Object.keys(rateLimits).length ? { rate_limits: rateLimits } : {}),
        output_budget: budgetArtifact(item.responsesRequest.budget),
      });

      return {
        provider: this.name,
        customId: item.customId,
        batchId: response.id,
        levelDir: item.levelDir,
        model: item.model,
        ticketPath,
        statusPath,
        safeId: item.safe,
        used: item.responsesRequest.used,
        endpoint: DEFAULT_ENDPOINT,
        serviceTier: FLEX_SERVICE_TIER,
        completedResult: {
          raw: parsed.text,
          json: parsed.json,
          usage: response.usage,
        },
        adaptiveObservation: {
          cacheHit: verifiedRead(response.usage, item.responsesRequest.requiredCachedTokens),
          headers: responseHeaders,
          estimatedTokens: estimatedRateLimitTokens(item),
        },
      };
    };

    const accept = (handle) => {
      if (
        cacheRole === 'reader' &&
        !handle.adaptiveObservation.cacheHit
      ) {
        const err = new Error(
          'OpenAI Flex reader completed without reporting cached tokens; the cache cohort was stopped'
        );
        err.code = 'PROMPT_CACHE_READER_MISS';
        err.usage = handle.completedResult?.usage;
        err.adaptiveObservation = handle.adaptiveObservation;
        throw err;
      }
      onCompleted?.(handle);
      return handle;
    };

    if (this.window || !this.adaptiveController || cacheRole !== 'reader') {
      return Promise.all(items.map(async (item) => accept(await submitOne(item))));
    }
    const cacheKey = items[0]?.responsesRequest.body.prompt_cache_key;
    return this.adaptiveController.run(items, async (item) => {
      const handle = await submitOne(item);
      return {
        value: accept(handle),
        observation: handle.adaptiveObservation,
      };
    }, { cacheKey });
  }

  async #collectQueued(rows, batchId) {
    const handles = rows.map(row => ({
      provider:this.name, batchId, customId:row.customId, model:row.model, levelDir:row.levelDir,
      safeId:row.safe, used:row.responsesRequest.used, endpoint:DEFAULT_ENDPOINT,
      ticketPath:path.join(row.dirs.tickets,row.safe+'.ticket.json'),
      statusPath:path.join(row.dirs.status,row.safe+'.status.json'),
      requiredCachedTokens:row.responsesRequest.requiredCachedTokens,
    }));
    const saved = path.join(rows[0].dirs.results, batchId + '.jsonl');
    let text;
    try { text = await readFile(saved,'utf8'); }
    catch (err) {
      if (err.code !== 'ENOENT' || batchId.startsWith('flex-')) throw err;
      await this.collect(handles[0]);
      text = await readFile(saved,'utf8');
    }
    const lines = new Map();
    for (const line of text.split(/\r?\n/).filter(Boolean)) {
      const id = JSON.parse(line).custom_id;
      if (lines.has(id)) throw Error('Duplicate Batch result ID');
      lines.set(id,line);
    }
    for (const handle of handles) {
      const parsed = this.#parseOutput(lines.get(handle.customId) || '', handle.customId, handle.model);
      handle.completedResult = {raw:parsed.text,json:parsed.json,usage:parsed.usage};
      handle.cacheReceipt = parsed.cacheReceipt;
      await this.#updateTicket(handle.ticketPath, { status:'completed',batch_id:batchId,usage:parsed.usage });
      await writeFile(handle.statusPath, JSON.stringify({id:batchId,status:'completed',usage:parsed.usage}));
    }
    return handles;
  }

  async #submitPreparedGroup(items, saveJob) {
    const first = items[0];
    const groupDigest = crypto
      .createHash('sha256')
      .update(items.map((item) => item.customId).join('\0'))
      .digest('hex')
      .slice(0, 24);
    const jsonlPath = path.join(
      first.dirs.inputs,
      items.length === 1 ? `${first.safe}.jsonl` : `batch-${groupDigest}.jsonl`
    );
    // The legacy Chat Completions request cannot preserve an explicit max effort.
    const allowFallback = this.enableFallback && !saveJob &&
      !items.some(item => item.responsesRequest.body.reasoning?.effort === 'max');
    const endpoints = allowFallback
      ? [DEFAULT_ENDPOINT, FALLBACK_ENDPOINT]
      : [DEFAULT_ENDPOINT];
    let batch;
    let inputFile;
    let endpointUsed = DEFAULT_ENDPOINT;
    let lastErr;

    for (const endpoint of endpoints) {
      const requests = endpoint === DEFAULT_ENDPOINT
        ? items.map((item) => item.responsesRequest)
        : await Promise.all(
          items.map((item) => this.#buildChatCompletionsRequest({
            prompt: item.prompt,
            images: item.images,
            curators: item.curators,
            model: item.model,
            minutesMin: item.minutesMin,
            minutesMax: item.minutesMax,
            verbosity: item.verbosity,
          }, item.responsesRequest.used))
        );
      const jsonl = saveJob ? items.map(item=>item.jsonl).join('') : items
        .map((item, index) => JSON.stringify({
          custom_id: item.customId,
          method: 'POST',
          url: endpoint,
          body: requests[index].body,
        }))
        .join('\n') + '\n';
      await writeFile(jsonlPath, jsonl, 'utf8');
      try {
        inputFile = await this.client.files.create({
          file: createReadStream(jsonlPath),
          purpose: 'batch',
        }, ...(saveJob ? [{maxRetries:0}] : []));
        batch = await this.client.batches.create({
          input_file_id: inputFile.id,
          endpoint,
          completion_window: this.completionWindow,
          metadata: {
            custom_id: items.length === 1
              ? first.customId
              : `ps-group:${groupDigest}`,
            request_count: String(items.length),
            model: first.model,
            level: saveJob ? sha256(levelKey(first.levelDir)) : levelKey(first.levelDir),
          },
        }, ...(saveJob ? [{maxRetries:0}] : []));
        if (saveJob) await saveJob(batch.id);
        endpointUsed = endpoint;
        break;
      } catch (err) {
        lastErr = err;
        const summary = providerErrorSummary(err);
        await Promise.all(items.map((item) => appendLedger(item.dirs.base, {
          custom_id: item.customId,
          event: 'submit_error',
          endpoint,
          ...summary,
        })));
        if (isBillingLimitError(err)) throw err;
        if (!allowFallback || endpoint === FALLBACK_ENDPOINT) throw err;
      }
    }

    if (!batch) throw lastErr || new Error('Failed to create batch job');

    const submittedAt = new Date().toISOString();
    return Promise.all(items.map(async (item) => {
      const ticketPath = path.join(
        item.dirs.tickets,
        `${item.safe}.ticket.json`
      );
      const statusPath = path.join(
        item.dirs.status,
        `${item.safe}.status.json`
      );
      const ticket = {
        custom_id: item.customId,
        batch_id: batch.id,
        model: item.model,
        endpoint: endpointUsed,
        status: batch.status,
        input_file_id: inputFile.id,
        submitted_at: submittedAt,
        completion_window: this.completionWindow,
        used_images: item.responsesRequest.used.map((file) => path.basename(file)),
        output_budget: budgetArtifact(item.responsesRequest.budget),
      };
      await writeFile(ticketPath, JSON.stringify(ticket, null, 2));
      await appendLedger(item.dirs.base, {
        custom_id: item.customId,
        event: 'submitted',
        batch_id: batch.id,
        endpoint: endpointUsed,
        status: batch.status,
        output_budget: budgetArtifact(item.responsesRequest.budget),
      });
      await writeFile(statusPath, JSON.stringify(batch, null, 2));

      return {
        provider: this.name,
        customId: item.customId,
        batchId: batch.id,
        levelDir: item.levelDir,
        model: item.model,
        ticketPath,
        statusPath,
        safeId: item.safe,
        used: item.responsesRequest.used,
        endpoint: endpointUsed,
      };
    }));
  }

  async collect(handle) {
    if (handle.completedResult) return handle.completedResult;
    let lastStatus = null;
    const dirs = await ensureDirs(handle.levelDir);
    const ticketPath = path.join(dirs.tickets, `${handle.safeId}.ticket.json`);
    const statusPath = path.join(dirs.status, `${handle.safeId}.status.json`);
    while (true) {
      const job = await this.client.batches.retrieve(handle.batchId);
      if (job.status !== lastStatus) {
        lastStatus = job.status;
        await appendLedger(dirs.base, {
          custom_id: handle.customId,
          event: 'status',
          batch_id: handle.batchId,
          status: job.status,
        });
      }
      await writeFile(statusPath, JSON.stringify(job, null, 2));
      await this.#updateTicket(ticketPath, {
        status: job.status,
        output_file_id: job.output_file_id ?? undefined,
        error_file_id: job.error_file_id ?? undefined,
      });
      if (job.status === 'completed') {
        if (!job.output_file_id) {
          let rootCause;
          if (job.error_file_id) {
            try {
              const errResp = await this.client.files.content(job.error_file_id);
              const errText = await streamToText(errResp);
              const firstError = errText
                .split(/\r?\n/)
                .filter(Boolean)
                .map((line) => {
                  try {
                    return JSON.parse(line);
                  } catch {
                    return null;
                  }
                })
                .find((row) => row?.error || row?.response?.body);
              if (firstError?.error?.message) {
                rootCause = firstError.error.message;
              } else {
                const body = typeof firstError?.response?.body === 'string'
                  ? JSON.parse(firstError.response.body)
                  : firstError?.response?.body;
                if (body?.error?.message) {
                  rootCause = body.error.message;
                }
              }
            } catch (err) {
              const scope = inferMissingScope(err);
              if (scope) {
                console.error(`⚠️  Missing scope ${scope} while reading batch error file ${job.error_file_id}.`);
              }
            }
          }
          console.error(`⚠️  Batch ${handle.batchId} completed without output${rootCause ? `: ${rootCause}` : ''}`);
          try {
            if (!this.queuedBatch(handle.model)) await debugBatch(handle.batchId);
          } catch (diagErr) {
            const scope = inferMissingScope(diagErr);
            if (scope) {
              console.error(`⚠️  Missing scope ${scope}; skipping extended batch diagnostics.`);
            } else {
              console.error('❌ debugBatch helper failed:', diagErr?.message || diagErr);
            }
          }
          throw new Error(
            rootCause
              ? `Batch ${handle.batchId} completed without output: ${rootCause}`
              : `Batch ${handle.batchId} completed without output`
          );
        }
        const resp = await this.client.files.content(job.output_file_id);
        const text = await streamToText(resp);
        const resultsPath = path.join(dirs.results, `${handle.batchId}.jsonl`);
        await writeFile(resultsPath, text, 'utf8');
        const parsed = this.#parseOutput(text, handle.customId);
        await this.#updateTicket(ticketPath, {
          status: 'completed',
          completed_at: new Date().toISOString(),
          output_file_id: job.output_file_id,
        });
        return {
          raw: parsed.text,
          json: parsed.json,
          usage: parsed.usage,
        };
      }
      if (TERMINAL_FAILURE.has(job.status)) {
        await this.#updateTicket(ticketPath, {
          status: job.status,
          error_file_id: job.error_file_id ?? undefined,
        });
        const err = new Error(`Batch ${handle.batchId} ${job.status}`);
        err.status = job.status;
        throw err;
      }
      await delay(this.pollIntervalMs);
    }
  }

  async cancel(handle) {
    try {
      await this.client.batches.cancel(handle.batchId);
      const dirs = await ensureDirs(handle.levelDir);
      const ticketPath = path.join(dirs.tickets, `${handle.safeId}.ticket.json`);
      await this.#updateTicket(ticketPath, {
        status: 'canceled',
        canceled_at: new Date().toISOString(),
      });
      await appendLedger(path.join(handle.levelDir, '.batch'), {
        custom_id: handle.customId,
        event: 'canceled',
        batch_id: handle.batchId,
      });
    } catch (err) {
      if (process.env.PHOTO_SELECT_VERBOSE === '1') {
        console.warn('Batch cancel failed:', err);
      }
    }
  }

  async buildResponsesRequest({ prompt, promptCachePrefix, images, curators, model, minutesMin, minutesMax, reasoningEffort, verbosity, baseCuratorCount = curators.length, dynamicCuratorCount }) {
    const { instructions, input, used } = await this.helpers.buildInput(
      prompt,
      images,
      curators
    );
    const schema = this.helpers.schemaForBatch(used, curators, {
      minutesMin,
      minutesMax,
    });
    const effort = reasoningEffort && reasoningEffort !== 'auto' ? reasoningEffort : '';
    const schemaJson = JSON.stringify(schema?.schema || schema || {}, null, 0);
    const profile = openAIProfile(model);
    const prefix = promptCachePrefix && instructions.startsWith(promptCachePrefix) ? promptCachePrefix : '';
    if (this.queuedBatch(model) && (used.length !== images.length || (promptCachePrefix && !prefix))) {
      throw Error('Incomplete image set or changed context. Batch held.');
    }
    const prefixTokens = this.#countPrefix(prefix);
    if (this.queuedBatch(model) && this.contextText && !instructions.includes(this.contextText)) {
      throw Error('Context changed or omitted before submission.');
    }
    const suffix = instructions.slice(prefix.length);
    const metadata = input.flatMap(m=>Array.isArray(m.content) ? m.content : []).map(p=>p.text || '').join('');
    const estInputTokens = profile
      ? prefixTokens + countGithubTextTokens(suffix + schemaJson + metadata) + 4096 * used.length
      : estimateInputTokens({ instructions, schemaJson, imageCount:used.length, imageDetail:'high' });
    const budget = computeOutputBudget({
      model,
      effort: effort || 'low',
      estimatedInputTokens: estInputTokens,
      minutesMin,
      minutesMax,
      decisionsCount: used.length,
      imageCount: used.length,
      curatorCount: curators.length,
      baseCuratorCount,
      dynamicCuratorCount: dynamicCuratorCount ?? Math.max(0, curators.length - baseCuratorCount),
      promptChars: instructions.length,
      schemaChars: schemaJson.length,
      verbosity,
    });
    if (profile && (estInputTokens + budget.details.contextSafetyMargin > profile.maxInput ||
        !Number.isSafeInteger(budget.maxOutputTokens) || budget.maxOutputTokens < budget.minUseful ||
        !Number.isFinite(budget.limits.contextWindow) || budget.limits.contextWindow <= 0)) {
      throw Error('Batch input or output budget exceeds usable model limits. No context was truncated.');
    }
    if (process.env.PHOTO_SELECT_VERBOSE === '1' || budget.warnings.length) {
      console.log(
        `🧮 output_budget batch model=${model} effort=${budget.inputs.effort} input≈${estInputTokens} minutes=${minutesMin}..${minutesMax} curators=${curators.length} base=${baseCuratorCount} dynamic=${budget.inputs.dynamicCuratorCount} images=${used.length} max_output_tokens=${budget.maxOutputTokens} hard_cap=${budget.hardCap}`
      );
      for (const warning of budget.warnings) console.warn(`⚠️ ${warning}`);
    }
    const promptFields = buildCacheableResponsesPrompt({
      model,
      instructions,
      input,
      promptCachePrefix,
      prefixTokens: profile ? prefixTokens : undefined,
    });
    const responseSchema = promptFields.prompt_cache_options?.mode === 'explicit'
      ? stabilizeResponseSchemaForPromptCache(schema.schema)
      : schema.schema;
    const body = {
      model,
      ...promptFields,
      text: {
        verbosity,
        format: {
          type: 'json_schema',
          name: schema.name,
          schema: responseSchema,
          strict: true,
        },
      },
      max_output_tokens: budget.maxOutputTokens,
    };
    if (effort) {
      body.reasoning = { effort };
    }
    if (promptFields.prompt_cache_key && profile?.transport === 'batch') {
      body.prompt_cache_key = 'photo-select:v3:' + sha256([promptFields.prompt_cache_key,body.text,body.reasoning]).slice(0,32);
    }
    if (this.queuedBatch(model) && prefixTokens >= 1024 && !body.prompt_cache_key) {
      throw Error('Cacheable prefix has no stable breakpoint. Check the prompt before submitting.');
    }
    return { body, used, budget, prefixTokens,
      requiredCachedTokens: Math.ceil(prefixTokens * queuedCachePolicy.minimumReadFraction) };
  }

  #countPrefix(text) {
    if (!text) return 0;
    if (this.prefix?.text !== text) this.prefix = {text, tokens:countGithubTextTokens(text)};
    return this.prefix.tokens;
  }

  async #buildChatCompletionsRequest({ prompt, images, curators, model, minutesMin, minutesMax, verbosity }, used) {
    const { messages } = await this.helpers.buildMessages(
      prompt,
      images,
      curators
    );
    const schema = this.helpers.buildReplySchema({
      minutesMin,
      minutesMax,
      images: used.map((file) => path.basename(file)),
    });
    const max_completion_tokens = computeMaxOutputTokens({
      model,
      decisionsCount: used.length,
      minutesCount: minutesMax,
      effort: 'low',
      estimatedInputTokens: estimateInputTokens({
        instructions: prompt,
        schemaJson: JSON.stringify(schema || {}, null, 0),
        imageCount: used.length,
        imageDetail: 'high',
      }),
      curatorCount: curators.length,
      imageCount: used.length,
      promptChars: String(prompt || '').length,
      schemaChars: JSON.stringify(schema || {}, null, 0).length,
      verbosity,
    });
    const body = {
      model,
      messages,
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'photo_select_reply',
          schema,
          strict: true,
        },
      },
      max_completion_tokens,
      temperature: 0.7,
    };
    if (verbosity) {
      body.metadata = { verbosity };
    }
    return { body, used };
  }

  async #updateTicket(ticketPath, updates) {
    let current = {};
    try {
      const raw = await readFile(ticketPath, 'utf8');
      current = JSON.parse(raw);
    } catch {
      // ignore
    }
    const next = {
      ...current,
      ...updates,
      updated_at: new Date().toISOString(),
    };
    await writeFile(ticketPath, JSON.stringify(next, null, 2));
  }

  #parseOutput(text, customId, model) {
    const lines = text.split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
      let obj;
      try {
        obj = JSON.parse(line);
      } catch (err) {
        throw new Error(`Invalid JSONL in batch output: ${err.message}`);
      }
      if (obj.custom_id !== customId) continue;
      if (obj.error) {
        const err = new Error(obj.error?.message || 'Batch item error');
        err.code = 'BATCH_ITEM_ERROR';
        err.cause = obj.error;
        err.custom_id = customId;
        throw err;
      }
      const response = obj.response || {};
      const body = typeof response.body === 'string' ? JSON.parse(response.body) : response.body;
      if (this.sharedPlan && (!body?.service_tier || !Number.isSafeInteger(body.created_at))) {
        throw Error('Incomplete response tier or creation time. Keep the reservation.');
      }
      if (model && (response.status_code !== 200 || body?.status !== 'completed' ||
          !(body.model === model || (body.model?.startsWith(model + '-') && /^-\d{4}-\d{2}-\d{2}$/.test(body.model.slice(model.length)))) ||
          (this.sharedPlan && openAIProfile(model).transport==='flex' ? body.service_tier!=='flex'
            : body.service_tier && !['batch','default','auto'].includes(body.service_tier)))) {
        throw Error('Unexpected Batch model, status or service tier. Verify the saved receipt.');
      }
      const { text, json } = extractStructured(body, { customId });
      if (model) {
        const diagnostic = body.prompt_cache_diagnostics;
        return { text, json, usage:body.usage, cacheReceipt:{
          id:body.id, created:body.created_at, model:body.model, tier:body.service_tier,
          diagnostic:diagnostic && { type:diagnostic.type, reason:diagnostic.reason },
        }};
      }
      return { text, json, usage: response.usage || body?.usage };
    }
    throw new Error(`No output found for custom_id ${customId}`);
  }
}

// Estimate the first request using the production renderer and budget. A
// synthetic input builder keeps image bytes, people lookup and API calls out.
export async function previewBatch({dir, budgetUSD, promptPath, contextText, curators, workers, batchSize, model, reasoningEffort, verbosity, solPairedProbe}) {
  const profile = checkBatchModel(model, reasoningEffort);
  if (!profile) throw Error('No reviewed Batch preflight profile for ' + model);
  const files = await listImages(dir);
  const images = files.slice(0,batchSize);
  const base = curators.length ? curators : CURATORS;
  const rendered = await buildPrompt(promptPath,{images,curators:base,contextText});
  if (contextText && !rendered.prompt.includes(contextText)) throw Error('Template omitted the supplied context.');
  const provider = new OpenAIBatchProvider({client:{},helpers:{
    buildInput:async instructions=>({instructions,input:[],used:images}),
  }});
  const {body,budget,prefixTokens} = await provider.buildResponsesRequest({
    ...rendered, images, curators:base, model, reasoningEffort, verbosity,
  });
  const requests = Math.ceil(files.length / batchSize);
  const legacyTransport = body.prompt_cache_key && requests >= 3 && workers >= 3 ? profile.transport : 'batch';
  const capped=budgetUSD!==undefined;
  let sharedPlan;
  if (profile.rates || capped) {
    const wave=planWave({model,workers,budgetUSD,preview:!capped,key:body.prompt_cache_key,remaining:requests,now:Date.now()});
    const input=budget.inputs.estimatedInputTokens;
    const shared=body.prompt_cache_key ? prefixTokens : 0;
    const estimate=read=>chargeUSD(model,{input_tokens:input,output_tokens:budget.maxOutputTokens,
      input_tokens_details:{cached_tokens:read,cache_write_tokens:shared-read}});
    const writes=estimate(0);
    sharedPlan={mode:capped?'capped':'preview',transport:wave.transport,profile:wave.profile,
      ...(capped?{budgetUSD:wave.cap/unitsPerUSD}:{}),groups:requests,tailImages:files.length%batchSize,
      firstRole:wave.role,firstWidth:wave.width,reservePerRequestUSD:wave.reserve/unitsPerUSD,
      allWritesUSD:writes*requests,oneWriteThenReadsUSD:requests<3?writes*requests:writes+(requests-1)*estimate(shared),
      estimate:'First group size and maximum output for every group. People lookup and later levels excluded.'};
  }
  const transport=capped?sharedPlan.transport:legacyTransport;
  const cachePolicy = cachePolicyFor(model, solPairedProbe);
  const prefixOnlyUSD = body.prompt_cache_key ? prefixEstimate(model,prefixTokens,budget.inputs.estimatedInputTokens,requests) : undefined;
  if (prefixOnlyUSD && solPairedProbe) prefixOnlyUSD.seedAndPairWrites = Math.min(requests,3)*prefixOnlyUSD.write;
  return {model,transport,sharedPlan,workers,images:files.length,baseCurators:base.length,effort:reasoningEffort,
    batchSize,firstLevelRequests:requests,prefixTokens,estimatedInputTokens:budget.inputs.estimatedInputTokens,
    maxOutputTokens:budget.maxOutputTokens,cacheable:Boolean(body.prompt_cache_key),
    ...(profile.transport === 'batch' && body.prompt_cache_key ? {
      cachePolicy,
    } : {}),
    prefixOnlyUSD,
    requestsSent:0};
}
