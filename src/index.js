#!/usr/bin/env node
/** Load environment variables ASAP (before any OpenAI import). */
import "dotenv/config";
import "./errorHandler.js";

import { copyPolicy } from './storage/materialize.js';
import { Command } from "commander";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { openSync, writeSync, closeSync } from "node:fs";
import { DEFAULT_PROMPT_PATH } from "./templates.js";
import { configureHttpFromEnv, closeDispatcher } from "./net.js";
import { scheduler } from "./scheduler.js";
import { parsePositiveInteger } from "./core/parsePositiveInteger.js";

if (process.argv[2] === 'pair') {
  const {cli} = await import('./pair/cli.js');
  const args = process.argv.slice(3);
  if (['run', 'resume'].includes(args[0]) && args[1] === '--readback') {
    const {withReadback} = await import('../scripts/pair-readback.mjs');
    await withReadback(args, cli);
  } else await cli(args);
  await new Promise(resolve=>process.stdout.write("",resolve));
  process.exit(process.exitCode || 0);
}

if (process.argv[2] === 'study') {
  const {cli} = await import('./study/cli.js');
  await cli(process.argv.slice(3));
  await new Promise(resolve=>process.stdout.write("",resolve));
  process.exit(process.exitCode || 0);
}

if (process.argv.slice(2).some(arg => /^--(?:second-model|second-reasoning-effort|selection|schedule|workspace|people-file|review)(?:=|$)/.test(arg))) {
  if (process.argv.includes('--help')) process.argv = [...process.argv.slice(0, 2), '--help'];
  else {
    const {shortcutCli} = await import('./pair/shortcut.js');
    await shortcutCli(process.argv.slice(2));
    await Promise.all([process.stdout, process.stderr].map(s => new Promise(resolve => s.write('', resolve))));
    process.exit(process.exitCode || 0);
  }
}

if (process.argv.some(arg => /^(?:--knowledge-(?:live|discover|research-only)|--github-all)(=|$)/.test(arg)) && !process.argv.includes('--help')) {
  const { reuseRepositoryEnvironment } = await import('./knowledgeRun.js');
  await reuseRepositoryEnvironment();
}

function parseEnvFlag(value, fallback = false) {
  if (value == null || value === "") return fallback;
  if (typeof value === "boolean") return value;
  if (/^(1|true|yes|on)$/i.test(String(value))) return true;
  if (/^(0|false|no|off)$/i.test(String(value))) return false;
  return fallback;
}

const disablePhotoFilterDefault = parseEnvFlag(
  process.env.PHOTO_SELECT_DISABLE_PEOPLE,
  false
);

