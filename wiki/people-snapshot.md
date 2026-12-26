---
id: photo-select-people-snapshot
title: Who joined the discussion?
kind: method
status: draft
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-24
canonical_path: wiki/people-snapshot.md
summary: Trace one tag from a verified export to a frozen group roster.
relations: [{type: related_to, target: photo-select-rfc-0022, href: ../docs/rfcs/0022-selection-people-snapshot.md, context: Review the selection snapshot.}, {type: related_to, target: photo-select-rfc-0023, href: ../docs/rfcs/0023-people-review.md, context: Trace the effect of corrections.}]
---
# Who joined the discussion?

In the [synthetic page](../evals/people-page.json), Robin appears on two photos. Ash appears on one. Only Robin joins the simulated panel. Losing the second record can change the discussion of the third photograph even though it has no names.

```mermaid
flowchart LR
  A[Verify Photo Filter pages] --> B{Complete coverage?}
  B -->|outage| C[Wait and reconnect] --> A
  B -->|unresolved| D[Private review]
  B -->|yes| E[Seal selection snapshot]
  E --> F[Freeze group roster] --> G[Check request and filing receipts]
  E --> H[Reuse for later rounds]
  E --> I[Compare privately]
  J[Reviewed Photo Filter changes] --> I
  F --> I
  I --> K[Check affected groups and later rounds]
  K --> L[Photographer decides what merits another look]
```

[Photo Filter](https://github.com/openhouse/photo-filter/blob/d71bc053df5bb2ac4f433f1215b219bd018ea590/rfcs/0010-durable-people-index.md) owns the export index. [RFC 0022](../docs/rfcs/0022-selection-people-snapshot.md) assigns the selection its own copy. The [evaluation](../evals/people-snapshot.mjs) models recovery in memory and checks the existing prefetcher against the shared page. The [two-repository check](../evals/check-people-interoperability.mjs) connects the real client and service in memory with a synthetic export. Use the [spec](../docs/specs/selection-people-snapshot.md) and [operator checks](../skills/verify-people-snapshot/SKILL.md) to distinguish offline verification from production evidence.

## How a correction travels

[Photo Filter’s reviewed UUID changes](https://github.com/openhouse/photo-filter/blob/dev/people-index-recovery/rfcs/0011-people-refresh.md) provide a new reading. The [selection](../src/selectionPeople.js) stays on its [verified edition](../src/peopleSnapshot.js). [RFC 0023](../docs/rfcs/0023-people-review.md) and the [review command](../scripts/review-people.mjs) show how to compare them.

Suppose Robin’s second tag is withdrawn. The proposed roster loses a voice. Every member of the prepared group merits review, including a photograph of an empty room. A later group containing that room may also be affected. The report cannot say how the decision would have changed. [CLI checks](../tests/selectionCli.test.js) keep review separate from filing.

## Where time goes

Use the [offline pipeline](../evals/people-pipeline.mjs) to test lookup volume and restarts. Use [Flex observations](../scripts/flex-performance.mjs) and [filing checks](../tests/flexPerformance.test.js) for real completion rates. Metadata verification, cached prompt tokens and decisions on disk measure different work.

The [two-album HTTP test](../evals/people-http.mjs) carries a withdrawal into a fresh edition, then stops the server and reopens the older edition. A missing marker never grants permission to replace the original data.

The [interval checks](../tests/flexOverlap.test.js) explain why the worker setting alone cannot establish throughput. A request that starts and finishes inside another request contributes to overlap. A call still awaiting a response is absent from this calculation. Folder membership is a placement estimate that can change in later rounds.
