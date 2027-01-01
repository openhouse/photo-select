---
id: photo-select-image-preparation
title: Where is the time going before a request?
kind: method
status: draft
visibility: public-safe
sensitivity: low
last_reviewed: 2027-01-01
canonical_path: wiki/hardware-aware-preparation.md
relations: [{type: uses_method, target: photo-select-hardware-preparation, href: "../docs/specs/hardware-aware-preparation.md", context: "Choose a local profile."}, {type: uses_method, target: photo-select-pair-progress, href: "sustained-throughput.md", context: "Inspect service delays."}, {type: uses_method, target: photo-select-pair-finder, href: "pair-finder.md", context: "Verify filing."}]
---

# Where is the time going before a request?

Look at the ready count, JPEG latency and image slots together. Four busy image slots with no ready groups suggest local preparation is still limiting progress. A full ready queue with a long wait for responses points downstream. A hit here means a local image was reused. Provider prompt reuse is measured separately.

```mermaid
flowchart LR
  A[Verified original] --> B{Committed JPEG?}
  B -->|yes| C{Cache bytes match?}
  B -->|no| D[Render within pool]
  C -->|no| D
  C -->|yes| E[Restore input order]
  D --> F[Check commitment]
  F --> E
  E --> G[Check each request and reservation]
  G --> H[Independent readers]
  H --> I[Verified votes and Finder filing]
```

Read [the operating limits](../docs/specs/hardware-aware-preparation.md) and [the scheduling guide](sustained-throughput.md). Check one [physical filing](pair-finder.md) against its archive before interpreting a high preparation rate as more completed work.

If the first hardware release stopped while reading the installed profile, check the [linked correction](../docs/specs/hardware-aware-preparation.md) before interpreting an empty queue. A process ID alone cannot establish that new work was admitted.