let rawWorkers, rawConcurrency;
const program = new Command();
program
  .name("photo-select")
  .description("Randomly triage photos with ChatGPT")
  .option("-d, --dir <path>", "Source directory of images", process.cwd())
  .option("-p, --prompt <file>", "Custom prompt file", DEFAULT_PROMPT_PATH)
  .option(
    "--provider <name>",
    "openai, openai-batch, deepinfra, xiaomi, anthropic or ollama",
    process.env.PHOTO_SELECT_PROVIDER || "openai"
  )
  .option(
    "-m, --model <id>",
    "Model id for the selected provider",
    process.env.PHOTO_SELECT_MODEL
  )
  .option(
    "-k, --api-key <key>",
    "OpenAI API key",
    process.env.OPENAI_API_KEY
  )
  .option(
    "--ollama-base-url <url>",
    "Base URL for Ollama",
    process.env.OLLAMA_BASE_URL || "http://localhost:11434"
  )
  .option(
    "-c, --curators <names>",
    "Comma-separated list of curator names",
    (value) => value.split(',').map((n) => n.trim()).filter(Boolean),
    []
  )
  .option(
    "-x, --context <file>",
    "Text file with exhibition context for the curators"
  )
  .option(
    "--verbosity <level>",
    "LLM verbosity (low|medium|high)",
    process.env.PHOTO_SELECT_VERBOSITY || "high"
  )
  .option(
    "--reasoning-effort <level>",
    "Reasoning effort (minimal|low|medium|high|xhigh|auto, or max for gpt-6-luna with openai-batch)",
    process.env.PHOTO_SELECT_REASONING_EFFORT
  )
  .option("--preflight", "Check local Claude or OpenAI Batch inputs and costs without submitting or moving images")
  .option("--transport <route>", "Claude direct or batch")
  .option("--budget-usd <usd>", "Cumulative Claude base USD ceiling")
  .option("--request-limit <count>", "Cumulative Claude inference count")
  .option("--account <label>", "Claude workspace label")
  .option("--operator <label>", "Approving operator")
  .option("--geo <region>", "Claude global or us")
  .option("--approve-count <digest>", "Approve remote Claude token counts")
  .option("--approve <digest>", "Approve the reviewed Claude selection")
  .option("--allow-batch-retention", "Accept Anthropic Batch retention")
  .option("--allow-repair", "Authorize one identical JSON repair")
  .option("--allow-cold", "Permit cold cache charges within the ceiling")
  .option("--sol-paired-probe", "Test two requested Sol groups together after seeding. Both may incur cache writes.")
  .option("--openai-budget-usd <usd>", "Use the shared planner with this cumulative base USD limit", process.env.PHOTO_SELECT_OPENAI_BUDGET_USD)
  .option("--no-recurse", "Process a single directory only")
  .option(
    "--target-level-size <n>",
    "Continue until a completed level contains at most N photos",
    parsePositiveInteger
  )
  .option(
    "--retry-needs-review",
    "Automatically retry files listed in NEEDS_REVIEW",
    parseEnvFlag(process.env.PHOTO_SELECT_RETRY_NEEDS_REVIEW, false)
  )
  .option(
    "--needs-review-retries <n>",
    "Maximum automatic repair passes per level",
    parsePositiveInteger,
    process.env.PHOTO_SELECT_NEEDS_REVIEW_RETRIES
      ? parsePositiveInteger(process.env.PHOTO_SELECT_NEEDS_REVIEW_RETRIES)
      : 2
  )
  .option(
    "-P, --parallel <n>",
    "Number of concurrent API calls (deprecated; use --workers)",
    (v) => Math.max(1, parseInt(v, 10))
  )
  .option("--field-notes", "Enable field notes workflow")
  .option("--github-all", "Let the curatorial model read all accessible GitHub repositories live through your private tunnel")
  .option("--knowledge-live [profile]", "Explore current knowledge repositories automatically; optional private JSON profile")
  .option("--knowledge-brief <text>", "Describe the photo project inline; no context file needed")
  .option("--knowledge-discover", "Refresh the knowledge repository/branch catalog without model requests or photo changes")
  .option("--knowledge-research-only", "Save live research without starting photo curation")
  .option("-v, --verbose", "Print extra logs")
  .option(
    "--save-io",
    "Save full prompts and responses for debugging"
  )
  .option(
    "--update [bool]",
    "Idempotent archive (skip unchanged files)",
    (value) => parseEnvFlag(value, true),
    true
  )
  .option("--copy-policy <policy>", "require-clone or allow-copy (PHOTO_COPY_POLICY)", copyPolicy)
  .option("--force-rebuild", "Explicitly refresh verified archive versions and preserve displaced files")
  .option(
    "--stage-concurrency <n>",
    "Maximum concurrent archive clones",
    (v) => Math.max(1, parseInt(v, 10))
  )
  .option("--batch-size <n>", "Images per model request (1-10; DeepInfra at most 4)", parsePositiveInteger)
  .option(
    "--workers <n>",
    "Number of worker processes (each runs batches sequentially)",
    (v) => { rawWorkers = v; return Math.max(1, parseInt(v, 10)); }
  )
  .option(
    "--adaptive-workers",
    "Dynamically tune OpenAI request concurrency and Xiaomi concurrency; --workers is the ceiling",
    parseEnvFlag(process.env.PHOTO_SELECT_ADAPTIVE_WORKERS, false)
  )
  .option(
    "--adaptive-min-workers <n>",
    "Minimum request concurrency while adaptive workers are enabled",
    parsePositiveInteger,
    process.env.PHOTO_SELECT_ADAPTIVE_MIN_WORKERS
      ? parsePositiveInteger(process.env.PHOTO_SELECT_ADAPTIVE_MIN_WORKERS)
      : 1
  )
  .option(
    "--concurrency <n>",
    "Maximum in-flight requests for the selected provider",
    (v) => { rawConcurrency = v; return Math.max(1, parseInt(v, 10)); }
  )
  .option(
    "--disable-photo-filter",
    "Disable photo-filter API lookups for this job",
    disablePhotoFilterDefault
  )
  .option("--people-policy <path>", "Apply reviewed exact label exclusions and aliases to a new selection")
  .option(
    "--refresh-people-index",
    "Force one verified rebuild of Photo Filter's people index",
    parseEnvFlag(process.env.PHOTO_SELECT_REFRESH_PEOPLE_INDEX, false)
  )
  .addHelpText('after', `
Paired selection · same command to start or resume
  --dir DIR --model gpt-6-luna --reasoning-effort max
  --second-model muse-ember-1.1 --second-reasoning-effort xhigh
  --selection union --workers N --schedule auto --budget-usd USD
  [--curators CSV] --context FILE [--verbose] [--preflight]
  [--people-file FILE | --no-people] [--workspace EXISTING] [--review FILE]
  [--throughput-policy adaptive|classic]  Tune paired preparation and service recovery.\n  [--cache-recovery auto]  Bound cache checks to three cycles per reader per level.
  [--level-recovery auto]  Paired Finder recovery with short photo labels and reserved charges.
  [--retry-limit N]  Additional retries across all levels within existing caps. Both attempts may be billed.
  See docs/specs/paired-command.md. Preflight does not start a job.`)
  .parse(process.argv);

