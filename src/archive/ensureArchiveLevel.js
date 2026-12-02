import { writeFile, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { ensureClone } from "./ensureClone.js";
import { Manifest } from "./manifest.js";
import { StageTracker } from "./stageTracker.js";
import { SimpleSemaphore } from "../lib/semaphore.js";

const DEFAULT_PROGRESS_INTERVAL = 1000;
let didLogStrategy = false;

function ensureMetadataShield(levelDir) {
  const marker = path.join(levelDir, ".metadata_never_index");
  return writeFile(marker, "").catch(() => {});
}

function computeConcurrency({ cliValue }) {
  if (Number.isFinite(cliValue) && cliValue > 0) {
    return cliValue;
  }
  const envStage = Number(process.env.PHOTO_SELECT_STAGE_CONCURRENCY);
  if (Number.isFinite(envStage) && envStage > 0) return envStage;
  const envFs = Number(process.env.PHOTO_SELECT_FS_CONCURRENCY);
  if (Number.isFinite(envFs) && envFs > 0) return envFs;
  return 12;
}

export async function ensureArchiveLevel({
  levelDir,
  files,
  update = true,
  forceRebuild = false,
  stageConcurrency,
  verbose = false,
}) {
  const concurrency = computeConcurrency({ cliValue: stageConcurrency });
  if (!didLogStrategy) {

    console.log(
      `staging: mode=clone-if-missing stage_concurrency=${concurrency}`
    );
    didLogStrategy = true;
  }

  await mkdir(levelDir, { recursive: true });
  await ensureMetadataShield(levelDir);

  const manifest = new Manifest(levelDir);
  const tracker = new StageTracker(levelDir);

  // Previous completion markers and v1 name/mtime records cannot establish
  // the identity or sharing of the files present on this run.
  await Promise.all([manifest.load(), tracker.load()]);
  await rm(tracker.okFile, {force: true});

  const counters = { created: 0, refreshed: 0, skipped: 0, errors: 0 };
  const failedFiles = [];
  const queue = new SimpleSemaphore(concurrency);
  const start = Date.now();
  let processed = 0;
  let flushed = 0;

  const levelName = path.basename(levelDir);
  if (verbose) {
    const remaining = files.length;
    console.log(
      `${levelName} resume: cloned=${tracker.counters.cloned} copied=${tracker.counters.copied} skipped=${tracker.counters.skipped} failed=${tracker.counters.failed} remaining=${remaining}`
    );
  }

  const tasks = files.map(async (src) => {
    const dest = path.join(levelDir, path.basename(src));
    tracker.incrementQueued();

    await queue.run(async () => {
      try {
        await ensureClone(src, dest, {
          manifest,
          root: levelDir,
          update,
          force: forceRebuild || !update,
          on: {
            created: (_, info) => {
              counters.created++;
              tracker.recordCompletion({
                src,
                dest,
                status: "created",
                mode: info.mode,
                receipt: info.receipt,
              });
            },
            refreshed: (_, info) => {
              counters.refreshed++;
              tracker.recordCompletion({
                src,
                dest,
                status: "refreshed",
                mode: info.mode,
                receipt: info.receipt,
              });
            },
            skipped: () => {
              counters.skipped++;
              tracker.recordSkip();
            },
          },
        });
      } catch (err) {
        counters.errors++;
        tracker.recordFailure();
        if (verbose) {
          console.warn(`archive: failed to stage ${src}: ${err.message}`);
        }
        failedFiles.push({ src, error: err });
      } finally {
        processed++;
        if (processed % DEFAULT_PROGRESS_INTERVAL === 0 && verbose) {
          console.log(
            `archive progress: level=${levelName} processed=${processed}/${files.length}`
          );
        }
        if (processed - flushed >= 250) {
          flushed = processed;
          await tracker.updateRunFile();
        }
      }
    });
  });

  await Promise.all(tasks);
  await tracker.flush();
  await manifest.flush();
  await tracker.updateRunFile();

  if (counters.errors === 0) {
    await tracker.markComplete();
  }

  const elapsed = Date.now() - start;
  console.log(
    `archive: created=${counters.created} refreshed=${counters.refreshed} skipped=${counters.skipped} errors=${counters.errors} elapsed=${Math.round(
      elapsed / 1000
    )}s`
  );

  await manifest.writeSnapshot().catch(() => {});

  return { ...counters, failed: failedFiles.map((f) => f.src) };
}

export default ensureArchiveLevel;
