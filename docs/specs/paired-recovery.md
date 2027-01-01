---
id: photo-select-paired-recovery
title: Recover a paired decision
kind: method
status: draft
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-29
canonical_path: docs/specs/paired-recovery.md
relations: [{type: related_to, target: photo-select-paired-level-recovery, href: paired-level-recovery.md, context: Compare ordinary and automatic settlement checks.}, {type: uses_method, target: photo-select-paired-throughput, href: paired-throughput.md, context: Upgrade an existing routine recovery launch.}, {type: uses_method, target: photo-select-pair-recovery, href: ../../wiki/pair-recovery.md, context: Trace two different holds.}, {type: uses_method, target: photo-select-paired-finder, href: paired-finder.md, context: Check working copies and seals.}]
---

# Recover a paired decision

Start with `./photo-select-here.sh pair status --workspace "$PAIR"`. Leave an active writer in charge. Keep the plan, private replies, journal, receipts and working directory together. This procedure applies to the **full v2 queues**. Pilots, v1, imported readings and single-model selections keep their existing rules.

## Check saved evidence first

The runner validates each reply normally before attempting local recovery. On restart it checks saved replies, including a reply published just before an interruption. A recovered vote costs no new request. An authorized run or resume can still send *other* work.

| Evidence | Treatment |
| --- | --- |
| Complete decisions with damaged or absent dialogue, an unverified speaker or a missing closing question | Preserve the source. Show a warning in private readback. Never supply words, a name or a question. |
| The alternate label `decisions ordinarily`, identical repeated row or redundant camera row | Require a complete set of explicit decisions with reasons. A redundant camera row must agree with exactly one matching vote already present. |
| One supported filename variation | Require nine exact votes and a tenth with a shortened UUID filename, omitted second image ID or three extra timestamp zeros. Check [project-wide uniqueness](../../src/pair/localBallot.js), including earlier asides and late arrivals. Preserve the returned spelling. Never guess from order, similarity or the other reader. |
| Missing or conflicting votes, ambiguous identity, unsafe content or changed evidence | Withhold the receipt. A hold alone gives no permission to send. |

Check the original request, ordered photographs, roster, model, response identity, completion, raw digest and usage. Verify the recorded decisions, warning and cost against the same reply on replay. Keep the original attempt history. A recovered decision with a dialogue warning still needs editorial review of the source if the discussion matters.

## Decide whether to fund a missing reading

**The original and the retry may both be billed.** On an approved full `pair run` or `pair resume`, adding `--retry-limit N` authorizes up to N additional routine requests in total across both readers and all levels. Use a positive integer within the existing request ceiling. Keep this option separate from `--replace`, `--approve-intake` and `--intake-people-file`. The [directory command](paired-command.md) asks for confirmation before granting a first allowance on resume.

Before the first grant the allowance is zero. The journal pins the approved limit to this launch. A reserved retry consumes a slot even before dispatch. Omitting the option on resume keeps the remaining allowance. Repeating the value does not replenish it. A different value is rejected.

