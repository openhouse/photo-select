---
id: photo-select-pair-scheduling
title: Can Meta catch up with Luna?
kind: method
status: draft
visibility: public-safe
sensitivity: low
last_reviewed: 2027-01-01
canonical_path: wiki/pair-scheduling.md
summary: Check an interrupted level, reuse verified groups and compare independent schedules.
relations: [{type: uses_method, target: photo-select-sustained-throughput, href: "../docs/specs/sustained-throughput.md", context: "Check the optional adaptive scheduler."}, {type: uses_method, target: photo-select-paired-capacity, href: ../docs/specs/paired-capacity.md, context: Trace a funded group waiting for a second reader.}, {type: uses_method, target: photo-select-paired-throughput, href: ../docs/specs/paired-throughput.md, context: Measure the recovery limit.}, {type: related_to, target: photo-select-rfc-0027, href: ../docs/rfcs/0027-paired-throughput.md, context: Check how isolated failures affect the queues.}, {type: uses_method, target: photo-select-pair-recovery, href: pair-recovery.md, context: Check when a reader can try again.}, {type: uses_method, target: photo-select-pair-finder, href: pair-finder.md, context: Follow a joint decision into a working directory.}, {type: related_to, target: photo-select-rfc-0025, href: ../docs/rfcs/0025-one-command-selection.md, context: Start or resume a pair.}, {type: related_to, target: photo-select-rfc-0024, href: ../docs/rfcs/0024-luna-meta.md, context: Review the takeover.}, {type: uses_method, target: photo-select-multiround, href: multiround.md, context: Account for the first-cut asides.}, {type: related_to, target: photo-select-rfc-0021, href: ../docs/rfcs/0021-rolling-flex.md, context: Preserve Flex recovery and admission.}]
---

# Can Meta catch up with Luna?

[Adaptive throughput](../docs/specs/sustained-throughput.md) controls local rendering separately from reader capacity. The pair can reuse a completed peer vote when one reader has already finished.

[Revision 2](../docs/rfcs/0024-luna-meta.md) lets each reader finish independently. A new private policy selects this route. The [v1 group worker](../src/pair/runner.js) and [closed-level importer](../src/pair/adopt.js) remain available. For a running single-model project, start with a local observation. Only the stopped, locked project can establish reusable work.

Use [the directory command](../docs/specs/paired-command.md) for a fresh or owned v2 project. [RFC 0025](../docs/rfcs/0025-one-command-selection.md) keeps the same queues and approvals.

## How many workers are sending photographs?

