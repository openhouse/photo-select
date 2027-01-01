---
id: photo-select-pair-progress
title: Where does the next group wait?
kind: method
status: draft
visibility: public-safe
sensitivity: low
last_reviewed: 2027-01-01
canonical_path: wiki/sustained-throughput.md
relations: [{type: uses_method, target: photo-select-image-preparation, href: "hardware-aware-preparation.md", context: "Inspect the image pool."}, {type: uses_method, target: photo-select-sustained-throughput, href: "../docs/specs/sustained-throughput.md", context: "Interpret the adaptive measurements."}, {type: uses_method, target: photo-select-pair-scheduling, href: "pair-scheduling.md", context: "Follow both readers."}, {type: uses_method, target: photo-select-pair-finder, href: "pair-finder.md", context: "Check physical filing."}]
---

# Where does the next group wait?

[Image preparation](hardware-aware-preparation.md) explains the image slots and verified JPEG counts.

The photographer sees a stalled percentage. First look at which reader still owes a decision. If Meta is done, a verified Luna vote may immediately complete a group. A Luna request in flight still occupies a slot. A photograph becomes visible in its next folder after the decisions have been joined and filed.

```mermaid
flowchart TD
  source[Eligible group with pinned inputs] --> prepare[Bounded local preparation]
  prepare --> ram[Disposable ready queue]
  ram --> gate[Recheck ownership, hashes, budget and receipts]
  ram -->|pressure or restart| discard[Drop local copy]
  discard --> source
  gate -->|missing Luna vote| luna[Luna]
  gate -->|missing Meta vote| meta[Meta]
  gate -->|saved evidence| receipt[Verified votes]
  luna --> receipt
  meta --> receipt
  luna -->|transient| service[Reader health and existing recovery rules]
  meta -->|transient| service
  service -->|eligible work only| gate
  receipt --> join[Join decisions and file once]
  join --> level[Pass a mixed keep folder to the next level]
```

| Observation | What to check |
| --- | --- |
| Ready queue empty, free worker slots, local wait growing | Compare read, render, serialization and preflight timing. A larger worker ceiling alone may have no effect. |
| Ready queue full, one provider paused | Read its cache gate, deadline, funding and backlog. Extra rendering adds memory here. |
| One reader completed, another still sending | Follow unpaired groups. Waiting and held votes have different recovery rules. |
| Both providers idle during startup | Check the journal and archive scan. Startup verification has its own progress counter. |
| Throughput improved | Compare matched windows for filed photographs, repeats, holds and cost before changing defaults. |

Follow [the specification](../docs/specs/sustained-throughput.md), [paired scheduling](pair-scheduling.md) and [Finder filing](pair-finder.md). The [experiment](../evals/paired-throughput.mjs) explores scheduler choices without private data. The [request test](../tests/pairRequestEquivalence.test.js) checks what each model would actually receive.
