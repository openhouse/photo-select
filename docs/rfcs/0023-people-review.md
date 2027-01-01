---
id: photo-select-rfc-0023
kind: research-inquiry
status: draft
stage: implemented
visibility: public-safe
sensitivity: low
canonical_path: docs/rfcs/0023-people-review.md
relations: [{type: uses_method, target: photo-select-people-snapshot, href: ../../wiki/people-snapshot.md, context: Compare two editions without changing the selection.}]
---
# RFC 0023 — What would a corrected name change?

**Implemented in the draft branch · 24 December 2026** · Production acceptance pending

## A name can change a whole group

A photographer gives a name to a previously unnamed person. A second photo in the same group already carries that label. Two distinct appearances can now put another simulated voice in the discussion for every photo in that group. A later correction can also remove a voice.

## Decision

Keep three records separate.

1. Photo Filter supplies the latest verified export plus any reviewed [asset corrections](https://github.com/openhouse/photo-filter/blob/dev/people-index-recovery/rfcs/0011-people-refresh.md). Updating a name in Photos requires a refresh upstream. The index alone cannot establish library freshness.
2. [RFC 0022](0022-selection-people-snapshot.md) pins the selection to an edition and a label policy. Keep the original labels in private evidence. Optional exact exclusions and one-step aliases change the labels used for a new selection. A tentative description can otherwise reach a prompt. A label does not establish identity or permission.
3. The [review command](../../scripts/review-people.mjs) compares that edition with a detached reading of the current index. Recompute every recorded roster using its original base and order. Report changed source evidence, effective label changes, affected groups, changed rosters and photographs without a recorded preparation separately.

## Scope of inference

Record preparation before submission. Trace possible downstream impact when a later group includes a member of an affected earlier group. Carry that warning to each subsequent level. Groups at the same level cannot influence each other through this rule.

A preparation alone cannot prove delivery, payment or filing. Unknown earlier coverage remains unknown. These counts describe possible exposure. They cannot tell us whether a photograph would have received a different decision.

## Failure and recovery

Verify the original digest, label rules, ordered filenames and group receipts. Stop the comparison on incomplete or inconsistent evidence. Keep the prior edition, original minutes, request journal, archive and every disposition intact. Leave a private report outside the photograph tree. Never spend, move photos or switch editions during review.

## Acceptance

Follow [PS4](../specs/selection-people-snapshot.md#ps4--changes-to-names) and the [operator guide](../../skills/verify-people-snapshot/SKILL.md). Check a new name, a withdrawal, a spelling correction, a duplicate within one photograph, a tentative label and an incomplete historical record. Confirm zero model requests. A person decides whether any affected groups deserve reconsideration.