Read one terminal snapshot. If Luna shows seven active workers and five
requests in flight, two workers are doing other work such as preparing
or filing a group. Meta has its own counts. Both draw on the same
[worker pool](../docs/specs/paired-capacity.md#increase-paired-worker-availability).

For a large pool, expect one request per reader at first. Verified replies
open more slots. A reader can borrow up to the whole pool under automatic
scheduling if its peer is idle and enough eligible groups are funded.
When progress slows, compare the [terminal counts](../src/core/pairReadback.js)
with pending reservations, service holds and newly filed groups before
raising the ceiling. A larger queue alone cannot clear a payment hold.

## One photographer, two queues

Suppose Luna has finished four groups. The first has exact evidence, the second used a different effort, the third was settled across two attempts and the fourth lacks a verified reply. Check the settlement and preserve all four histories. Meta can start with the first group. The second needs a costed decision. The remaining groups need evidence before reuse. The ordinary [Flex request builder](../src/providers/openai-batch.js) and [paired request builder](../src/core/pairWire.js) can differ even at Max.

```mermaid
flowchart TD
    A[Full archive and all prior orders] --> P[Locked plan]
    P --> B[Exclusive takeover]
    B --> T[Bounded pilot]
    T --> E{Review and approval}
    E -->|Ready| Q[One launch]
    E -->|Held| D[Reconcile or release]
    Q --> C{Evidence for each assignment}
    C -->|Verified Luna| M[Meta queue]
    C -->|Proven unsent| L[Luna queue]
    C -->|Proven unsent| M
    C -->|Conflict or uncertain charge| H[Reconcile and review]
    H --> C
    C -->|Verified Luna| R[Saved Luna receipt]
    L --> R
    R --> J[Join exact peers]
    M --> J
    J --> S{Level complete}
    S -->|Yes| K[Seal joint keeps and asides]
    S -->|No| W[Continue independent queues]
    K -->|If another level is due| N[Regroup joint keeps once]
```

The coordinator can save Luna’s twelfth reply while Meta has saved only one. Eleven groups still need Meta. Even one missing reply keeps the next level waiting. Preserve the [people edition](people-snapshot.md) and both sets of reasons.

With a [paired working folder](pair-finder.md), those eleven groups remain directly in the active directory. Each group moves as soon as the two decisions are verified and recorded. Descent waits for the last outstanding group and a complete physical check.

For a held group, [check the saved decision](pair-recovery.md) before budgeting a second reading. A recovery warning, a paid retry and a pending charge each describe a different part of the record.

## Where does a group wait?

Suppose a 10-photo group has Meta’s decisions. Luna’s request times out after several verified cache reads. Under [RFC 0027](../docs/rfcs/0027-paired-throughput.md), the [reader policy](../src/core/pairRecovery.js) can isolate the timeout. Meta’s vote stays saved. An authorized Luna retry waits for its own deadline while the next group can still finish. A second failure moments later can pause Luna. A successful service check lets Luna take several groups again, within [bounded recovery limits](../docs/specs/paired-throughput.md).

Measure two equal intervals on the same level with comparable group sizes and cache conditions. Count the change in `filedPhotos` per hour. Then ask where elapsed time went.

| Evidence | Check |
| --- | --- |
| One reader has many more verified photos | Count groups with only that reader’s receipt. Separate adopted votes and local recovery from new replies. |
| Busy workers, few active requests | Compare `schedule.active` with each reader’s `active`, preparation time and the host pressure signal. |
| A reader has few slots despite a long queue | Check `schedule.pauses`, `schedule.deferred`, `schedule.recoveryLimit` and actual cache reuse. |
| Both replies arrived, little progress in Finder | Compare the later reply time with the move receipt. Track held groups separately. |

Include downtime, billed attempts and open reservations. Check how many eligible groups a change actually filed before concluding it helped. [Offline cases](../tests/pairRecoveryPolicy.test.js) establish the policy’s behavior. Live comparisons require fresh measurements.

## Which reader should go next?

Imagine Meta has delivered four groups and Luna has yet to send any of them. With two shared workers on a full automatic run, four waiting groups reach the [advance limit](../docs/specs/paired-capacity.md#why-is-the-faster-reader-waiting). Opening another pair would reserve more work for Luna. The scheduler can give available slots to Luna as its cache and service checks allow. A Luna reply can now put a whole group into Finder. As the backlog falls, fresh pairs can enter again.

When comparing two snapshots, check which group IDs already have one verified reply, which have funded but unsent requests and which require review. A worker preparing a group can occupy a slot before the provider sees a request. The verified counts alone cannot tell you which pictures are ready.

## Which allocation actually helps?

In a synthetic level, Luna has 10,000 groups left at 120 seconds each. Meta has 17,000 at 30 seconds each. Assume one group per slot, perfect scaling up to 64, warm caches, unlimited funding, no errors and negligible filing time.

| Policy with 64 active slots | Time for both readers |
| --- | ---: |
| Fixed 32 Luna and 32 Meta | 10h 26m 00s |
| Best fixed split, 45 Luna and 19 Meta | 7h 27m 30s |
| Start at 32 each and lend idle slots | 7h 26m 00s |

For the fixed rows, round each reader’s group count up to whole waves and take the later finish. In the third row, lend slots as soon as a queue has insufficient work to fill them. If each provider caps capacity at 32, lending yields no improvement. Real requests vary in duration. Provider limits, cache admission, throttling, local memory and money constrain the result. Compare adaptive scheduling with lending before attributing a gain to tuning.

Run `python3 -B -m unittest discover -s evals -p 'test_pair_schedule_study.py' -v` for [reference examples](../evals/test_pair_schedule_study.py). These examples start after evidence classification. They do not verify providers, simulate a production archive or authorize a launch.

## Inspect a takeover

A plan can be technically sound while the live writer still owns the directory. An observation cannot promise a safe takeover. Read the original metering evidence before funding a replacement. In the private workspace, use `pair status` to distinguish work waiting for a provider from an unresolved charge. A released generation cannot resume.

| Question | Implementation | Offline check |
| --- | --- | --- |
| Which earlier groups match? | [Receipts](../src/pair/legacy.js) and [partition](../src/core/pairLegacy.js) | [Ordinary Flex import](../tests/pairLegacy.test.js) |
| How can settled groups be read again? | [Recovered charges](../src/pair/legacyReceipts.js) and [policy](../docs/specs/luna-meta-v2.md#restoring-previously-settled-work-from-a-private-recovery-directory) | [Ownership cases](../tests/pairRecovery.test.js) and [saved receipts](../tests/pairLegacyReceipts.test.js) |
| Who controls this level? | [Ownership and settlement](../src/pair/ownership.js) | [Crash and release](../tests/pairOwnership.test.js) |
| Can one reader proceed? | [Queues](../src/pair/queues.js) | [Pauses and backpressure](../tests/pairQueues.test.js) |
| Should capacity shift? | [Allocation](../src/core/pairAllocation.js) | [Measurements and fallback](../tests/pairAllocation.test.js) |
| Can the photographer start? | [Terms](../src/core/pairPolicy.js) and [launch](../src/pair/launch.js) | [Command and review gates](../tests/pairLaunch.test.js) |

[Read the launch checks](../docs/specs/luna-meta-v2.md) · [Check the operator procedure](../skills/verify-luna-meta/SKILL.md) · [See what Meta added](multiround.md#can-meta-join-an-existing-luna-run)
