---
id: photo-select-rfc-0024
title: Give each photograph a second reading
kind: research-inquiry
status: draft
stage: implemented
implementation: Opt-in paired workflow implemented. Live provider and editorial acceptance pending.
rfc: "0024"
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-24
canonical_path: docs/rfcs/0024-luna-meta.md
summary: Let Luna Max and Meta Xhigh judge the same groups independently and advance their combined keeps.
decision_owner: Jamie Burkart
relations: [{type: uses_method, target: photo-select-multiround, href: ../../wiki/multiround.md, context: Trace the extra photographs.}, {type: related_to, target: photo-select-rfc-0020, href: 0020-multiround-selection.md, context: Test the value of a second reading.}]
---

# RFC 0024 · Give each photograph a second reading

## Implementation addendum · 24 December 2026

The opt-in `pair` command now supports `audit`, `plan`, `run`, `status` and `resume`. The [current contract](../specs/luna-meta.md) and [review guide](../../skills/verify-luna-meta/SKILL.md) supersede the availability and adapter notes in the original proposal below. Start with a [read-only audit](../../wiki/multiround.md#can-meta-join-an-existing-luna-run). Confirm the entire original level before reusing Luna work. A fresh start on survivors excludes earlier asides.

[Workflow tests](../../tests/pairWorkflow.test.js) use synthetic inputs and simulated replies. Live paired acceptance and blind editorial review remain open. This implementation grants no transfer or spending authority.

## Original proposal

**Proposal.** Give Luna Max and Meta Xhigh the same ten photographs. Let each deliberate independently. Advance a photograph once if either keeps it. Set it aside only if both do. Leave single-model runs unchanged.

Imagine a quiet frame at the edge of a meeting. Luna passes over it. Meta keeps it. At the next cut the frame gets new neighbors and two fresh readings. The photographer can still open both original discussions and see why it survived.

## What we measured

[Replay of 500 photographs](../../wiki/multiround.md) in 50 matched groups. Astra 6.3 Max kept 304.

| Reading | Kept | Astra picks recovered | Base USD per 40 |
| --- | ---: | ---: | ---: |
| Luna Max | 310 (62.0%) | 252 (82.9%) | $0.0703 |
| Meta Xhigh | 274 (54.8%) | 222 (73.0%) | $0.0255 |
| Either keeps | 344 (68.8%) | 268 (88.2%) | $0.0957 |

Meta added 34 frames, including 16 of Luna’s 52 misses. The other 18 deserve a look too. The pair missed 36 Astra picks. First-pass base cost rose 36% at observed cache rates. These figures measure agreement on saved decisions. The [study](../specs/multiround-study.md) flags seven discussions across all three Meta efforts. A usable vote for analysis can still fail the production checks.

## One plan for both readers

Proposed interface, unavailable today. Start with a local preview that spends nothing.

    photo-select pair plan --dir "$SOURCE" --workspace "$PAIR" --level 1 --basis adopt-luna

Choose `fresh` for two new readings. A separate `pair run` requires the approved plan digest and spending limits. `pair status` shows each reader’s progress, holds, spend and the four vote counts. `pair resume` continues from durable receipts.

Use one verified archive and a private sibling workspace. For fresh work, shuffle once per level and keep the short final group. Freeze each group once, including order, prepared images, context, people tags and curator roster. Send the same content to OpenAI Flex (`gpt-6-luna`, `max`) and Meta direct (`muse-ember-1.1`, `xhigh`). Neither sees the other’s answer. Meta currently has a study adapter only.

## Joining an existing Luna run

Wait for a closed level and an exclusive handoff. Reconstruct every original group, including asides. Reuse a whole Luna group only when its inputs, settings and validated result match exactly. Give Meta the entire original group. Showing only Luna’s asides changes the comparison.

Report earlier efforts, missing evidence and changed groups as holds. Offer a separately approved fresh replay or start pairing at the next level from Luna’s sealed keeps. That later start cannot recover earlier asides. Leave the original run intact.

## When a reader stops

Reserve both readers’ costs together before dispatch. Save each reply independently. Missing, invalid or uncertain work holds its group. Preserve the good reply, continue independent work within limits and reconcile before any replacement. Never repeat an uncertain charge automatically.

One writer records both votes and files each photograph once. Only a complete level can advance. Regroup the joint keeps and repeat within the approved limits and existing stop rules. Keep every earlier reason available.

## Decision before rollout

Implement the [paired-run contract](../specs/luna-meta.md) behind an opt-in command. Prove restart safety offline. Then use [RFC 0020](0020-multiround-selection.md) to compare Meta’s additions with an equal number of random additions under blind review. That pilot starts with Luna’s survivors. Before adoption, test pairing from the first cut on untouched groups against Luna alone and the same random control. Agree on editorial gain, cost and review limits in advance. This proposal authorizes no spending or transfers.
