---
id: photo-select-pair-scheduling
title: Can Meta catch up with Luna?
kind: method
status: draft
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-24
canonical_path: wiki/pair-scheduling.md
summary: Check an interrupted level, reuse verified groups and compare independent schedules.
relations: [{type: related_to, target: photo-select-rfc-0024, href: ../docs/rfcs/0024-luna-meta.md, context: Review the proposed takeover.}, {type: uses_method, target: photo-select-multiround, href: multiround.md, context: Account for the first-cut asides.}, {type: related_to, target: photo-select-rfc-0021, href: ../docs/rfcs/0021-rolling-flex.md, context: Preserve Flex recovery and admission.}]
---

# Can Meta catch up with Luna?

[Revision 2](../docs/rfcs/0024-luna-meta.md) proposes this workflow. Today the [group worker](../src/pair/runner.js) waits for both answers. The [importer](../src/pair/adopt.js) expects a closed, compatible level. Keep the current process in charge until an authorized handoff is available.

## One photographer, two queues

Suppose Luna has finished four groups. The first has exact evidence, the second used a different effort, the third was settled across two attempts and the fourth lacks a verified reply. Check the settlement and preserve all four histories. Meta can start with the first group. The second needs a costed decision. The remaining groups need evidence before reuse. The ordinary [Flex request builder](../src/providers/openai-batch.js) and [paired request builder](../src/core/pairWire.js) can differ even at Max.

```mermaid
flowchart TD
    A[Full archive and all prior orders] --> B[One verified handoff]
    B --> C{Evidence for each assignment}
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

## Which allocation actually helps?

In a synthetic level, Luna has 10,000 groups left at 120 seconds each. Meta has 17,000 at 30 seconds each. Assume one group per slot, perfect scaling up to 64, warm caches, unlimited funding, no errors and negligible filing time.

| Policy with 64 active slots | Time for both readers |
| --- | ---: |
| Fixed 32 Luna and 32 Meta | 10h 26m 00s |
| Best fixed split, 45 Luna and 19 Meta | 7h 27m 30s |
| Start at 32 each and lend idle slots | 7h 26m 00s |

For the fixed rows, round each reader’s group count up to whole waves and take the later finish. In the third row, lend slots as soon as a queue has insufficient work to fill them. If each provider caps capacity at 32, lending yields no improvement. Real requests vary in duration. Provider limits, cache admission, throttling, local memory and money constrain the result. Compare adaptive scheduling with lending before attributing a gain to tuning.

Run `python3 -B -m unittest discover -s evals -p 'test_pair_schedule_study.py' -v` for [reference examples](../evals/test_pair_schedule_study.py). These examples start after evidence classification. They do not verify providers, simulate a production archive or authorize a launch.

[Read the proposed launch checks](../docs/specs/luna-meta-v2.md) · [Check the operator procedure](../skills/verify-luna-meta/SKILL.md) · [See what Meta added](multiround.md#can-meta-join-an-existing-luna-run)
