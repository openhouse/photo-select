---
id: photo-select-apfs-clone-verification
title: Verify APFS sharing across photographic selections
kind: method
status: maintained
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-23
canonical_path: wiki/apfs-clone-verification.md
summary: Measure APFS sharing and independent edits across exports, selection rounds and historical archive repairs.
relations: [{type: related_to, target: photo-select-rfc-0015, href: ../docs/rfcs/0015-apfs-clone-materialization.md, context: Implemented cross-project copy contract.}]
---

# Verify APFS sharing across photographic selections

A curator can use several folders to express several decisions about one exported version of a photograph. Each file must remain editable on its own. Identical bytes answer the identity question. Establishing storage sharing requires a separate observation.

1. Make a disposable fixture on the target volume. Record the filesystem, volume, macOS version, effective Node/libuv version, and application revision. Establish a known native clone and a deliberately byte-written copy of the same non-sparse bytes as controls.
2. Trace the fixture through two album exports, a Finder working folder and the actual selection levels. Record which program or Finder gesture created each path. Distinguish a same-volume rename, a new copy, and an already verified version reused on retry.
3. Compare hashes and filesystem identities. Capture APFS sharing evidence before edits alongside both controls. Same-device identifiers, distinct inodes, equal hashes and successful best-effort copy calls each leave block sharing undetermined on their own. Record an inconclusive probe as `unknown`.
4. Edit one disposable selection **in place** and verify the source and siblings retain their hashes. An editor that replaces the destination could mask a hard link. Report later private allocation separately from the initial copy. A full independent copy also passes edit isolation.
5. Record logical bytes separately from physical storage. Container free-space changes include competing writes and retained snapshots. Carry the observation's scope and uncertainty into any estimate of reclaimable space.

