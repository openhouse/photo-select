---
id: photo-select-pair-finder
title: Which photographs will the next round see?
kind: method
status: draft
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-25
canonical_path: wiki/pair-finder.md
summary: Find the pending photographs, the complete first cut and the photographs still advancing.
relations: [{type: uses_method, target: photo-select-pair-recovery, href: pair-recovery.md, context: Check why a filed group may still block descent.}, {type: uses_method, target: photo-select-people-snapshot, href: people-snapshot.md, context: Verify the roster for new photographs.}, {type: related_to, target: photo-select-rfc-0026, href: ../docs/rfcs/0026-paired-finder.md, context: Read the design decision.}, {type: uses_method, target: photo-select-paired-finder, href: ../docs/specs/paired-finder.md, context: Check the folder rules.}, {type: uses_method, target: photo-select-pair-scheduling, href: pair-scheduling.md, context: Follow both readers.}, {type: uses_method, target: photo-select-apfs-clone-verification, href: apfs-clone-verification.md, context: Check file independence and storage sharing.}]
---

# Which photographs will the next round see?

Imagine that Luna sets a photograph aside and Meta keeps it. When both decisions have been verified, you see the photograph in `_keep`. The next morning you look again and it is gone. Where should you look?

## Follow one frame

At the start of a level, Photo Select backs up **every incoming photograph**. You can see each one in the numbered archive while the [two readers](pair-scheduling.md) are still deliberating. The file directly in the active folder is the working copy. Use Space in Finder to inspect it. Make any edits elsewhere.

| Place under the working root | What happened to this photograph |
| --- | --- |
| `_level-001/` | It entered the first cut. Its [independent copy](apfs-clone-verification.md) stays here. |
| `_keep/` | The first joint decision advanced it once. |
| `_keep/_level-002/` | The next cut began here. The archive preserves every first-round keep even as files move again. |
| `_keep/_aside/` | Both readers set this photograph aside in the second cut. |

If you want to find **all the first-round keeps**, open `_keep` at the end of the first cut. After the second archive is ready, open `_keep/_level-002`. That archive will also include any additions made directly to the second cut. The sealed list of first-round keep IDs in the private workspace distinguishes the two.

```mermaid
flowchart TD
    A[Active folder] --> B[Archive every input for this level]
    B --> C{Both votes verified?}
    C -->|Pending or held| D[Leave the file in place]
    C -->|Yes| E{Either reader kept it?}
    E -->|Yes| F[Move to _keep]
    E -->|No| G[Move to _aside]
    F --> H{All files and receipts accounted for?}
    G --> H
    H -->|Waiting| D
    H -->|New arrival| B
    H -->|Yes| I{Both destinations used?}
    I -->|Yes| J[Descend into _keep]
    J --> A
    I -->|No| K[Finish]
```

A [recovered decision](pair-recovery.md) can count even when the discussion needs review. A filed group may still have an unresolved charge. Check the journal before treating an empty active folder as a finished cut.

## What if another photograph arrives?

Add a new file directly to the active folder while the level is open. Use a new filename. Existing groups keep their order. The [intake procedure](../docs/specs/paired-finder.md#late-photographs) preserves the new file locally, checks the [people information](people-snapshot.md) and requires approval before sending it to either reader. Earlier decisions stay intact.

## Check the count

Count photographs **directly** in the active folder and its two destinations. While a level is open, after archiving and between moves, their sum should equal the numbered archive count. For example, 20 archived, 6 kept and 4 aside leaves 10 photographs waiting. Never add the archive count to the working total. Once descent begins, the child folder's counts take over.

A [paired working folder](../src/finder/working.js) moves real files. The [runner](../src/pair/runner.js) checks the paired votes and closes the level before the [grouping rules](../src/core/pairedPlan.js) shuffle its keeps. The older [Finder viewer](../scripts/pair-finder.mjs) only displays filed decisions and leaves its parent selections in place. Keep its directory separate.

[Design decision](../docs/rfcs/0026-paired-finder.md) · [Folder rules](../docs/specs/paired-finder.md) · [Operator checks](../skills/verify-paired-finder/SKILL.md) · [Working files](../tests/pairWorking.test.js) · [Additions](../tests/pairIntake.test.js) · [Earlier viewer](../tests/pairFinder.test.js)
