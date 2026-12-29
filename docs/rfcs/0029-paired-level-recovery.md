---
id: photo-select-rfc-0029
title: Automatic recovery for paired photo selection
kind: research-inquiry
status: draft
stage: proposed
rfc: "0029"
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-29
canonical_path: docs/rfcs/0029-paired-level-recovery.md
relations: [{type: uses_method, target: photo-select-paired-level-recovery, href: ../specs/paired-level-recovery.md, context: Check the proposed recovery contract.}]
---

# RFC 0029 · Automatic recovery for paired photo selection

**Proposed for paired Finder runs.** A photographer should be able to leave a level running overnight. When the ordinary queue empties, Photo Select should recover saved decisions, wake up when a retry is due and explain any issue that still needs a person.

## What happened

A second reading cleared 118 of 123 held groups. In each of the other five, the affected reader made the same filename error twice and returned nine exact names. Choosing between whole readings would change the destination of nine photographs. Separately, 1,199 earlier attempts lacked final prices even though verified readings had replaced them.

## Start once

Add `--level-recovery auto` to the usual command. Keep `--retry-limit N` as the cumulative allowance for extra readings. Without a grant, use local recovery only. Record the rules, accounts and spending authority in the plan. Apply them across restarts and levels. Existing jobs keep their rules until a drained, single-writer upgrade previews the changes and records approval. Never expand a limit during recovery.

## Give each photograph a short label

For a new group of ten, map `P01.jpg` through `P10.jpg` to original filenames, image IDs and byte digests. Use fewer labels for a smaller group. Bind it to the request, reader and roster. Keep dates and people tags available to the curators. Require each label exactly once. Restore filenames for display and filing. Preserve the original discussion and reply. Keep the old format for existing requests.

## Recover while the job runs

1. On receipt, restart and queue drain, replay saved replies first. Keep each valid reader’s vote. Continue unrelated work.
2. For old replies, a single missing `_<11 digits>_o` token or up to three altered fractional timestamp digits may qualify. Require two verified attempts to agree on the damaged label and its vote. Check the [contract](../specs/paired-level-recovery.md) for a unique group target and conflicting files across the archive. Save the evidence and replay the complete designated replacement. Never mix rows from different attempts. Hold any ambiguous match for review.
3. When authorized, retry only the affected reader, once, on the original group. This includes an eligible first label error. A prior parse repair or replacement uses that opportunity. Check for late replies before reserving and sending. Count every attempt against its applicable limits. Back off with jitter and honor provider delays. Sleep until the next eligible retry. Pause a restricted account until cleared.
4. After recovery, validate both complete ballots. Keep a photograph if either reader chose it. File it aside only if both did. A missing vote stays open.

## Carry the cost forward

Allow a superseded attempt with an unknown charge to cross a level boundary only with a verified successor, no live sender and its full upper bound still reserved. Count it once against the reader and the job, including the request. Add known costs, other commitments and the worst case for new work, including repairs. Check all limits before dispatch.

The level receipt lists open charges separately. Append later billing evidence against the original attempts. Never rewrite an edit, report a reservation as a payment or credit the live budget after settlement. Unbounded exposure or insufficient headroom pauses affected paid work. Local recovery continues.

## Close the folder

Under the writer lock, rescan for additions. Back them up before review and include them in the level. Verify the level archive, an empty source and one correct destination per admitted photograph. Require complete paired decisions and no pending writes. Seal once. After a mixed cut, continue from `_keep` with the next numbered backup and the same settings, subject to existing stop rules. By default an all-keep or all-aside cut ends selection.

Report “selection complete, billing pending” when only charges remain. Show filed percentage, ETA, groups waiting by reason, next wake time, known cost, outstanding reserves and forecast. When intervention is necessary, name the smallest action that can unblock the job. Never report a held level as complete.

## Release

Run the offline examples, then prove crash recovery, late replies, billing reconciliation and folder rollover in a disposable project with simulated providers. Compare a read-only preview with reviewed outcomes before enabling paid recovery. Roll back by draining and disabling new recovery work while preserving every receipt and reservation.
