---
id: photo-select-pair-recovery
title: Does this group need another reading?
kind: method
status: draft
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-25
canonical_path: wiki/pair-recovery.md
summary: Follow a saved vote and a missing vote through a restart and a billing hold.
relations: [{type: uses_method, target: photo-select-paired-throughput, href: ../docs/specs/paired-throughput.md, context: Trace an individual retry deadline.}, {type: uses_method, target: photo-select-paired-recovery, href: ../docs/specs/paired-recovery.md, context: Check the evidence and retry authority.}, {type: uses_method, target: photo-select-pair-scheduling, href: pair-scheduling.md, context: Follow the two queues.}, {type: uses_method, target: photo-select-pair-finder, href: pair-finder.md, context: Locate a pending photograph.}]
---

# Does this group need another reading?

Imagine Luna kept a photograph. Meta returned a reasoned aside for it and a decision for every other photograph in the group. The discussion ended without a question. Should you pay Meta to read the group again?

**Keep the decisions.** The full v2 runner checks the [saved reply](../src/core/pairSalvage.js) against the exact request and meter. The [receipt](../src/core/pairReceipt.js) records a warning. Readback shows what is missing, and the fictional dialogue stays as written. Both votes count. The photograph advances once in [Finder](pair-finder.md). A restart can verify that same result locally.

## What if Meta left the photograph out?

Luna’s keep cannot supply Meta’s vote. The whole group waits. A narrowly supported spelling change can identify an existing vote when the filename has one possible match across the project. A missing row has no vote to recover.

With explicit [retry authority](../docs/specs/paired-recovery.md#decide-whether-to-fund-a-missing-reading), the [queues](pair-scheduling.md) may send the same group to Meta once more. Luna’s original receipt stays in place. Both readers [share one allowance](../src/pair/routine.js) across rounds. If Meta has already had a parse repair for that group, automatic recovery stops there.

## Does a timeout stop the whole reader?

Suppose Meta has just returned several good readings and one request times out. That group can wait on its own while others proceed. A burst of faults or a provider backoff can pause the whole reader. [Check the deadline and the recovery limit](../docs/specs/paired-throughput.md#decide-what-waits) before restarting. The retry counter carries across restarts.

## Why can a filed group still block the next cut?

Suppose the connection failed and the provider may have billed the first request. A verified retry can finish the vote while the first charge remains unresolved. Keep both attempt records. Check `unsettled` in `pair status` and use [provider evidence to settle the charge](../docs/specs/luna-meta-v2.md#5-follow-and-recover) before the level can close. An empty active folder alone cannot prove completion.

[Recovery procedure and offline checks](../docs/specs/paired-recovery.md) · [Operator checklist](../skills/verify-luna-meta/SKILL.md) · [Synthetic restart cases](../tests/pairQueues.test.js)