Use the [specification](../docs/specs/apfs-clone-materialization.md), [operator skill](../skills/verify-apfs-photo-copies/SKILL.md) and [synthetic control evaluator](../evals/apfs_materialization.py) alongside the [Photo Filter export contract](https://github.com/openhouse/photo-filter/blob/feature/fix-people-lookup-by-filename-api/rfcs/0009-apfs-album-exports.md). Keep private paths and archive measurements in the local run record.

Apple describes the native operation and Node documents the fallback allowed by its best-effort flag. The earlier Photo Select implementation supplies code to review when applying the proposal. [Darwin clonefile](https://github.com/apple-oss-distributions/xnu/blob/f6217f891ac0bb64f3d375211650a4c1ff8ca1ea/bsd/man/man2/clonefile.2) · [Node copy flags](https://nodejs.org/download/release/v20.19.6/docs/api/fs.html#file-copy-constants) · [Native helper revision](https://github.com/openhouse/photo-select/commit/0ae3a4d44102f9c967930a22cba4020805285663)

The [calibrated application run](../evals/reports/apfs-materialization.json) records 46 independently editable paths for three synthetic assets. The [reproduction script](../evals/apfs_workflow.py) checks actual Finder duplication, both HTTP export paths, two archives, a second run, an explicit edition refresh and a second volume. Use the read-only inventory command in the verification skill to investigate older folders.

## Historical copies and macOS provenance

A JPEG can carry three histories. Its embedded camera information lives inside the image bytes. Finder records when that particular file was created, modified or added to a folder. macOS also maintains a provenance attribute. Restoring the historical Finder dates on an independent clone can cause macOS to assign a new value to that attribute. A clone also has its own file ID. Check any catalog that identifies files by ID. Apple describes the security context of provenance tracking. [Gatekeeper and runtime protection](https://support.apple.com/guide/security/gatekeeper-and-runtime-protection-sec5599b66df/web)

For an existing selection, verify the exact files and retain the prior editions through the exchange check. The [historical repair specification](../docs/specs/apfs-clone-materialization.md#replacing-a-historical-archive-copy) defines the scoped operator decision. The [receipt evaluator](../evals/apfs_historical_repair.py) checks both phases and reports private bytes released only after the displaced originals have gone. A [native rehearsal](../evals/reports/apfs-historical-repair.json) records the date, sharing and edit checks on disposable files.

## Readiness for another archive

A completed repair supplies two different numbers. The original file’s private allocation measures what its release retired. A timed change in container free space includes other activity on the device. Carry the original identities and release evidence into the next inventory so a repaired file cannot inflate the remaining estimate.

A verified photograph can be a keeper for many selection paths. Reserve keepers and independent backups across the plan. A changed tag, edited rendition or newly observed keeper can change which targets qualify. Select a bounded archive from the [reconciled comparisons](../evals/apfs_continuation.py) and follow the [next-batch checks](../skills/verify-apfs-photo-copies/SKILL.md#prepare-the-next-historical-batch).

A [disposable macOS rehearsal](../evals/reports/apfs-continuation.json) stopped a child process after the first of two exchanges and again after the first release. Reopening the journal identified which original remained. A deliberately wrong original ID held the release. Repeating the verified release left both independently named replacements sharing the keeper's allocation.

Photo Filter also tracks the destination file ID. In the [legacy export rehearsal](../evals/reports/apfs-filter-continuation.json), Export All and explicit refresh held an existing unrecorded clone. The application also held a file whose ID had changed since its receipt was written. An unaffected sibling was reused. The old album status required preparation. A historical Filter export needs a verified way to enter or update the application's records before it can resume ordinary exports.

## Trace the keeper through existing copies

Begin with the indexed Photo Filter library rendition. Album and export folders can contain two independently allocated JPEGs for one library keeper. A Photo Select round archive may also share with another round while its library JPEG occupies separate blocks. Trace each intended version to the library and rank the resulting destinations by measured private bytes and the cost of verifying them.

The [historical adoption rehearsal](../evals/apfs_library_adoption_probe.py) follows two already exchanged copies through Photo Filter’s normal Export All route, a process restart and an independent edit. The [storage observer](../evals/apfs_materialization.py) can test the ordinary and GitHub launchers against the helper each actually selects.

[Measured adoption and repeat-export result](../evals/reports/apfs-library-adoption.json) · [Measured ordinary and GitHub launcher dispatch](../evals/reports/apfs-launcher-dispatch.json)

A historical destination’s quarantine state and APFS block sharing are separate properties. Record them separately in the pilot, along with the new file’s OS-assigned provenance. Quick Look and Photo Filter can provide direct evidence about the photo workflow.

With an explicit operator decision, a historical copy can inherit the indexed library rendition’s quarantine value. Check both the value and its absence on the named files. Photo Filter’s historical verification reads disposable APFS clones, which preserves the library keeper’s access date during registration and repeat export.

A subsequent read can advance a verified JPEG’s last-access date. The receipt preserves the date measured at release. A later observation can establish that the access occurred afterward and that the same image bytes and other metadata survived. The timestamp alone does not identify the reader.

## Finding a keeper anywhere on the volume

A renamed Finder arrangement and a deep selection archive both enter the inventory by their actual file length. Full content comparisons identify the library edition. Album records resolve duplicate byte-identical renderings when they specify the asset and resource. An existing rendition tag on an independently arranged photo can also identify one of those editions when its asset, resource and digest match the index. Ambiguous copies remain open for review.

The directory walk establishes which paths were examined. The keeper audit checks current file generations and counts measured private allocations eligible for preflight. Separate release receipts establish how many bytes were freed. Revisit changed folders and repeat the walk whenever the volume event history has a gap. [Keeper coverage audit](../evals/apfs_keeper_coverage.py) · [Synthetic coverage cases](../evals/test_apfs_keeper_coverage.py)

A legacy archive can have an untagged working input and still match a specific Photo Filter edition. Photo Select records both, then reopens the existing archive through its normal staging call. The disposable test also checks an edited selection and a retry after the displaced original is released. [Archive registration test](../tests/archiveHistoricalClone.test.js)

Some finished rounds retain an archived image after the working selection moved elsewhere. A frozen readback checks that image against its indexed keeper and both historical control records. When a working file returns to the original path, ordinary staging checks its full contents and any asset tag before reusing the archive.

An existing Mac provenance record can differ on a new clone even when the photo and its opening settings match the keeper. A private history can hold both complete records bound to the original and replacement. The audit checks their digests and file identities before and after release. The recovery check compares the source volume named in the backup with the mounted keeper volume and verifies the two volumes use disjoint physical disks. Finder arrangements use the Mac image reader to reopen the independently editable file in its original folder. [Private-history audit](../evals/apfs_historical_repair.py) · [Recovery disk and record check](../evals/apfs_provenance_backup.py)

An earlier album JPEG may match another indexed rendering of the same Photos asset. Register it as a retained edition and record the resource that the album currently selects. The fresh-process check reopens the older bytes. Ordinary Export All holds the historical path, including on refresh. A keeper’s extra Mac resource fork can also survive intact while a forkless album file shares its JPEG data. [Retained edition integration test](https://github.com/openhouse/photo-filter/blob/feature/fix-people-lookup-by-filename-api/backend/tests/api.album-materialization.test.js) · [Fork-preservation checks](../evals/test_apfs_historical_repair.py)

An older pair may occupy one image allocation even though both names initially report zero private bytes. After one copy moves to its library keeper, the other copy can become the sole owner of the old data. Record the two measured releases in order and check both original locations. An unlisted historical album image also needs a full read through its existing URL. [Native pair rehearsal](../evals/apfs_shared_pair.py) · [Acceptance procedure](../docs/specs/apfs-clone-materialization.md#older-clone-pairs)

Follow the source path in each dependent archive before repairing its working image. The archive’s original file ID and its latest verified input ID answer different questions. Private curation runs also have a committed list of the files presented to the curators. Their working images must still produce the same orientation, scale and JPEG bytes. [Archive reuse test](../tests/archiveHistoricalClone.test.js) · [Curation image test](../tests/knowledgeRun.test.js)

The album image can be the first place to recover space even when the visible copies are several selection folders deep. Check whether it holds a private allocation and whether its export and working copy share a second one. Reopening the album establishes the parent that Photo Filter needs. The first downstream exchange can read back successfully while freeing zero bytes. The last reference determines how much of that second allocation is recovered. [Album parent acceptance criteria](../docs/specs/apfs-clone-materialization.md#album-parents-of-shared-exports) · [Per-file accounting tests](../evals/test_apfs_album_chains.py)

A slower first rehearsal continues to matter as evidence of how the repair developed. To decide where to spend the next minute, use batches that completed with the current verification procedure. Sum their recovered bytes and elapsed times through independent readback, and retain the receipts that produced the rate. [Continuation evaluator](../evals/apfs_continuation.py) · [Timing and selection tests](../evals/test_apfs_continuation.py)

A numbered integration round records the files and decisions used to assemble it. Later rounds may read the same folder as a preceding selection or a midpoint endpoint. Follow those references and reopen the affected rounds through the normal integration verifier. A temporary, private read clone lets the verifier check each photo without advancing its historical access date. [Integration acceptance criteria](../docs/specs/apfs-clone-materialization.md#numbered-integration-rounds) · [Integration readback tests](../tests/integratedSelection.test.js)

A Photo Filter score folder records a selection for an album, person filter and score attribute. Recompute its winners through the ordinary Top N ordering and resolve their exact indexed editions. The ranked export test repeats the person-filtered request and checks the chosen file’s identity at its original path. [Photo Filter ranked export test](https://github.com/openhouse/photo-filter/blob/69b0fee3b4c64d17ec45b30168e993c72daa9c85/backend/tests/api.album-materialization.test.js)

A closing survey checks what arrived or changed while the repairs ran. The private result pairs a dated volume cutoff with the outcome of each current file version. Gaps and unresolved matches remain visible when the worker queues empty. [Closing survey method](../docs/specs/apfs-clone-materialization.md#closing-the-volume-survey) · [Regression cases](../evals/test_apfs_closing_survey.py)

An integration source mirror connects three records. Its level list identifies the original photos, its manifest names the copied files and original file IDs, and its consuming round identifies the bytes it reads. Those links let the survey repair a verified mirror while preserving the original identity cited by the project. [Source mirror acceptance criteria](../docs/specs/apfs-clone-materialization.md#filtered-integration-source-mirrors) · [Roster and identity tests](../evals/test_apfs_integration_mirrors.py)

## When can a selection resume?

A [prepared archive](../docs/specs/apfs-clone-materialization.md#restarting-a-selection)
can establish continuity of the same APFS objects. The [Flex queue](openai-batch.md)
separately decides whether the outstanding requests are safe to resume.
Neither record can authorize the other. The [restart tests](../tests/archive/fastResume.test.js)
check both boundaries.
