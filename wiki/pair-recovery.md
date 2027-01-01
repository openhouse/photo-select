---
id: photo-select-pair-recovery
title: Does this group need another reading?
kind: method
status: draft
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-29
canonical_path: wiki/pair-recovery.md
summary: Follow a saved vote and a missing vote through a restart and a billing hold.
relations: [{type: uses_method, target: photo-select-paired-level-recovery, href: ../docs/specs/paired-level-recovery.md, context: Trace a missing vote and an open charge separately.}, {type: uses_method, target: photo-select-paired-capacity, href: ../docs/specs/paired-capacity.md, context: Check the reason for a rejected request.}, {type: uses_method, target: photo-select-paired-throughput, href: ../docs/specs/paired-throughput.md, context: Trace an individual retry deadline.}, {type: uses_method, target: photo-select-paired-recovery, href: ../docs/specs/paired-recovery.md, context: Check the evidence and retry authority.}, {type: uses_method, target: photo-select-pair-scheduling, href: pair-scheduling.md, context: Follow the two queues.}, {type: uses_method, target: photo-select-pair-finder, href: pair-finder.md, context: Locate a pending photograph.}]
---

# Does this group need another reading?

Imagine Luna kept a photograph. Meta returned a reasoned aside for it and a decision for every other photograph in the group. The discussion ended without a question. Should you pay Meta to read the group again?

**Keep the decisions.** The full v2 runner checks the [saved reply](../src/core/pairSalvage.js) against the exact request and meter. The [receipt](../src/core/pairReceipt.js) records a warning. Readback shows what is missing, and the fictional dialogue stays as written. Both votes count. The photograph advances once in [Finder](pair-finder.md). A restart can verify that same result locally.

## What if Meta left the photograph out?

Luna’s keep cannot supply Meta’s vote. The whole group waits. A narrowly supported spelling change can identify an existing vote when the filename has one possible match across the project. A missing row has no vote to recover.

With explicit [retry authority](../docs/specs/paired-recovery.md#decide-whether-to-fund-a-missing-reading), the [queues](pair-scheduling.md) may send the same group to Meta once more. Luna’s original receipt stays in place. Both readers [share one allowance](../src/pair/routine.js) across rounds. If Meta has already had a parse repair for that group, automatic recovery stops there.

## Does a timeout stop the whole reader?

Suppose Meta has just returned several good readings and one request times out. That group can wait on its own while others proceed. A burst of faults or a provider backoff can pause the whole reader. [Check the deadline and the recovery limit](../docs/specs/paired-throughput.md#decide-what-waits) before restarting. The retry counter carries across restarts.

## What if the last retry was used?

Imagine Luna returns HTTP 429 with an explicit `flex_unavailable` code while Meta has already answered. [Check the reason and deadline](../docs/specs/paired-capacity.md#what-did-the-provider-report). After the wait, an eligible first request for a different group can test service. The rejected group still needs a verified vote, and Meta’s earlier reply remains available. Leave the old request’s exposure in the journal. A restart grants no additional retries.

## Why can a filed group still block the next cut?

Suppose the connection failed and the provider may have billed the first request. A verified retry can finish the vote while the first charge remains unresolved. Keep both attempt records. Check `unsettled` in `pair status` and use [provider evidence to settle the charge](../docs/specs/luna-meta-v2.md#5-follow-and-recover). Ordinary runs wait for settlement. Automatic recovery can carry the original bound if the replacement and the entire cut verify. An empty active folder alone cannot prove completion.

[Recovery procedure and offline checks](../docs/specs/paired-recovery.md) · [Operator checklist](../skills/verify-luna-meta/SKILL.md) · [Synthetic restart cases](../tests/pairQueues.test.js)

## What happens to the last five groups?

[Automatic level recovery](../docs/specs/paired-level-recovery.md) asks which evidence is missing. Imagine both readers kept a photograph and an earlier attempt still has no price. A second look at the photograph cannot establish what that first attempt cost. Keep the money reserved and look for billing evidence. If a vote itself is missing, leave the photograph in place.

```mermaid
flowchart TD
  A[Queue drains] --> B{Two verified votes per photo?}
  B -->|No| C[Replay saved replies]
  C --> L{Same damaged label and vote twice?}
  L -->|Yes| M[Check whole archive and replacement]
  M -->|Verified| B
  M -->|Ambiguous| F[Report the specific hold]
  L -->|No| D{Resolved or retry due later?}
  D -->|Resolved| B
  D -->|Authorized retry| E[Wake and recheck before sending]
  E -->|Intact late reply| B
  E -->|Still missing and funded| N[Retry that reader once]
  N --> B
  D -->|Neither| F
  B -->|Yes| G{Folder proven and every charge bounded?}
  G -->|No| F
  G -->|Yes| H[Seal once and carry open reserves]
  H --> I{Mixed cut and another round allowed?}
  I -->|Yes| J[Back up the next keep folder]
  I -->|No| K[Report selection and billing separately]
```
