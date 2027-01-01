---
id: photo-select-paired-finder
title: Inspect paired photographs on disk
kind: method
status: draft
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-28
canonical_path: docs/specs/paired-finder.md
relations: [{type: uses_method, target: photo-select-pair-reading, href: ../../wiki/pair-reading.md, context: Predict the votes before the reveal.}, {type: uses_method, target: photo-select-paired-recovery, href: paired-recovery.md, context: Verify recovered decisions and original files.}, {type: uses_method, target: photo-select-pair-finder, href: ../../wiki/pair-finder.md, context: Browse the paired selection.}]
---

# Inspect paired photographs on disk

Use a **working directory** to see what is waiting, what advanced and which photographs entered each cut. The paired selector owns this directory. For older jobs that only need a copy of completed decisions, use the [separate viewer](#earlier-viewer) instead. Never use the same directory for both.

## Start a working directory

From the checkout run `nvm use`. Set `PAIR` to the absolute path of the private paired workspace. Choose `WORKING` as a new absolute path beside the original source directory, on the same volume. Keep it outside Git, the workspace and existing selection folders. Use an owner-only directory without symlinks. Keep the source and any previous viewer output intact.

For a fresh recursive v2 plan starting at Level 1, follow [the original launch procedure](luna-meta-v2.md). The plan must allow recursion (more than one round). When it is ready, append `--working-root "$WORKING"` to its approved **pair run** command. This selects the physical stopping rule below in place of the numerical target and round count. All transfer, privacy, ownership, service and cost checks still apply. A paused job resumes with **pair resume** and the same approval and terms. The working directory stays bound. Never point a new selection at a child folder of an existing run.

### Prepare a large collection locally

Before first activation, the [staging command](../../scripts/pair-stage.mjs) can run while the previous selector is still reading. It takes no provider credentials. It copies the complete planned inventory, including held photographs, into the working root and its `_level-001` archive. On APFS each file gets a distinct inode and initially shares storage. A second copy on the same volume protects against a misplaced working file. Protect against disk loss separately.

```sh
node scripts/pair-stage.mjs --workspace "$PAIR" --working-root "$WORKING"
```

Keep the disk reserve available. On interruption repeat the staging command with the same paths. It checks saved file generations and verifies uncheckpointed copies. After activation, always use the selector’s resume command. Only the selector reconciles prior votes and moves the staged files.

### Upgrade a running Level 1 plan

The upgrade command applies only to the reviewed 256-worker transport recovery release. Finish staging, obtain a graceful pause, wait for both active counts to reach zero and verify that the old process exited. Set `PLAN_DIGEST` from the original plan and run the preview from the tested checkout. Check the release hash against the reviewed checkout and `TIP` against the stopped journal. The following preview makes no model requests.

```sh
RELEASE=$(node --input-type=module -e "import {release} from './src/pair/speakerUpgrade.js'; console.log(release())")
TIP=$(node -e 'console.log(require(process.argv[1]).hash)' "$PAIR/tip.json")
./photo-select-here.sh pair upgrade --workspace "$PAIR" \
  --approve "$PLAN_DIGEST" --release "$RELEASE" --workers 256 \
  --working-root "$WORKING" --stopped-tip "$TIP" --dry-run
```

Check the path and predecessor. On approval, repeat the upgrade without `--dry-run`. Keep the original stopped tip in case an interrupted installation needs to be completed. Check the saved receipt before resuming with the **launch** digest and original consent options. To keep the discussion visible in a private terminal, place `--readback` immediately after `pair resume` and before `--workspace`. A stale tip, active send, replaced folder or incompatible release requires investigation. Never erase the journal to force a restart.

## Read the working folder

For [recovered decisions](paired-recovery.md), check each warning in private readback. If an earlier handoff approved a review copy, the Level 1 backup retains the original bytes. The working file and subsequent cuts use the approved rendition under the same photo ID. Preserve the parked original and all receipts. A filed vote can still have an unsettled charge.

- Before a new level starts, the incoming files are backed up in that directory’s numbered archive. Open `_level-001` for the full first cut, even when decisions are outstanding.
- A direct photograph is still waiting, held or being filed. Inspect the workspace for the exact state. A new paid request is unnecessary for an already verified vote.
- When both sets of decisions have been verified, a keep by either reader moves one file into `_keep`. Two aside votes move the file into `_aside`. A response hold or damaged group stays directly in the active folder.
- To close the level, reconcile every archived ID, both receipt sets and each destination. The direct count must be zero. Unresolved work prevents descent. If the cut is mixed, the real `_keep` becomes the next active folder. All first-round keeps enter `_keep/_level-002` before the next cut. A new group uses the original settings and its own roster under the same people policy.
- Finish after a complete cut that keeps all photographs or sets them all aside. A mixed group of fewer than ten still advances. Pauses from budget, service or unresolved work do not count as completion.

## Late photographs

Put new files directly in the **currently open level**. Keep filenames distinct and never edit existing files in place. The [intake code](../../src/finder/intake.js) archives the additions locally. Approval covers an exact set. Additional arrivals require their own review. The original orders, approved requests and spending ledger survive each addition.

1. Look for `intake-review-required` and check `intake.hold` for the digest. If the original people snapshot lacks the new photographs, append `--intake-people-file "$PEOPLE"` to the same authorized resume command. Use a private, digest-named Photo Select snapshot with matching filenames, identities and policy. Never fill missing lookups with guessed names. Plans that began with people disabled keep that choice.
2. Inspect the pending set, groups, roster and cost scope privately. At Level 1, check `items` and `proposed` in `$PAIR/level-001/intake-$INTAKE_DIGEST.json`. Use the active level number for later cuts. Damaged files and missing tags prevent issuance of an approval digest. A normal resume may continue earlier authorized work under the approved spending limits. New photographs remain local until their specific transfer is approved.
3. On approval, append `--approve-intake "$INTAKE_DIGEST"` to the authorized resume command, keeping any required people file. The runner appends new groups of up to ten without regrouping earlier requests. A changed set needs a fresh digest. Handle any paid replacement separately.

## Earlier viewer

The [paired Finder command](../rfcs/0026-paired-finder.md) is an independent local reader. It has no model transport. It can follow an existing job without restarting it, changing its launch approval, or writing in its project. You can also run it once after a job stops.

### Start a view

Set `PAIR` to the private paired workspace that contains `plan.json`. Set `SIBLING` to an **unused directory name beside the original project**, outside the workspace. Use the checkout's Node version.

```sh
./photo-select-here.sh pair finder --workspace "$PAIR" --output "$SIBLING" --follow
```

Omit `--follow` for one snapshot. By default the volume must support native cloning. On macOS this uses the open source file and the destination directory handle. The new file has its own inode. Editing a duplicate can allocate more storage. The optional `--copy` mode writes ordinary independent copies and can cost two full image copies per completed photograph at every level. Choose it explicitly at creation and use the same mode for every refresh. Leave the reserve set in the plan available.

### Read the selection

In Finder open `_keep` and use Space for Quick Look. `_aside` contains double rejections. The numbered archive contains the incoming photograph for each filed decision. It grows during the round. Existing single-reader output stays separate.

- A photograph kept by both readers appears once in `_keep`. One keep and one aside also place it there once.
- A group with a missing vote or unresolved reader stays out. A missing local vote file is checked again on the next poll.
- `Selection progress.txt` records the last completed refresh, counts, seal status and journal offset, without filenames or curator text. Look at its timestamp. A stopped viewer can leave an older snapshot.
- The first refresh may take time. The follower sleeps 15 seconds between refreshes. Publication is per image. Compare totals after a completed refresh.
- A provisional folder is useful for browsing. The runner requires the complete parent seal before starting another round. A sealed level may also be the final cut under the configured stop rule.

### Chain of evidence

Check the plan digest and the committed journal prefix through `tip.json`. Compare the ordered membership, both decision lists, their receipt identities and the vote file. Rebuild each group's four buckets. Once sealed, verify the ordered votes, Luna proof digest, keep and aside partition and predecessor link. A later round's order must match the groups derived from the preceding keeps using the pinned policy. The runner reads those immutable identities from the archive. The viewer takes the same images from the parent Finder keeps, producing the next numbered archive and two new buckets underneath. Manual moves in Finder cannot alter the paid requests.

### Recovery

A private output marker binds the view to one plan and mode. Only one process can hold the output directory lock. Restart the same command after an interruption. It checks existing file hashes, keeps matching copies and fills gaps. Cold verification can take time on a large project. During one process, previously checked file generations are reused. A periodic audit and each newly sealed cut recheck the full tree. Damaged input generations, altered copies, unexpected bucket files, symlinks, duplicate membership and inadequate space stop the viewer. Preserve conflicts for inspection and use a fresh sibling for a clean reconstruction. Work on edits in another folder. A Finder failure never triggers a new model request or releases a hold.

## Verification

Run `npm run evals:paired-folders` for [working files](../../tests/pairWorking.test.js), [upgrade checks](../../tests/pairWorkingUpgrade.test.js), [late additions](../../tests/pairIntake.test.js) and [physical rounds](../../tests/pairPhysicalRun.test.js). Run `npm run evals:finder` for the earlier viewer. Follow the [operating checklist](../../skills/verify-paired-finder/SKILL.md). Keep private receipts outside the repository.

## Compare the three kinds of keep

Use the [blind reading](../../wiki/pair-reading.md) on a v2 Level 1 checkpoint before later intake. The evaluator reads a fixed byte prefix of the private journal, even if the writer appends during the read. Check the plan digest, chain, checkpoint boundary, paired receipts and group membership. Match votes by filename and reproduce the sealed buckets. Reject a mismatch. The current version declines a later level or a changed inventory. It does not independently authenticate the original provider responses.

**Count each completed photograph once.** Both keep means two keeps. Luna only requires a Meta aside. Meta only requires a Luna aside. Neither requires two asides. Exclude pending and held pairs. Use all four counts for the filed denominator and the first three for the retained denominator. A partial final group contributes its actual size. These are votes, independent of how far Finder moves have progressed.

**Keep four comparisons separate.**

1. For every complete group of ten, count joint keeps by input position. Across all filed photos, count joint keeps by presence of a frozen people label. A label may correlate with subject, date or venue. Neither comparison tests causation.
2. Count each reason at most once per phrase family. The evaluator counts Luna's words about context or connection and Meta's words about visibility, including positive uses. Compare the same reader in different categories. These are word counts by photograph. They cannot certify image content or explain a decision on their own.
3. Draw at most twelve complete tens containing all three keep categories. Rank group indices by a fixed hash, then independently rank candidates within each category and shuffle the three by separate hashes. Record guesses before opening the answers. Report correct labels per photograph and complete trios per group. Random assignment averages one right label per trio. This balanced exercise excludes both-aside cases from the guessing task and cannot estimate prevalence.
4. Group the recorded image hashes that recur across different completed groups. Count each such hash once. Report changes of category, changes that include both aside, appearances in all four categories and changes with identical people labels. The optional sheet shows up to three all-four examples. Verify all relevant archive bytes separately before claiming byte identity. Hash counts do not measure repeatability on a fixed prompt. The other photos, tags, filenames or roster may differ.

Check the image digest against the original inventory before showing a thumbnail. Stop on a changed file, including a replacement requiring separate review. The sheet embeds the private thumbnails and generated reasons. Hidden answers are a viewing convenience. Keep the file outside Git. Never change source files, holds, votes, captions or provider settings during an eval.
