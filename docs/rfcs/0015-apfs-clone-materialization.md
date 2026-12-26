---
id: photo-select-rfc-0015
title: APFS clones from album export through final selects
kind: research-inquiry
status: maintained
stage: implemented
rfc: 0015
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-01
canonical_path: docs/rfcs/0015-apfs-clone-materialization.md
summary: Preserve editable Finder selections while verifying when exported images share storage.
relations: [{type: uses_method, target: photo-select-apfs-clone-verification, href: ../../wiki/apfs-clone-verification.md, context: Verify sharing and edit isolation.}]
---

# RFC 0015 — APFS clones from album export through final selects

## The promise to the photographer

One exported rendition can belong to two albums, sit in several Finder arrangements, and appear in successive selection rounds. Each path should open the chosen rendition. Editing a working copy must leave the library, the other album and earlier selections intact. On one APFS volume, unchanged image data should occupy roughly the space of one rendition. Directory entries, metadata, new renders and later edits can consume additional space.

## Evidence at proposal time

At the proposal baseline, Photo Filter asked Node for `COPYFILE_FICLONE` and could label success a clone. Its fallback could make a hard link. Photo Select’s level archive also labeled a successful best-effort copy a clone. Node permits a full copy when cloning is unavailable. A hard link has the opposite problem: editing through either name can alter the same file. Sorting into `_keep` and `_aside` normally renames the working file. That move preserves whatever storage relationship the file already had. [Node copy semantics](https://nodejs.org/download/release/v20.19.6/docs/api/fs.html#fscopyfilesrc-dest-mode-callback)

In a 4 MiB synthetic test on the target APFS volume with Node 20.19.6 and libuv 1.46.0, both installed copy helpers reported a clone. Each destination already had 4 MiB of private data before editing. The native clone control had zero private data before editing and 16 KiB after a one-byte write. Both ordinary copies and the native clone isolated the edit. The hard-link control changed the source. These measurements cover the helpers and the controls.

## Implemented behavior

1. Bind each export to its source asset, rendition and bytes. Preserve the selected version across re-export. A changed render gets its own identity. An existing selection is replaced only by an explicit refresh.
2. For a new editable copy on the same APFS volume, request a guaranteed clone into a fresh destination. When policy permits a full copy, report the fallback and its logical bytes. When sharing is required and unavailable, hold that item. Never use a hard link for an editable sibling.
3. Record the outcome of each step as `cloned`, `copied`, `moved`, `reused` or `unknown`. Record failures separately. Keep the requested operation and the evidence for its outcome. A successful retry must preserve independent edits and completed selections.

## Acceptance

Follow one synthetic rendition through two album exports, a Finder working folder, two level archives and a keep/aside decision. Compare SHA-256, file identity and APFS private allocation before editing one sibling. Verify that every other copy retains its bytes. Include a forced full copy, a hard link, an unsupported or cross-volume destination, and an interrupted retry. Missing allocation evidence leaves storage savings unknown. Folder totals alone cannot measure reclaimable space.

Evaluate each installed application through its normal entry point. Keep the synthetic control results separate from that application evidence. The earlier [native clone implementation](https://github.com/openhouse/photo-select/commit/0ae3a4d44102f9c967930a22cba4020805285663) is a candidate for review. Existing archives enter through a read-only inventory. Conversion and deletion require a separate decision.

## Implementation and measured result

Photo Filter looks up the OSXPhotos asset UUID in the canonical export index, including collision suffixes. It binds the resource path and SHA-256 to every prepared, ranked and album-wide copy. Photo Select carries that binding into level archives and uses exclusive renames for decisions. Both applications use Darwin’s clone-only system call. Their per-file journals record the policy, byte count, source and destination identities, digest and outcome. An occupied historical path or edited destination is held for review.

The calibrated [workflow receipt](../../evals/reports/apfs-materialization.json) follows three synthetic 4 MiB JPEGs across two albums, a Finder duplicate, and selection archives of three and two files. All 46 files had independent identities and zero private image bytes before the edit. One in-place edit allocated 16 KiB and preserved all 45 sibling hashes. A changed canonical rendition required explicit refresh. The existing selection and second album retained the earlier edition. Cross-volume clone-required returned EXDEV. Copy-permitted reported a 4 MiB byte transfer.

[Acceptance specification](../specs/apfs-clone-materialization.md) · [Verification skill](../../skills/verify-apfs-photo-copies/SKILL.md) · [Knowledge Wiki method](../../wiki/apfs-clone-verification.md) · [Photo Filter companion RFC 0009](https://github.com/openhouse/photo-filter/blob/feature/fix-people-lookup-by-filename-api/rfcs/0009-apfs-album-exports.md)

Historical archives use a separate [replacement and release contract](../specs/apfs-clone-materialization.md#replacing-a-historical-archive-copy). A curator can accept a macOS-assigned provenance value for a specific verified set while keeping each JPEG’s bytes, Finder dates and tags. The decision binds to the baseline digest. If the curator elects to save a changed record, the operator writes both complete values and the decision to a separate physical disk, verifies the source volume and reopens the saved records before release. The live copy keeps the record macOS assigned it. Existing exports and ordinary refreshes continue to use their materialization journals.

A curator may also retain an earlier rendering while the album selects an adjusted one. The Photo Filter receipt names both library resources, preserves the historical bytes and lets the operator reopen the retained version after releasing the old allocation. The storage contract also covers a forkless destination whose keeper carries additional Mac data. [Photo Filter’s retained-edition procedure](https://github.com/openhouse/photo-filter/blob/feature/fix-people-lookup-by-filename-api/rfcs/0009-apfs-album-exports.md#retaining-an-earlier-album-rendition)

Use the [continuation criteria](../specs/apfs-clone-materialization.md#continuing-after-a-pilot) to reconcile a completed pilot with the remaining inventory. Each additional archive or export receives its own preflight and release evidence.

Use an inventory of the entire mounted volume to find copies outside the original project trees. Resolve the keeper from the producer index, compare the full file and measure private allocation. Reuse verified content observations across unchanged file generations. The coverage report distinguishes scanned paths, unresolved editions and eligible allocations from releases. [Whole-volume keeper coverage](../specs/apfs-clone-materialization.md#whole-volume-keeper-coverage)

When the verification procedure changes, use recent completed batches under the current procedure to rank the remaining workflows by measured recovery per minute. Keep earlier measurements and identify the independent receipts used for each comparison. [Continuing after a pilot](../specs/apfs-clone-materialization.md#continuing-after-a-pilot)

An older Finder or album copy can already share blocks with a second downstream copy. Recover the group once both paths have a verified library keeper and an independent reopening procedure. The first replacement can release zero bytes. Credit the last original only after APFS reports how much of its allocation has become private. [Two-copy acceptance procedure](../specs/apfs-clone-materialization.md#older-clone-pairs)

When an export depends on an independently stored album image, verify and repair that parent first. Photo Filter can then reopen the export against its registered album source. If a working copy shares the export’s old allocation, measure what remains after the export is repaired. Across multiple photos, reconcile all three stages with their individual file records. [Album parents of shared exports](../specs/apfs-clone-materialization.md#album-parents-of-shared-exports)

An archive can outlive the particular working file used to make it. Preserve its creation record and record the current working file separately when normal staging reopens it. For older private curation runs, the committed filename and content digests identify the reviewed inputs. Verify that the existing working path still produces the same curation image. [Working files and their archives](../specs/apfs-clone-materialization.md#working-files-and-their-archives)

A numbered integration round can be an output of one selection and an input to the next. Verify the producing round and the rounds that read those photos while the displaced originals remain recoverable. Photo Select can read historical inventories through temporary APFS clones so verification preserves the source photos’ access dates. [Integration round acceptance criteria](../specs/apfs-clone-materialization.md#numbered-integration-rounds)

The closing survey discovers late arrivals and renames after the work queues drain and binds the outcome of each current path to a volume event cutoff. [Closing acceptance criteria](../specs/apfs-clone-materialization.md#closing-the-volume-survey)

A filtered source mirror can have the same directory name as a Photo Select level archive. Its saved producer inventory and consuming round determine how to reopen it. Preserve any original file ID explicitly referenced by the producer. [Filtered integration source mirrors](../specs/apfs-clone-materialization.md#filtered-integration-source-mirrors)