if (program.opts().copyPolicy) process.env.PHOTO_COPY_POLICY = program.opts().copyPolicy;

let {
  dir,
  prompt: promptPath,
  provider: providerName,
  model,
  recurse,
  apiKey,
  curators,
  context: contextPath,
  parallel,
  fieldNotes,
  verbose,
  saveIo,
  update,
  forceRebuild,
  stageConcurrency,
  workers,
  batchSize,
  verbosity,
  reasoningEffort,
  ollamaBaseUrl,
  concurrency: concurrencyFlag,
  disablePhotoFilter,
  retryNeedsReview,
  needsReviewRetries,
  targetLevelSize,
  adaptiveWorkers,
  adaptiveMinWorkers,
  refreshPeopleIndex,
  knowledgeLive, knowledgeDiscover, knowledgeResearchOnly, knowledgeBrief, githubAll,
} = program.opts();
const claude = providerName === 'anthropic';
if (!claude && ['transport','budgetUsd','requestLimit','account','operator','geo','approveCount','approve','allowBatchRetention','allowRepair','allowCold'].some(key=>program.opts()[key]!==undefined))
  program.error('Claude options require --provider anthropic.');
const hostedSpec = {
  anthropic: {label:'Claude',credentialEnv:'ANTHROPIC_API_KEY',maxImages:10},
  deepinfra: { label: 'DeepInfra', credentialEnv: 'DEEPINFRA_API_KEY', endpointEnv: 'DEEPINFRA_BASE_URL', model: 'XiaomiMiMo/MiMo-V2.6-Pro', maxImages: 4, module: './core/deepinfra.js', validator: 'validateDeepInfraConfiguration', endpointExport: 'DEEPINFRA_BASE_URL' },
  xiaomi: { label: 'Xiaomi', credentialEnv: 'MIMO_API_KEY', endpointEnv: 'MIMO_BASE_URL', model: 'mimo-v2.6-pro', maxImages: 10, module: './core/xiaomi.js', validator: 'validateXiaomiConfiguration', endpointExport: 'XIAOMI_BASE_URL' },
}[providerName];
if (batchSize > 10) program.error('--batch-size must be at most 10 images.');
if (hostedSpec && batchSize > hostedSpec.maxImages) program.error(`${hostedSpec.label} accepts at most ${hostedSpec.maxImages} images per request.`);
if (batchSize === undefined && (providerName === 'xiaomi' || claude)) batchSize = 10;
const liveEnabled = Boolean(knowledgeLive || knowledgeDiscover || knowledgeResearchOnly);
const privateEnabled = liveEnabled || githubAll;
const liveAbort = new AbortController();
if (githubAll && liveEnabled) program.error("Use --github-all by itself; --knowledge-live is the separate research-first mode.");
if (githubAll && !["openai", "openai-batch"].includes(providerName)) program.error("--github-all supports openai and openai-batch.");
if (knowledgeBrief && !privateEnabled) program.error("--knowledge-brief requires --knowledge-live.");
if (liveEnabled && providerName !== "openai") program.error("Live knowledge requires --provider openai; batch and Ollama are not supported yet.");
if (liveEnabled && program.getOptionValueSource("prompt") === "cli") program.error("Live knowledge uses its source-aware prompt; omit --prompt.");

