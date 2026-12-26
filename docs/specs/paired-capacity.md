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

On full automatic paired runs compare `schedule.waiting` with `schedule.advanceLimit`. The limit is twice the shared worker count per reader. Include preparations that would create a new reservation for the other reader. Existing funded work, active requests and groups needing only one reader can continue. Prioritize completing a pair with a verified vote. As outstanding work clears, the faster reader can claim new pairs again. Host pressure, cache checks, provider limits and remaining funding still apply. Pilot and fixed schedules retain their own rules.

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

## Evaluate

Run `npm run evals:paired-capacity` offline. Check [service deadlines](../../tests/pairRecoveryPolicy.test.js), [queue behavior](../../tests/pairQueues.test.js), [upgrade receipts](../../tests/pairRoutineUpgrade.test.js), [accounting](../../tests/pairJournal.test.js) and [physical filing](../../tests/pairPhysicalRun.test.js). Compare equivalent live windows for claims, calls, joined photos per hour, outstanding reservations and unresolved attempts. Report pending work separately from verified outcomes.
