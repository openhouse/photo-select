---
id: photo-select-paired-capacity
title: Check Flex capacity and paired reservations
kind: method
status: draft
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-26
canonical_path: docs/specs/paired-capacity.md
relations: [{type: related_to, target: photo-select-rfc-0028, href: ../rfcs/0028-paired-capacity.md, context: Review how capacity controls affect paired selections.}, {type: uses_method, target: photo-select-paired-throughput, href: paired-throughput.md, context: Verify the preceding throughput upgrade and recovery limits.}, {type: uses_method, target: photo-select-paired-recovery, href: paired-recovery.md, context: Check permission for a replacement.}, {type: uses_method, target: photo-select-pair-scheduling, href: ../../wiki/pair-scheduling.md, context: Trace work waiting for a peer.}]
---

# Check Flex capacity and paired reservations

Use [RFC 0028](../rfcs/0028-paired-capacity.md) to investigate a stopped full v2 selection or a long gap between readers. Verify the installed release. Keep the private journal, source material and operator records local.

## What did the provider report?

Inspect `./photo-select-here.sh pair status --workspace "$PAIR"`. Compare `holds`, the recorded reason where available, the reader pauses, pending service checks and `retries`. A prior HTTP 429 alone cannot establish its cause. An account balance does not identify the rejected request.

| Evidence | Expected behavior |
| --- | --- |
| Luna Flex reports HTTP 429 with `flex_unavailable` and permits recovery | Wait on Luna. Preserve Meta’s work. Recheck Flex capacity under the same tier. |
| Recognized rate limit | Pause that provider and respect its delay. |
| Billing signal, retry veto or unclassified 429 | Stop new work and inspect the cause. Never infer permission to repeat from a later balance or a manual restart. |

