---
id: photo-select-rfc-0026
title: Browse every paired cut in Finder
kind: research-inquiry
status: draft
stage: implemented
rfc: "0026"
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-25
canonical_path: docs/rfcs/0026-paired-finder.md
relations: [{type: uses_method, target: photo-select-paired-finder, href: ../specs/paired-finder.md, context: Verify the Finder handoff.}]
---

# RFC 0026 · Browse every paired cut in Finder

25 December 2026 · Photo Select · Implemented in the local [paired Finder command](../specs/paired-finder.md)

## Why this belongs in the workflow

A photographer can open a keep folder between readings, compare frames in Quick Look and carry the collection to another editor. The next reading should contain exactly those photographs. A webpage is useful for comparing votes but it cannot serve as an ordinary directory of photographs.

## Decision

Add a local `pair finder` command. It can catch up from saved decisions and follow a live selection. The paired runner stays the sole owner of model work, original inventory, group order, billing and final level membership. The Finder command writes only to its own private sibling tree on the same disk. Existing single-reader folders and paid workspaces remain intact. Stop or restart the file command independently, with no credentials, requests, prompt changes or replay.

For a project named Show, choose an unused sibling such as Show — Luna + Meta. Give every level ordinary image files under its incoming directory.

```text
Show — Luna + Meta/
  _level-001/
  _aside/
  _keep/
    _level-002/
    _aside/
    _keep/
```

The first archive grows with completed pairs. Within each round, preserve the incoming photograph and put one independent copy in the appropriate bucket. Either keep vote advances the photograph once. Two aside votes set it aside. A missing result, disputed group or image hold supplies no vote. Keep the parent selection intact when creating descendants. Store operational receipts outside the image buckets.

## One handoff

Read a verified, committed journal prefix, compare each joint receipt with its vote file and recompute membership from both sets of decisions. Reject duplicate identities, foreign files, invalid roots, altered content or broken parentage. The paired runner already shuffles the preceding sealed keep IDs into new groups with the same settings and each group's own eligible additional curators. Retain this rule. For every descendant require exact equality of the parent keep IDs and child input IDs. Use the parent's verified Finder keeps for the next Finder archive. An edit in Finder cannot silently change the paid selection.

Keep the live tree visibly provisional until a complete level seal and physical membership agree. A local interruption can leave a partial tree. Catch up from committed receipts, reuse verified files and restore missing copies without replacing an existing photograph. Block conflicting or ambiguous files for inspection. Support demand-driven refresh and continuous follow. Closing Finder has no effect on the job.

## Custody and cost

Use native copy-on-write clones on APFS with a distinct inode. Reject links, aliasing, changed source generations, a second writer or a destination inside an input. Respect the storage reserve. Fail closed if cloning is unsupported unless an operator explicitly requests ordinary copies. Keep metadata private and report aggregate progress. No export to Git, remote service or Photos library. A Finder failure must never stop a paid reader or release a hold.

## Evidence for rollout

1. Fail tests for disagreement, pending work, interrupted publication, tampering, restart and a second cut before implementing.
2. Exercise synthetic fixtures, the repository suite and knowledge checks. Verify both file independence and exact membership against saved votes.
3. On an active project attach the local reader to the existing workspace. Confirm the original writer and tab, a growing Finder selection, and a reconciled checkpoint. Distinguish a caught-up snapshot from a final cut.
4. Roll back by stopping only the Finder command. Retain its private tree for inspection. No deletion, source changes or paid restart is required.
