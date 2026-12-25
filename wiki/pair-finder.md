---
id: photo-select-pair-finder
title: Which photographs will the next round see?
kind: method
status: draft
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-25
canonical_path: wiki/pair-finder.md
summary: Follow a frame from two decisions into a Finder folder and the next round.
relations: [{type: related_to, target: photo-select-rfc-0026, href: ../docs/rfcs/0026-paired-finder.md, context: Read the design decision.}, {type: uses_method, target: photo-select-paired-finder, href: ../docs/specs/paired-finder.md, context: Check the folder rules.}, {type: uses_method, target: photo-select-pair-scheduling, href: pair-scheduling.md, context: Follow both readers.}, {type: uses_method, target: photo-select-apfs-clone-verification, href: apfs-clone-verification.md, context: Check file independence and storage sharing.}]
---

# Which photographs will the next round see?

Imagine a frame that Luna sets aside and Meta keeps. Once [both readers](pair-scheduling.md) finish the group and their saved decisions agree with the vote record, the photograph appears once in `_keep`. If both readers set it aside next time, you can still find it in the first cut.

## Browse while the readers work

In a separate shell in the Photo Select checkout, set `PAIR` to the existing paired workspace and `SIBLING` to a new private folder beside the source on the same volume. Keep the old single-model folders intact.

```sh
./photo-select-here.sh pair finder --workspace "$PAIR" --output "$SIBLING" --follow
```

Open `$SIBLING/_keep` in Finder and press Space on a photograph for Quick Look. Omit `--follow` for a snapshot. The [Finder command](../scripts/pair-finder.mjs) works from local records. You can stop it independently and use the same paths to catch up without another model request.

```mermaid
flowchart TD
    A[Group in the journal] --> B{Both votes verified?}
    B -->|Pending or held| C[Leave the group out]
    B -->|Yes| D[Preserve the incoming frames]
    D --> E{Did either reader keep this frame?}
    E -->|Yes| F[_keep]
    E -->|No| G[_aside]
    F --> H[Check membership against the completed level]
    G --> H
    H -->|Another round begins| I[Match parent keeps to child inputs]
    I --> J[_keep/_level-002]
```

## Trace one frame across the first two rounds

| Where to look under the sibling folder | What the frame tells you |
| --- | --- |
| `_level-001/` | Its group has paired results. This archive grows as groups finish. |
| `_keep/` | One or both readers selected it in round one. |
| `_keep/_level-002/` | It entered the next collection. |
| `_keep/_aside/` | Both readers set it aside in round two. |

Count only the photographs directly inside each folder. A recursive count includes the same selection at several stages. On a complete level, the two buckets cover the incoming set exactly once. A caught-up view can still have pending or held groups.

The [runner](../src/pair/runner.js) records the final membership in `seal.json`. If selection continues, the [grouping rules](../src/core/pairedPlan.js) shuffle those keep IDs. The Finder command checks that the next round contains exactly that set. Moving a file in Finder cannot change a paid decision.

## If a photograph appears to be missing

Check the group for a pending reader or hold, then check how far the Finder command has progressed. A missing copy can be recreated from verified evidence. Preserve conflicting files for inspection. Make edits in a separate working folder. The default requires [independent clones](apfs-clone-verification.md). Choose `--copy` only when prepared to allocate space for ordinary copies.

[Design decision](../docs/rfcs/0026-paired-finder.md) · [Folder rules](../docs/specs/paired-finder.md) · [Operator checks](../skills/verify-paired-finder/SKILL.md) · [Synthetic tests](../tests/pairFinder.test.js)
