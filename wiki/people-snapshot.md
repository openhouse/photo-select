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
relations: [{type: related_to, target: photo-select-rfc-0022, href: ../docs/rfcs/0022-selection-people-snapshot.md, context: Review the proposed selection snapshot.}]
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
```

[Photo Filter](https://github.com/openhouse/photo-filter/blob/56a89cbe6b8f15da331ba1a1bfd5b1e4db30290e/rfcs/0010-durable-people-index.md) owns the export index. [RFC 0022](../docs/rfcs/0022-selection-people-snapshot.md) assigns the selection its own copy. The [evaluation](../evals/people-snapshot.mjs) models recovery in memory and checks the existing prefetcher against the shared page. The [two-repository check](../evals/check-people-interoperability.mjs) connects the real client and service in memory with a synthetic export. Use the [spec](../docs/specs/selection-people-snapshot.md) and [operator checks](../skills/verify-people-snapshot/SKILL.md) to distinguish proposed behavior from production evidence.
