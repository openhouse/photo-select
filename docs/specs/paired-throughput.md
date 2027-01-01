---
id: photo-select-paired-throughput
title: Verify paired throughput after transport faults
kind: method
status: draft
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-26
canonical_path: docs/specs/paired-throughput.md
relations: [{type: uses_method, target: photo-select-paired-capacity, href: paired-capacity.md, context: Preview a stopped throughput release upgrade.}, {type: related_to, target: photo-select-rfc-0027, href: ../rfcs/0027-paired-throughput.md, context: Review the recovery design.}, {type: uses_method, target: photo-select-paired-recovery, href: paired-recovery.md, context: Verify the existing retry allowance.}, {type: uses_method, target: photo-select-pair-scheduling, href: ../../wiki/pair-scheduling.md, context: Measure paired progress.}]
---

# Verify paired throughput after transport faults

[RFC 0027](../rfcs/0027-paired-throughput.md) changes admission in full paired v2 runs. Pilots, targeted replacements, v1 and single-model runs keep their own rules.

## Decide what waits

| Observation on one reader | Required outcome |
| --- | --- |
| Isolated transient on a proven warm reader or approved cold request | Record the failed send and retain its liability. Continue independent groups. Preserve the warm window only for its original key and lifetime. |
| Burst, throttle, provider retry instruction, seed or probe failure, or too little evidence of health | Stop new work on that reader. Drain, respect the provider deadline and follow the [bounded service checks](luna-meta-v2.md#automatic-recovery-for-full-runs). |
| Actual cache miss, unsafe response, billing, ownership or integrity fault | Keep the existing hold or stop. No recovery path may relax the 95% cache test or change the request. |

The [reader policy](../../src/core/pairRecovery.js) requires two verified reads in the preceding five minutes and at least 60 seconds since the previous transient. A failure consumes that evidence. A cache seed, an imported vote and a local preparation supply no proof of recent read speed.

After a service pause, start with one check. Where caching applies, require a fresh seed and a verified probe. On success, start at half the recent successful in-flight count, rounded down and bounded to 2–16 slots before applying ceilings. A peak older than 15 minutes no longer counts. Double after a wave of successful reads equal to the current limit or eight, whichever is smaller. Worker caps, pressure, remaining work and the shared allocator can all reduce actual concurrency.

An authorized isolated retry waits at least 30 seconds. A provider delay over one hour stops automatic recovery. A manual resume before its recorded deadline must keep that reader stopped. A provider pause also applies to retries. Restore future deadlines from the journal, keep the original exposure and check again for a late reply before sending. [Recovery authority](paired-recovery.md#decide-whether-to-fund-a-missing-reading) still limits which group can repeat, how often, and at what cost.

Inspect `pair status` for each reader. `schedule.deferred` counts groups waiting for their own deadlines. `schedule.recoveryLimit` shows the temporary cap during recovery. A null cap leaves allocation to the scheduler. Compare `schedule.limits` and `schedule.active` with actual sends in `readers`. A worker can be preparing a request.

For temporary Flex unavailability, a large lead or a stopped project with a verified `throughput-upgrade.json`, [check capacity and advance reservations](paired-capacity.md).

## Upgrade a stopped owner run

For the supported Level 1 predecessor with a verified `routine-upgrade.json`, confirm one authorized writer, the active checkout, terminal tab, release, workspace and working directory. Pause once. Wait for both readers to drain, the writer to exit and the tab to become idle. Verify zero active sends, no unfinished intents and the original launch, worker count, caps and retry totals.

```sh
RELEASE=$(node --input-type=module -e "import {release} from './src/pair/speakerUpgrade.js'; console.log(release())")
TIP=$(node -e 'console.log(require(process.argv[1]).hash)' "$PAIR/tip.json")
./photo-select-here.sh pair upgrade --workspace "$PAIR" \
  --approve "$PLAN_DIGEST" --release "$RELEASE" --workers "$WORKERS" \
  --throughput-recovery --stopped-tip "$TIP" --dry-run
```

Match the preview to the tested release, original plan and current tip. With upgrade authority repeat without `--dry-run`. Preserve that exact tip for interrupted installation. Check `throughput-upgrade.json` against the journal. Compare both readers’ reservations, saved votes and retry totals across installation. A failed check requires investigation before any paid resume.

Resume once in the same idle tab with the original **launch** digest and consent options. Keep `pair resume --readback --workspace "$PAIR"` in that order for private readback. The retry allowance survives restart. Confirm one writer, new verified replies, and actual filings in the [same working folder](paired-finder.md).

## Evaluate

Run `npm run evals:paired-throughput` offline. Check the [policy](../../tests/pairRecoveryPolicy.test.js), [queues](../../tests/pairQueues.test.js) and [upgrade](../../tests/pairRoutineUpgrade.test.js) separately. Then compare [matched observation windows](../../wiki/pair-scheduling.md#where-does-a-group-wait) under the same workload. A clean restart alone establishes no improvement in speed.

## Adaptive follower policy

The [sustained throughput contract](sustained-throughput.md) describes the optional local limit, reader health, stopped handoff and rollback. New groups use original filenames. Preserve earlier short-label maps and legacy recovery constraints only for the assignments that used them. Cache, ownership, review, existing retry grants and financial stops remain in force.
