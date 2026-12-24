---
id: photo-select-rfc-0024
title: Give each photograph a second reading
kind: research-inquiry
status: draft
stage: proposed
implementation: Version 1 is opt-in. Version 2 and full-run acceptance are pending.
rfc: "0024"
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-24
canonical_path: docs/rfcs/0024-luna-meta.md
summary: Let Meta catch up on verified Luna work and minimize the time to finish each level.
decision_owner: Jamie Burkart
relations: [{type: uses_method, target: photo-select-multiround, href: ../../wiki/multiround.md, context: Trace the extra photographs.}, {type: related_to, target: photo-select-rfc-0020, href: 0020-multiround-selection.md, context: Test the value of a second reading.}, {type: uses_method, target: photo-select-pair-scheduling, href: ../../wiki/pair-scheduling.md, context: Compare schedules and verify handoff.}]
---

# RFC 0024 · Give each photograph a second reading

## Revision 2 · Proposed

Imagine Luna set aside a photograph on Monday. On Thursday Meta sees it with the same nine neighbors, without seeing Luna’s answer. Meta keeps it. The photograph advances once, and the editor can read both discussions.

Give Luna Max and Meta Xhigh the same assignments. Let either finish first. **Advance every photograph that either keeps. Set one aside only when both agree.**

[Version 1](https://github.com/openhouse/photo-select/blob/6fbf6e7070748f5fe4df7cbc14af08745a9ef121/docs/rfcs/0024-luna-meta.md) waits for both replies per worker and requires a complete closed level for reuse. This revision proposes independent queues, group-by-group reuse and a reviewed launch from Level 1.

## Why start at the first cut?

[Saved votes on 500 photographs](../../wiki/multiround.md) used 304 Astra Max selections as the reference.

| Reading | Kept | Astra picks recovered | Base USD per 40 |
| --- | ---: | ---: | ---: |
| Luna Max | 310 (62.0%) | 252 (82.9%) | $0.0703 |
| Meta Xhigh | 274 (54.8%) | 222 (73.0%) | $0.0255 |
| Either keeps | 344 (68.8%) | 268 (88.2%) | $0.0957 |

Starting Meta at Level 2 excludes all 34 additions, including 16 Astra picks. Review all 34. Agreement measures overlap. Editorial value and later-round cost remain open.

## Keep the work we can prove

Audit the full archive across earlier orders, moves, repairs and settlements. Drain the old writer at an approved handoff, prevent its restart or descent, then give one coordinator exclusive control. Luna can continue unfinished work while Meta catches up.

- **Verified Luna Max group** — Preserve its reply. Send Meta the complete original group, including asides.
- **Proven unsent** — Schedule each missing reader once.
- **Incompatible or regrouped** — Preserve the history. Price a fresh paired reading for explicit approval.
- **Uncertain, missing or conflicting evidence** — Hold the affected groups and reserve possible charges. Reconcile before replacement.

Verify each receipt against its original request. Require proof of equivalent photographic instructions, ordered image bytes, context, people tags and curator roster. Matching effort alone is insufficient. Account for every archive ID exactly once.

## Run independently

Freeze each assignment once. Give OpenAI Flex (`gpt-6-luna`, `max`) and Meta direct (`muse-ember-1.1`, `xhigh`) separate queues. Keep completed work on disk. Either reader may finish the level while the other trails, within approved limits.

Reserve missing requests and allowed repairs together. Save intent before sending. Preserve each reply independently. Never automatically repeat an uncertain charge. Join verified votes as they arrive. Only a complete level may feed the next one. Regroup the combined keeps and repeat under the approved stop rules.

## Optimize time to the last verified decision

Start by lending idle capacity to the other reader. Compare adaptive allocation with that baseline and a fixed split. Use measured completions at each concurrency, remaining work, throttling, cache reuse, host pressure and cost. Change future assignments only. Fall back when the evidence is weak. An early finish by one reader is fine.

## What makes Go available?

One private plan must show coverage, exceptions, reuse, new requests, prior spend, exposure, limits and projected time. Prove restart safety, test both providers under a bounded approval and complete the [blind editorial check](0020-multiround-selection.md). Preserve qualifying pilot work.

Only a matching, approved, ready plan may offer one full-run command. Otherwise show the blocking evidence and the next action. A design review grants no spending or transfer authority.

[Launch requirements](../specs/luna-meta-v2.md) · [Scheduling examples](../../wiki/pair-scheduling.md) · [Operator guide](../../skills/verify-luna-meta/SKILL.md)