Follow [OpenAI’s Flex instructions](https://developers.openai.com/api/docs/guides/flex-processing). For a temporary capacity failure prefer a valid `retry-after-ms`, then `Retry-After` in seconds or as an HTTP date. Preserve the service minimum of 30, 60 or 120 seconds and add jitter to the fallback when the provider gives no usable delay. A wait over one hour requires operator review. Respect the saved deadline after a restart. Check the [fresh cache probe and bounded recovery](paired-throughput.md#decide-what-waits).

**Restarting a reader and repeating a request are separate decisions.** Check [retry authority](paired-recovery.md#decide-whether-to-fund-a-missing-reading) before repeating any group. When `retries.used` reaches `retries.limit`, the reader may check service on eligible first requests after cooldown. Keep the rejected group on hold. Never reset the shared allowance, free the old exposure or infer a refund from a status code.

## Why is the faster reader waiting?

On full automatic paired runs compare `schedule.waiting` with `schedule.advanceLimit`. With up to 256 shared slots the limit is twice the pool size. Above that, the limit is the larger of 512 or one pool, so 2,000 slots can leave at most 2,000 new groups waiting on the other reader. Include preparations that would create a new reservation for the other reader. Existing funded work, active requests and groups needing only one reader can continue. Prioritize completing a pair with a verified vote. As outstanding work clears, the faster reader can claim new pairs again. Host pressure, cache checks, provider limits and remaining funding still apply. Pilot and fixed schedules retain their own rules.

In `reservations.luna` and `reservations.meta`, read all monetary amounts as micro-USD. Divide by 1,000,000 for dollars.

| Field | Interpretation |
| --- | --- |
| `billedMicros` | Estimate from metered attempts. Confirm final charges with the provider. |
| `unpricedMicros` | Exposure for recorded attempts without a settled meter, including open sends. |
| `unsentMicros` and `unsentRequests` | Reserved capacity that has yet to go out, including possible repairs. |
| `pendingMicros` | Sum of unpriced and unsent amounts. Count this total only once. |

Compare the sum of metered and pending amounts against both the reader and shared ceilings. A large unsent amount can constrain new admissions. Let funded requests finish. Check [settlement](luna-meta-v2.md#5-follow-and-recover) separately before a level can close.

## Upgrade a stopped throughput release

Only use this transition for the supported Level 1 predecessor. Verify `throughput-upgrade.json` against the journal, the exact release, launch and plan, the working folder, worker count and consent terms. Confirm the old writer exited, the original tab is idle and both readers have drained with no unfinished send intents. Record the saved votes, group records, retry counter, reservations and caps.

From the reviewed checkout with the original environment and the stopped workspace, preview the upgrade locally.

```sh
RELEASE=$(node --input-type=module -e "import {release} from './src/pair/speakerUpgrade.js'; console.log(release())")
TIP=$(node -e 'console.log(require(process.argv[1]).hash)' "$PAIR/tip.json")
./photo-select-here.sh pair upgrade --workspace "$PAIR" \
  --approve "$PLAN_DIGEST" --release "$RELEASE" --workers "$WORKERS" \
  --capacity-recovery --stopped-tip "$TIP" --dry-run
```

Check the preview against the tested release and the recorded tip. With upgrade authority, repeat the upgrade command without `--dry-run` using the same values. Keep the original tip for interrupted installation. Verify `capacity-upgrade.json` against the new journal entry. Compare all group records, votes, retry counters, caps and reservations across the handoff. Investigate any mismatch before resuming. Never roll back a paid journal.

Resume once in the same idle tab with the original **launch** digest, worker settings and consent flags. Preserve `pair resume --readback --workspace "$PAIR"` for private readback. Check the single writer, new replies, cache evidence and [actual Finder moves](paired-finder.md) independently. A successful upgrade cannot resolve an old hold.

## Increase paired worker availability

For new v2 projects, set a shared ceiling of 1–2,000. The two readers can
borrow idle slots according to their schedule. The original defaults, v1
path and single-model options stay unchanged. In a 2,000-slot full run,
only a verified ballot on the respective reader opens more of its slots.
Each reader starts with one, doubles after a wave of up to eight verified
ballots, and remains subject to its own cache and service checks. A cache
seed alone cannot expand a lane. Count reservations and actual sends separately.

At most four groups render concurrently across both readers, including later
levels. Above 256 slots each queue can start at most four additional jobs
outside transport at once. Dispatch opens room for another preparation.
CPU pressure halves the pool. Above 75% of the V8 heap ceiling or 70% of
host RAM in process RSS, a large pool drains toward one active slot. Low
disk space stops admissions. Never cancel live requests to enforce a reduction.

For an existing 256-worker Level 1 owner run on the reviewed RFC 0028
release, first verify the stopped tab, zero active requests, saved launch,
capacity receipt and matching working folder. Run the preview below using
the same renderer settings, original plan digest and reviewed implementation.

```sh
RELEASE=$(node --input-type=module -e "import {release} from './src/pair/speakerUpgrade.js'; console.log(release())")
TIP=$(node -e 'console.log(require(process.argv[1]).hash)' "$PAIR/tip.json")
./photo-select-here.sh pair upgrade --workspace "$PAIR" --worker-recovery \
  --approve "$PLAN_DIGEST" --release "$RELEASE" --stopped-tip "$TIP" \
  --workers 2000 --dry-run
```

With authority for this pool, repeat without `--dry-run` on the same tip.
Verify `worker-upgrade.json`, its journal link and every pre-existing group,
reservation, retry count and cap. If installation was interrupted between
journal and receipt, repeat with the recorded original tip. Stop on any
mismatch. Never edit the launch or a prior receipt to make them match.

For a paid resume use the original tab, launch digest, flags and working
directory. Provision descriptors in the launcher subprocess only. On this
scale check that its soft limit has room for the sockets plus local files
(e.g. raise it to 8,192 within the hard limit). Confirm one writer. Watch
`schedule.sharedWorkers`, `schedule.active` and `schedule.sending` in the
same snapshot. The latter counts requests awaiting a response or body.
An HTTP 402 stops new admissions. Resolve the account problem separately
and keep those attempts on hold. A wider pool grants no retry authority.

Run `npm run evals:paired-workers`. The [synthetic saturation test](../../tests/pairWorkerPool.test.js)
delays replies from one reader and checks that 2,000 slots fill without
replaying its partner or dispatching an extra request. Validate service
capacity separately by measuring verified pairs per hour.

## Evaluate

Run `npm run evals:paired-capacity` offline. Check [service deadlines](../../tests/pairRecoveryPolicy.test.js), [queue behavior](../../tests/pairQueues.test.js), [upgrade receipts](../../tests/pairRoutineUpgrade.test.js), [accounting](../../tests/pairJournal.test.js) and [physical filing](../../tests/pairPhysicalRun.test.js). Compare equivalent live windows for claims, calls, joined photos per hour, outstanding reservations and unresolved attempts. Report pending work separately from verified outcomes.

## Adaptive follower policy

The [sustained throughput contract](sustained-throughput.md) describes the optional local limit, reader health, stopped handoff and rollback. New groups use original filenames. Preserve earlier short-label maps and legacy recovery constraints only for the assignments that used them. Cache, ownership, review, existing retry grants and financial stops remain in force.