if (program.getOptionValueSource && program.getOptionValueSource('parallel')) {
  const n = Number(parallel) || 1;
  if (!workers) workers = n;
  console.warn('[DEPRECATION] --parallel is deprecated; using --workers=%d\n', workers);
}
if (claude || providerName === 'xiaomi') {
  try {
    if (rawWorkers !== undefined) workers = parsePositiveInteger(rawWorkers);
    if (rawConcurrency !== undefined) concurrencyFlag = parsePositiveInteger(rawConcurrency);
  } catch { program.error(hostedSpec.label+' workers and concurrency must be positive integers.'); }
}
if (!workers) workers = 1;
if (claude && (workers>50 || concurrencyFlag>workers)) program.error('Check Claude workers and concurrency.');
if (providerName === 'xiaomi' && (!Number.isInteger(workers) || workers < 1 || workers > 50)) program.error('Xiaomi --workers must be between 1 and 50.');
if (providerName === 'xiaomi' && retryNeedsReview) program.error('Xiaomi uses durable receipts; omit --retry-needs-review and resume the same command.');
if (providerName === 'xiaomi' && concurrencyFlag > workers) program.error('Xiaomi --concurrency cannot exceed --workers.');
if (providerName === 'deepinfra' && (workers > 1 || adaptiveWorkers || retryNeedsReview || concurrencyFlag > 1)) {
  program.error(`${hostedSpec.label} currently requires one worker, fixed concurrency and plain resume; omit --adaptive-workers and --retry-needs-review.`);
}
if (adaptiveWorkers && adaptiveMinWorkers > workers) {
  program.error("--adaptive-min-workers cannot exceed --workers");
}
if (adaptiveWorkers) {
  process.env.PHOTO_SELECT_ADAPTIVE_WORKERS = "1";
  process.env.PHOTO_SELECT_ADAPTIVE_MIN_WORKERS = String(adaptiveMinWorkers);
  process.env.PHOTO_SELECT_ADAPTIVE_MAX_WORKERS = String(workers);
}

const envConc = Number(process.env.CONCURRENCY);
const envWorkers = Number(process.env.WORKERS);
if (!workers && Number.isFinite(envWorkers)) workers = envWorkers;
let concurrency = Number.isFinite(envConc)
  ? envConc
  : Number.isFinite(concurrencyFlag)
  ? concurrencyFlag
  : workers;
if (!Number.isFinite(concurrency) || concurrency <= 0) concurrency = 6;
if (providerName === 'xiaomi') {
  concurrency = Math.min(workers, concurrencyFlag ?? (Number.isInteger(envConc) && envConc > 0 ? envConc : workers));
  if (adaptiveWorkers && adaptiveMinWorkers > concurrency) program.error('Xiaomi --adaptive-min-workers cannot exceed the request concurrency ceiling.');
}

// Scale transport, filesystem, and batching with worker count
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
const maxSockets = clamp(workers * 2 + 2, 8, 64);
const maxFreeSockets = clamp(Math.ceil(maxSockets / 2), 4, 32);
process.env.UNDICI_CONNECTIONS = String(maxSockets);
process.env.UNDICI_KEEPALIVE_MS = "10000";
process.env.UNDICI_FREE_TIMEOUT_MS = "60000";
process.env.PHOTO_SELECT_MAX_SOCKETS = String(maxSockets);
process.env.PHOTO_SELECT_MAX_FREE_SOCKETS = String(maxFreeSockets);
process.env.PHOTO_SELECT_KEEPALIVE_MS = "10000";
process.env.PHOTO_SELECT_FREE_SOCKET_TIMEOUT_MS = "60000";
process.env.PHOTO_SELECT_RETRY_BASE_MS = String(500 + 50 * workers);
process.env.UV_THREADPOOL_SIZE = String(Math.min(64, 8 + 4 * workers));
process.env.PHOTO_SELECT_BATCH_SIZE = String(
  batchSize ?? clamp(8 + Math.floor(workers / 2), 8, 10)
);
process.env.PHOTO_SELECT_PEOPLE_CONCURRENCY = String(
  clamp(2 * workers, 2, 16)
);
process.env.PHOTO_SELECT_BUMP_TOKENS = String(
  Math.min(4000 + 500 * (workers - 1), 8000)
);