- Eligible cases include a metered, complete reply with incomplete or contradictory decisions on known files, or a classified transient service failure. Retry only the missing reading after local checks. Keep the same reader, inputs, group, peer receipt, account and transfer terms. Check the shared and per-reader request and cold-price ceilings before reserving a new attempt.
- The runner can automatically repeat a reader’s group at most once. A prior parse repair or targeted replacement rules out another routine retry. A failed routine retry stays held. The existing `--allow-repair` covers a JSON parse failure and grants no routine retries. A separately approved manual `--replace ATTEMPT` still targets one exact hold and never replenishes the allowance.
- If the journal records an interrupted send intent with **no reply and no terminal outcome**, retain its full exposure. Under a grant the runner may retry after a 30-second wait. Check again for a late response before sending. Preserve the recorded service cooldown and longer Retry-After across restarts.
- Leave older unclassified transport errors on hold. An ambiguous filename, late reply after a replacement was sent, duplicate response identity, missing usage, account or billing stop, trust failure or changed evidence requires reconciliation.
- Verbose readback marks a successful routine replacement `verified on retry`. In `pair status`, compare the run-wide `retries.limit` and `retries.used` with each reader’s `localRecoveries` on this level. Inspect reservations and `unsettled`. Keep the original exposure even when the retry succeeds. At `settlement-required`, use [pair settle](luna-meta-v2.md#5-follow-and-recover) with provider evidence for unresolved earlier charges. A successful vote cannot establish what the provider charged.

After interruption, keep one writer and use the same launch digest and original consent options. Check the cooldown, reservations and attempt IDs before interpreting progress. Verify both receipts before filing the union. Verify all groups, outstanding charges and the [physical level](paired-finder.md#read-the-working-folder) where applicable before reporting a seal.

For an isolated transport fault, [check which work can continue](paired-throughput.md#decide-what-waits). A provider cooldown can delay even a fully reserved retry.

## Upgrade a pinned predecessor

New full v2 plans use the current implementation directly. An older pinned runtime requires a supported handoff. Each earlier transition applied to a specific drained Level 1 predecessor.

- `--recover-held` captured an exact set of original failed attempts with verified peers. Its one-time replacement authority excludes later failures. The optional `--review-copy SHA256` bound a separately reviewed rendition to one unsent image hold, the same peers and both request hashes. Preserve the original scan, archive and parked file. The reviewed pixels follow the working photograph into later cuts.
- `--recover-filename ATTEMPT` identified a paid Luna replacement or the digest of the exact sorted set of failed replacements. It authorized local verification only. Its receipt preserves the earlier attempt set and any approved rendition.

For the supported **filename-upgrade** predecessor, drain both readers, check zero active sends and no unfinished intents, and verify the old process exited. Use the original plan digest and bound worker count. From the tested checkout, compare the release with the reviewed build and the tip with the inactive journal.

```sh
RELEASE=$(node --input-type=module -e "import {release} from './src/pair/speakerUpgrade.js'; console.log(release())")
TIP=$(node -e 'console.log(require(process.argv[1]).hash)' "$PAIR/tip.json")
./photo-select-here.sh pair upgrade --workspace "$PAIR" \
  --approve "$PLAN_DIGEST" --release "$RELEASE" --workers "$WORKERS" \
  --routine-recovery --stopped-tip "$TIP" --dry-run
```

Check the predecessor chain, review copy if present, launch, working root and stopped tip. On approval repeat without `--dry-run`. Keep the original tip for an interrupted installation. Check `routine-upgrade.json` against the journal. A changed tip, changed binding or active writer blocks the upgrade. This local step sends nothing. Resume separately under the original launch approval. Any new routine retry allowance requires its own explicit limit.

For a supported **routine-upgrade** predecessor, follow the [throughput handoff](paired-throughput.md#upgrade-a-stopped-owner-run). Keep the pinned retry allowance and its consumed slots.

## Offline checks

Run `npm run evals:paired-recovery` from the checkout with its pinned Node version.

- Check [saved replies](../../tests/pairSalvage.test.js) and [local decisions](../../tests/pairLocalBallot.test.js) for both providers. Expect the same decisions, warning and charge after replay.
- Check [held attempts](../../tests/pairHeldUpgrade.test.js), [filename receipts](../../tests/pairFilename.test.js) and the [routine upgrade](../../tests/pairRoutineUpgrade.test.js). Reject changed predecessors and active sends.
- Compare requests and charges across [queue restarts](../../tests/pairQueues.test.js) and [launch limits](../../tests/pairLaunch.test.js). Verify [review copies](../../tests/pairWorkingCopy.test.js) and [physical filing](../../tests/pairPhysicalRun.test.js) independently. Synthetic checks measure neither live recovery rates nor editorial acceptance.

## Optional level recovery

[Automatic level recovery](paired-level-recovery.md) separates a missing vote from a missing price. A paired Finder run with the mode pinned may seal a fully verified cut while carrying a superseded attempt at its original maximum charge. Any unresolved vote, unknown bound or disputed identity keeps the level open. Other modes retain the settlement gate.

## Adaptive follower policy

The [sustained throughput contract](sustained-throughput.md) describes the optional local limit, reader health, stopped handoff and rollback. New groups use original filenames. Preserve earlier short-label maps and legacy recovery constraints only for the assignments that used them. Cache, ownership, review, existing retry grants and financial stops remain in force.
