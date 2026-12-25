---
id: photo-select-paired-finder
title: Inspect paired photographs on disk
kind: method
status: draft
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-25
canonical_path: docs/specs/paired-finder.md
relations: [{type: uses_method, target: photo-select-pair-finder, href: ../../wiki/pair-finder.md, context: Browse the paired selection.}]
---

# Inspect paired photographs on disk

The [paired Finder command](../rfcs/0026-paired-finder.md) is an independent local reader. It has no model transport. It can follow an existing job without restarting it, changing its launch approval, or writing in its project. You can also run it once after a job stops.

## Start a view

Set `PAIR` to the private paired workspace that contains `plan.json`. Set `SIBLING` to an **unused directory name beside the original project**, outside the workspace. Use the checkout's Node version.

```sh
./photo-select-here.sh pair finder --workspace "$PAIR" --output "$SIBLING" --follow
```

Omit `--follow` for one snapshot. By default the volume must support native cloning. On macOS this uses the open source file and the destination directory handle. The new file has its own inode. Editing a duplicate can allocate more storage. The optional `--copy` mode writes ordinary independent copies and can cost two full image copies per completed photograph at every level. Choose it explicitly at creation and use the same mode for every refresh. Leave the reserve set in the plan available.

## Read the selection

In Finder open `_keep` and use Space for Quick Look. `_aside` contains double rejections. The numbered archive contains the incoming photograph for each filed decision. It grows during the round. Existing single-reader output stays separate.

- A photograph kept by both readers appears once in `_keep`. One keep and one aside also place it there once.
- A group with a missing vote or unresolved reader stays out. A missing local vote file is checked again on the next poll.
- `Selection progress.txt` records the last completed refresh, counts, seal status and journal offset, without filenames or curator text. Look at its timestamp. A stopped viewer can leave an older snapshot.
- The first refresh may take time. The follower sleeps 15 seconds between refreshes. Publication is per image. Compare totals after a refresh, not halfway through writing a group.
- A provisional folder is useful for browsing. The runner requires the complete parent seal before starting another round. A sealed level may also be the final cut under the configured stop rule.

## Chain of evidence

Check the plan digest and the committed journal prefix through `tip.json`. Compare the ordered membership, both decision lists, their receipt identities and the vote file. Rebuild each group's four buckets. Once sealed, verify the ordered votes, Luna proof digest, keep and aside partition and predecessor link. A later round's order must match the groups derived from the preceding keeps using the pinned policy. The runner reads those immutable identities from the archive. The viewer takes the same images from the parent Finder keeps, producing the next numbered archive and two new buckets underneath. Manual moves in Finder cannot alter the paid requests.

## Recovery

A private output marker binds the view to one plan and mode. Only one process can hold the output directory lock. Restart the same command after an interruption. It checks existing file hashes, keeps matching copies and fills gaps. Cold verification can take time on a large project. During one process, previously checked file generations are reused. A periodic audit and each newly sealed cut recheck the full tree. Damaged input generations, altered copies, unexpected bucket files, symlinks, duplicate membership and inadequate space stop the viewer. Preserve conflicts for inspection and use a fresh sibling for a clean reconstruction. Work on edits in another folder. A Finder failure never triggers a new model request or releases a hold.

## Verification

Run the [focused checks](../../tests/pairFinder.test.js) with `npm run evals:finder` and the [operating checklist](../../skills/verify-paired-finder/SKILL.md). On macOS check the native clone case as well as the portable copy fixtures. Keep private operational receipts outside the repository.