const undiciConnections = Number(process.env.UNDICI_CONNECTIONS) || maxSockets;
scheduler.setConcurrency(Math.min(concurrency, undiciConnections));
if (!(claude && program.opts().preflight)) console.log(
  `⚙️  workers=${workers} concurrency=${concurrency} undici_connections=${undiciConnections}`
);
if (adaptiveWorkers) {
  console.log(`⚙️  adaptive=on range=${adaptiveMinWorkers}..${workers}`);
}

let shuttingDown = false, activeFlex;
async function handleSignal(sig) {
  if (sig==='SIGINT' && activeFlex && !privateEnabled) {
    if (shuttingDown) process.exit(130);
    shuttingDown = true;
    activeFlex.pause();
    console.warn('Pausing Flex. Saving active replies. Press Ctrl+C again to exit immediately.');
    return;
  }
  if (shuttingDown) return;
  shuttingDown = true;
  liveAbort.abort();
  if (privateEnabled) return;
  console.log(`\n🛑  received ${sig}, shutting down…`);
  scheduler.setConcurrency(0);
  await scheduler.waitForIdle().catch(() => {});
  await closeDispatcher().catch(() => {});
  process.exit(0);
}
process.on('SIGINT', handleSignal);
process.on('SIGTERM', handleSignal);

// Early bootstrap log (helps confirm the process is alive).
if (!claude && process.env.PHOTO_SELECT_VERBOSE === '1') {
  console.log(`🔧 bootstrap: node=${process.version} workers=${workers} dir=${process.cwd()}`);
}

// Configure HTTP dispatcher only if explicitly enabled.
// This is async but we don't block startup on it.
void configureHttpFromEnv();

if (verbose) {
  process.env.PHOTO_SELECT_VERBOSE = '1';
}

if (hostedSpec) {
  if (program.getOptionValueSource('apiKey') === 'cli') {
    program.error(`--api-key is OpenAI-only; set ${hostedSpec.credentialEnv} in your environment.`);
  }
  if (!(claude && program.opts().preflight) && !process.env[hostedSpec.credentialEnv]) program.error(`${hostedSpec.credentialEnv} is missing.`);
  if (program.getOptionValueSource('verbosity') === 'cli' || process.env.PHOTO_SELECT_VERBOSITY) {
    program.error(`${hostedSpec.label} does not support the requested verbosity setting.`);
  }
  verbosity = undefined;
} else if (apiKey) {
  process.env.OPENAI_API_KEY = apiKey;
}
if (ollamaBaseUrl) {
  process.env.OLLAMA_BASE_URL = ollamaBaseUrl;
}
if (disablePhotoFilter) {
  process.env.PHOTO_SELECT_DISABLE_PEOPLE = '1';
}

const provider = providerName || 'openai';
let finalModel = model;
if (!finalModel) {
  finalModel = hostedSpec?.model ?? (provider === 'ollama' ? 'qwen2.5vl:32b' : 'gpt-4o');
}

let finalReasoningEffort = reasoningEffort?.toLowerCase();
if (!finalReasoningEffort) {
  finalReasoningEffort = hostedSpec ? 'auto' : /^gpt-5/.test(finalModel) || (provider === 'openai-batch' && /^gpt-6/.test(finalModel)) ? 'low' : 'minimal';
}
if (hostedSpec && !claude) {
  const configuration = await import(hostedSpec.module);
  try {
    configuration[hostedSpec.validator]({ endpoint: process.env[hostedSpec.endpointEnv] || configuration[hostedSpec.endpointExport],
      model: finalModel, reasoningEffort: finalReasoningEffort, apiKey: process.env[hostedSpec.credentialEnv] });
  } catch (error) { program.error(error.message); }
}
process.env.PHOTO_SELECT_USER_EFFORT = finalReasoningEffort;

