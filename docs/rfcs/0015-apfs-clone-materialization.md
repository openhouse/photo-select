---
id: photo-select-rfc-0015
title: APFS clones from album export through final selects
kind: research-inquiry
status: draft
stage: proposed
rfc: 0015
visibility: public-safe
sensitivity: low
last_reviewed: 2026-11-30
canonical_path: docs/rfcs/0015-apfs-clone-materialization.md
summary: Preserve editable Finder selections while verifying when exported images share storage.
relations: [{type: uses_method, target: photo-select-apfs-clone-verification, href: ../../wiki/apfs-clone-verification.md, context: Verify sharing and edit isolation.}]
---

# RFC 0015 — APFS clones from album export through final selects

## The promise to the photographer

One exported rendition can belong to two albums, sit in several Finder arrangements, and appear in successive selection rounds. Each path should open the chosen rendition. Editing a working copy must leave the library, the other album and earlier selections intact. On one APFS volume, unchanged image data should occupy roughly the space of one rendition. Directory entries, metadata, new renders and later edits can consume additional space.

## Where the promise breaks

Photo Filter asks Node for `COPYFILE_FICLONE` and can label success a clone. Its fallback can make a hard link. Photo Select’s level archive also labels a successful best-effort copy a clone. Node permits a full copy when cloning is unavailable. A hard link has the opposite problem: editing through either name can alter the same file. Sorting into `_keep` and `_aside` normally renames the working file. That move preserves whatever storage relationship the file already had. [Node copy semantics](https://nodejs.org/download/release/v20.19.6/docs/api/fs.html#fscopyfilesrc-dest-mode-callback)

In a 4 MiB synthetic test on the target APFS volume with Node 20.19.6 and libuv 1.46.0, both installed copy helpers reported a clone. Each destination already had 4 MiB of private data before editing. The native clone control had zero private data before editing and 16 KiB after a one-byte write. Both ordinary copies and the native clone isolated the edit. The hard-link control changed the source. These measurements cover the helpers and the controls.

## Proposed behavior

1. Bind each export to its source asset, rendition and bytes. Preserve the selected version across re-export. A changed render gets its own identity. An existing selection is replaced only by an explicit refresh.
2. For a new editable copy on the same APFS volume, request a guaranteed clone into a fresh destination. When policy permits a full copy, report the fallback and its logical bytes. When sharing is required and unavailable, hold that item. Never use a hard link for an editable sibling.
3. Record the outcome of each step as `cloned`, `copied`, `moved`, `reused` or `unknown`. Record failures separately. Keep the requested operation and the evidence for its outcome. A successful retry must preserve independent edits and completed selections.

## Acceptance

Follow one synthetic rendition through two album exports, a Finder working folder, two level archives and a keep/aside decision. Compare SHA-256, file identity and APFS private allocation before editing one sibling. Verify that every other copy retains its bytes. Include a forced full copy, a hard link, an unsupported or cross-volume destination, and an interrupted retry. Missing allocation evidence leaves storage savings unknown. Folder totals alone cannot measure reclaimable space.

Evaluate each installed application through its normal entry point. Keep the synthetic control results separate from that application evidence. The earlier [native clone implementation](https://github.com/openhouse/photo-select/commit/0ae3a4d44102f9c967930a22cba4020805285663) is a candidate for review. Existing archives enter through a read-only inventory. Conversion and deletion require a separate decision.

[Acceptance specification](../specs/apfs-clone-materialization.md) · [Verification skill](../../skills/verify-apfs-photo-copies/SKILL.md) · [Knowledge Wiki method](../../wiki/apfs-clone-verification.md) · [Photo Filter companion RFC 0009](https://github.com/openhouse/photo-filter/blob/feature/fix-people-lookup-by-filename-api/rfcs/0009-apfs-album-exports.md)