(async () => {
  let liveRun;
  try {
    let config;
    if (claude) {
      const {selection} = await import('./study/production.js');
      config = await selection({...program.opts(),workers,batchSize,reasoningEffort:finalReasoningEffort});
      if (program.opts().preflight) return;
      process.umask(0o077);
    }
    const { solPairedProbe } = program.opts();
    if (solPairedProbe && (provider !== 'openai-batch' || privateEnabled || finalModel !== 'gpt-6.2-sol')) {
      program.error('--sol-paired-probe requires local openai-batch with gpt-6.2-sol.');
    }
    if (program.opts().preflight && (provider !== 'openai-batch' || privateEnabled)) {
      program.error('--preflight requires local openai-batch.');
    }
    const budgetUSD=program.opts().openaiBudgetUsd;
    if (budgetUSD!==undefined && (provider!=='openai-batch' || privateEnabled || solPairedProbe))
      program.error('Shared planning requires local openai-batch without experimental probes.');
    let batchContext;
    if (provider === 'openai-batch' && !privateEnabled) {
      const {checkPlanRoot}=await import('./providers/openaiPlan.js');
      await checkPlanRoot(path.resolve(dir),budgetUSD!==undefined);
      const { checkBatchModel } = await import('./core/openaiProfiles.js');
      const profile = checkBatchModel(finalModel, finalReasoningEffort);
      if (budgetUSD!==undefined || program.opts().preflight || profile?.transport === 'batch') {
        const { previewBatch } = await import('./providers/openai-batch.js');
        batchContext = contextPath ? await readFile(path.resolve(contextPath), 'utf8') : '';
        if (contextPath && !batchContext.trim()) program.error('Empty context file.');
        const plan = await previewBatch({budgetUSD,dir:path.resolve(dir), promptPath, contextText:batchContext,
          curators, workers, batchSize:Number(process.env.PHOTO_SELECT_BATCH_SIZE),
          model:finalModel, reasoningEffort:finalReasoningEffort, verbosity, solPairedProbe});
        console.log(JSON.stringify(plan));
        if (program.opts().preflight) return;
      }
    }
    if (privateEnabled) {
      const { reuseRepositoryEnvironment } = await import('./knowledgeRun.js');
      await reuseRepositoryEnvironment();
    }
    if ((provider === 'openai' || githubAll) && !process.env.OPENAI_API_KEY && !knowledgeDiscover) {
      console.error(
        '❌  OPENAI_API_KEY is missing. Add it to a .env file or your shell env.'
      );
      process.exit(1);
    }
    let absDir = path.resolve(dir);
    let restoreOutput = () => {};
    if (privateEnabled) {
      const brief = [knowledgeBrief, contextPath ? await readFile(path.resolve(contextPath), 'utf8') : undefined].filter(Boolean).join('\n\n') || undefined;
      if (githubAll) {
        const { startGithubRun } = await import('./githubRun.js');
        liveRun = await startGithubRun({source:absDir,brief,curators,provider,signal:liveAbort.signal,progress:line=>console.log(line)});
      } else {
      const { startLiveKnowledge, loadLiveProfile } = await import('./knowledgeRun.js');
      const profile = await loadLiveProfile(knowledgeLive || true);
      liveRun = await startLiveKnowledge({profile, source:absDir, brief, model:finalModel,
        discoverOnly:knowledgeDiscover, researchOnly:knowledgeResearchOnly, signal:liveAbort.signal, progress:line=>console.log(line)});
      if (knowledgeDiscover || knowledgeResearchOnly) { console.log(`knowledge: saved ${liveRun.root}`); return; }
      }
      absDir = liveRun.images; contextPath = undefined; curators = [...liveRun.provider.curators]; promptPath = githubAll ? promptPath : liveRun.provider.promptPath;
      if(!githubAll)process.env.PHOTO_SELECT_DISABLE_PEOPLE = '1';
      process.umask(0o077);
      if(!githubAll)process.chdir(liveRun.root);
      const fd=openSync(path.join(liveRun.root,'runtime.log'),'a',0o600);
      const stdout=process.stdout.write, stderr=process.stderr.write;
      const privateWrite=(stream,original)=>(chunk,encoding,callback)=>{
        const bytes=typeof chunk==='string'?Buffer.from(chunk,typeof encoding==='string'?encoding:'utf8'):chunk;
        writeSync(fd,bytes);
        if(verbose)return original.call(stream,chunk,encoding,callback);
        if(typeof encoding==='function')encoding();else callback?.();
        return true;
      };
      process.stdout.write=privateWrite(process.stdout,stdout);
      process.stderr.write=privateWrite(process.stderr,stderr);
      restoreOutput=()=>{process.stdout.write=stdout;process.stderr.write=stderr;closeSync(fd);};
    }
    try {
    const { triageDirectory } = await import('./orchestrator.js');
    const { getProvider } = await import('./providers/index.js');
    let journal;
    let requestController;
    if (provider === 'xiaomi') {
      const { HostedConcurrencyController } = await import('./core/hostedConcurrency.js');
      requestController = new HostedConcurrencyController({ maxConcurrency: concurrency, minConcurrency: adaptiveWorkers ? adaptiveMinWorkers : 1, adaptive: adaptiveWorkers });
    }
    if (hostedSpec) {
      const { createHostedJournal } = await import('./hostedRun.js');
      journal = await createHostedJournal({ source: absDir, base: process.env.PHOTO_SELECT_HOSTED_BASE, ...(claude || provider === 'xiaomi' ? { provider } : {}) });
      console.log(`${provider}: private audit saved in ${journal.root}`);
    }
    const driver = liveRun?.provider || await getProvider(provider, { journal, requestController, config });
    if (batchContext !== undefined) driver.contextText = batchContext;
    if (solPairedProbe) driver.solPairedProbe = true;
    const {withSelectionPeople} = await import('./selectionPeople.js');
    const select = async () => {
      // Shared budget journals may only be created inside the source fence.
      if (budgetUSD !== undefined) {
        driver.sharedPlan = { dir: absDir, budgetUSD, workers };
        const { openPlan } = await import('./providers/openaiPlan.js');
        await openPlan(driver.sharedPlan, finalModel);
      }
      return triageDirectory({
        dir: absDir,
        promptPath,
        provider: driver,
        onFlexWindow: current => { activeFlex=current; },
        model: finalModel,
        recurse,
        curators,
        contextPath,
        fieldNotes,
        verbose,
        saveIo,
        update,
        forceRebuild,
        stageConcurrency,
        workers,
        batchSize,
        verbosity,
        reasoningEffort: finalReasoningEffort,
        retryNeedsReview,
        needsReviewRetries,
        targetLevelSize,
        refreshPeopleIndex,
      });
    };
    if (driver.knowledge && !driver.supportsPeopleMetadata) {
      const { withSourceFence } = await import('./pair/ownership.js');
      await withSourceFence(absDir, select);
    }
    else await withSelectionPeople({root:absDir,policyPath:program.opts().peoplePolicy,disabled:disablePhotoFilter,force:refreshPeopleIndex,signal:liveAbort.signal},select);
    } finally { restoreOutput(); await liveRun?.stop?.(); }
    console.log(liveRun ? `knowledge: curation and field notes saved in ${liveRun.root}` : "🎉  Finished triaging.");
  } catch (err) {
    if (claude) {
      console.error(err?.repairSuggestion ? JSON.stringify(err.repairSuggestion) : err?.safe ? err.message : 'Claude held. Inspect private receipts and selection configuration.');
      process.exitCode=1;return;
    }
    if (privateEnabled) { console.error("knowledge: held — " + (err?.code === "KNOWLEDGE_HELD" ? err.message : "Check the private run and your input configuration.")); process.exitCode = liveAbort.signal.aborted ? 130 : 1; return; }
    if (err?.code === "BILLING_LIMIT") {
      console.error(
        `⏸️  ${hostedSpec?.label || 'OpenAI'} API credits exhausted. Run paused${
          Number.isInteger(err?.remainingImages)
            ? ` with ${err.remainingImages} image(s) remaining`
            : ""
        }; completed work was preserved.`
      );
      console.error("   Add credits, then rerun the same command to resume.");
      if (process.env.PHOTO_SELECT_VERBOSE === "1" && err?.cause) {
        console.error("  ↳ cause:", err.cause);
      }
      process.exitCode = err?.exitCode || 75;
      return;
    }
    if (err?.code==='FLEX_PAUSED') {
      console.warn(err.message);
      process.exitCode=130;
      return;
    }
    if (err?.code==='FLEX_HELD' || err?.code==='FLEX_BUSY') {
      console.warn('⏸️  ' + err.message);
      process.exitCode=75;
      return;
    }
    if (err?.repairSuggestion) {
      console.error(JSON.stringify(err.repairSuggestion));
      process.exitCode = 1;
      return;
    }
    console.error("❌  Error:", err);
    process.exit(1);
  } finally { await liveRun?.stop?.(); }
})();
