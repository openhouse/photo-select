---
name: verify-apfs-photo-copies
description: Check whether Finder, Photo Filter and Photo Select preserve independent editable files and share APFS storage. Use for storage diagnosis, export staging or reviewing the APFS clone RFC.
---

# Verify editable photo copies

1. From the active checkout, record its Git revision and branch, the real launcher and its resolved package path, Node and libuv versions, macOS version, and each participating volume's filesystem and identity. On macOS use `diskutil info` on both volumes. A path on the same physical drive can be on a different APFS volume.
2. Run the observer self-test. Set `scratch_parent` to an existing writable directory on the volume under investigation and `filter_checkout` to a disposable checkout of the installed Photo Filter revision. Each probe makes and cleans its own synthetic fixtures on that volume. Use the application's Node on PATH. Use a disposable copy of the Select revision for commands that execute tests or applications. Keep installed configuration, cache and debug paths outside its working directory.

   ```sh
   python3 evals/apfs_materialization.py --self-test
   python3 evals/apfs_materialization.py --scratch-parent "$scratch_parent"
   python3 evals/apfs_materialization.py --scratch-parent "$scratch_parent" --check-select --check-filter "$filter_checkout"
   ```

3. Read the native clone, full byte-copy and hard-link control outcomes before interpreting either helper check. Record each helper's report separately from the observer's measurements. The probe exits 0 on pass, 1 on a failed comparison, or 2 for unknown observations. Unavailable attributes or an uncalibrated observer leave the allocation claim open. Keep the structured output with the run record.
4. For end-to-end acceptance use a disposable synthetic corpus and a case profile. Trace Photo Filter album preparation and Export All, the precise Finder gesture, then the ordinary Photo Select launcher with deterministic local decisions. Use two files for a split keep/aside decision and enough rounds to exercise a nested archive. Record each source, destination role, operation, returned method and available physical evidence. Preserve a pre-edit hash for every sibling. Edit only the disposable working copy and compare the others before and after.
5. Use the [acceptance matrix](../../docs/specs/apfs-clone-materialization.md) for cross-volume fallback, collision, interrupted retry and re-export. Report each as passed, failed, or untested. A directory listing or sum of file sizes measures the apparent corpus. A private-byte measurement belongs to the observed file and time. Report free-space deltas only with their measurement window and concurrent disk activity.

Save the case profile and original measurements privately. For public review, use the synthetic results and the two repository revisions. Keep real selections intact during diagnosis.

## Run the full workflow

Use isolated checkouts of the installed Select and Filter revisions, and an existing disposable scratch parent on the target APFS volume. Set `other_volume` to a writable scratch parent on a different volume. Finder duplicates only the generated files. The local decision fixture needs a loopback port. The evaluator removes its synthetic folders.

```sh
PYTHONDONTWRITEBYTECODE=1 python3 evals/apfs_workflow.py --scratch-parent "$scratch_parent" --filter-checkout "$filter_checkout" --other-volume "$other_volume" --finder
```

Read `staging`, `crossVolume`, `controls`, `codeSha256` and sibling counts in the output. Omitting `--finder` exercises macOS cp with its clone flag. Omitting a distinct volume leaves the cross-volume experiment unmeasured. A historical investigation can use `python3 evals/apfs_materialization.py --inventory "$project"`. It emits private JSONL with relative membership, digest, inode, link count and available private bytes. Redirect the stream outside the project. Read an existing selection when a conflict is reported. An explicit refresh can replace only the last verified, unedited destination and retains its former edition.

## Audit a historical repair

Start with one named archive and a retained file for every proposed replacement. Use the read-only inventory and full SHA-256 comparisons. Check for open writers, hard links, file-ID-based catalogs and aliases. Verify a separate backup of the JPEG bytes. Save the volume and directory identity, both rosters and the archive control-file fingerprints in a private baseline.

Read dates at native precision. Restore the destination’s dates on a staged clone, then compare the full set of extended attribute names and value digests. A Finder duplicate can match at creation and acquire a different macOS provenance value when dates are restored. Explain the new file ID and filesystem change time. If the operator accepts the single provenance difference, record the named scope. Preserve the OS-assigned value. A request to copy future exports supplies no historical repair decision.

Rehearse on disposable files with `python3 -B evals/apfs_historical_probe.py --scratch-parent "$scratch_parent"`. The probe checks five dates, a Finder tag, independent identities, physical allocation and an isolated post-release edit. It reports any OS-assigned provenance difference it observes.

After an atomic exchange, keep the displaced originals. Read all three files again. A reader can advance last-access time after paths change. Once reads settle, restore that date on the verified replacement and reopen it to check the value. Check membership and controls again after releasing the old allocations.

Run the [receipt evaluator](../../evals/apfs_historical_repair.py) with the private baseline and the complete post-exchange observations. Omit the decision argument for an exact comparison.

```sh
python3 evals/apfs_historical_repair.py baseline.json exchanged.json --decision decision.json
python3 evals/apfs_historical_repair.py baseline.json exchanged.json --decision decision.json --after-release released.json
```

The baseline maps each JPEG basename to its source and historical target observations. Each exchange and release row identifies its basename and the observed source, replacement and displaced file. After release the displaced value is null. Each file observation includes device, inode, link and clone IDs, allocation, full content hash, dates, ownership, permissions, flags, resource-fork length, ACL digest and an extended-attribute digest map. The scope includes the volume, directory and fingerprints for each directory’s members and controls. The decision records the baseline file’s SHA-256, volume UUID, folder, target count and the exact difference accepted. See the [synthetic examples](../../evals/test_apfs_historical_repair.py) for the field names. The checker reads supplied evidence. Capture fresh native observations for each phase. A standing volume decision can cover later batches. Bind each batch to that decision and verify the archived original and replacement values on a separate physical drive before releasing the original photo.

## Prepare the next historical batch

1. Record the mounted APFS volume UUID. Retrieve the earlier private JSONL of comparisons and the full receipts of every completed batch. Check the retained backups and reserve their file and clone IDs across proposed batches.
2. Capture current native observations of the recorded keeper and target paths. Use no-follow file descriptors on the selected volume. Record errors as errors. Bind the observation packet to the SHA-256 of the exact inventory file, including its compression if present. Preserve the originals of both evidence files.
3. Run the reconciliation below. A candidate has a prior whole-file comparison and currently matching file identities, metadata and private allocation. A completed entry also matches the surviving keeper and replacement. Inspect the holds. Discovery by filename and size belongs in the wider inventory.
4. Choose one named set, verify fresh hashes for every keeper, target and independent backup, and fingerprint the full directory membership and control files. Inspect apparent file-ID references in context. A file length can look like an inode. Check visible writers and catalog dependencies. Record which consumers you could inspect. The prior provenance decision applies to its recorded baseline.
5. Rehearse the exchange and release interruption cases on disposable files. While originals are parked, an exchanged name has a new identity. On restart, reopen both names and compare their IDs to the journal. Release requires the prior whole-batch verification. If the identity differs, preserve the displaced original for inspection. An interrupted-process rehearsal establishes recovery at those boundaries. Power loss requires separate evidence.

```sh
python3 -B evals/apfs_continuation.py comparisons.jsonl.gz current.json.gz --volume "$volume_uuid" --completed "$prior_receipts"
python3 -B evals/apfs_continuation_probe.py --scratch-parent "$scratch_parent"
python3 -B evals/apfs_filter_continuation_probe.py --scratch-parent "$scratch_parent" --filter-checkout "$filter_checkout"
```

For Filter exports, inspect both the album and export journals. Record the status version. The synthetic Filter check returns a pass when the application preserves the legacy or changed-identity destination and reports the conflict. A real migration also needs a way to recognize the preserved rendition and to reuse it on a second export.

Repeat `--completed` for additional batches. Each receipt directory supplies `baseline.json`, `verified-before-release.json`, `verified-after-release.json`, and its `operator-decision.json` when applicable. The current packet has `volume`, `device`, `inventorySha256`, `targetDirectories` (the exact downstream directories under review), `reserved` (inode and clone ID pairs), and `files` keyed by volume-relative path. The [portable fixtures](../../evals/test_apfs_continuation.py) illustrate the fields. A source read may advance its access time. Capture the five dates before content reads and recheck them once those reads settle.

Run `npm run hillclimb` from a disposable checkout containing the candidate source and its own installed dependencies. Use fixture configuration and caches. Compare sentinels outside the test fixtures and the installed cache inventory after the run. Record cache incidents independently from any archive-space measurement.

## Use the Photo Filter library as keeper

Resolve the current or deliberately frozen library JPEG by Photos asset and exact rendition. Compare whole images, private bytes and each destination’s own metadata. If a staged clone gains macOS provenance or quarantine, record the exact difference and operator decision for that scope. Keep verified rollback material while the old file is displaced. Photo Filter’s explicit historical adoption command verifies already exchanged clones. Repeat Export All from a fresh process before releasing a displaced original. The target set can be scoped with an isolated one-member metadata profile pointing at the actual image directories.

Run the generated-data checks on the intended volume with the application’s Node on PATH.

```sh
python3 -B evals/apfs_materialization.py --scratch-parent "$scratch_parent" --check-launcher "$launcher"
python3 -B evals/apfs_library_adoption_probe.py --scratch-parent "$scratch_parent" --filter-checkout "$filter_checkout"
```

For wider surveys, read temporary same-volume clones to preserve the original access dates. Check that inode, change time, all five dates and private allocation agree before and after that read. Account for each matching destination separately when siblings disagree.

When quarantine differs, compare tagged and historical-state disposable JPEGs in Quick Look and the normal export route. Check whether the historical quarantine state can be reproduced on the staged JPEG. Keep existing destination protections and the library keeper’s own marker. Record the independently observed macOS provenance difference.

If the operator asks for keeper quarantine on a named set, compare the exact keeper and staged values, including absence. Bind the decision to that set. For historical reads, supply Photo Filter’s private same-volume `PF_HISTORICAL_HASH_SCRATCH` and verify the keeper’s access time after a restarted export. An original in a separate Apple Photos library qualifies as a recovery image only after a full byte comparison with the selected rendition.

In a later audit, keep both observations if an access date first advances after a verified release. Reopen the same file ID, rehash its complete data through a scratch clone, and compare the remaining dates, attributes and shared allocation. Preserve the newer recorded access as part of the file’s history.

## Find all copies of indexed keepers

1. Capture the volume UUID, device and export index. List every indexed rendition with its actual length. Capture a full physical directory inventory, including entries whose names have changed or lack an image suffix. Record mount boundaries and errors. Keep private evidence on the operator's machine.
2. Emit a catalog row for each indexed asset and resource. Emit one downstream row for every same-length regular path. A file generation is an array of volume UUID, device, inode, data length, modification time in nanoseconds and change time in nanoseconds. Record a full SHA-256 against the exact generation read. Capture native clone ID, link count, flags, resource fork bytes, allocated data bytes and private bytes.
3. Freeze the path and generation roster from the directory inventory and the edition roster from the index. Include the expected path count, both roster digests, coverage gaps, walk status and change-reconciliation status in the census record. The synthetic examples exercise the input shape and the canonical digest function. [Packet examples](../../evals/test_apfs_keeper_coverage.py)
4. Run the command below. Inspect incomplete size buckets, ambiguous editions, protected files and old shared groups. Rank positive private allocations by the existing recovery and verification work each would require. Pass eligible paths through the historical repair procedure above.
5. On later runs, rescan changed directories and reuse only generation-bound fingerprints. Repeat the complete walk after a lost event interval, and periodically as a coverage check.

```sh
python3 -B evals/apfs_keeper_coverage.py "$census_json" "$catalog_jsonl" "$candidate_jsonl"
```

For a historical level archive, read the stage manifest and the available working input. Bind a moved input through the recorded decisions. Set `PHOTO_SELECT_HISTORICAL_HASH_SCRATCH` to a private same-volume directory during verification. Register the already exchanged clone using the indexed edition resolver and replay `ensureClone` from a fresh process. Check the old and new Finder metadata and the other archive members before releasing the displaced original. [Archive registration test](../../tests/archiveHistoricalClone.test.js)

When the recorded working path is empty, verify both old relative paths against the stage record and the archive manifest. Check the normal frozen-archive readback against both control digests, the current keeper and the new file identity. Record this outcome as a frozen readback. The returning-input fixture exercises normal staging separately.

If the operator elects to keep a new Mac provenance record, preserve the original value in the private repair history before the exchange. Reopen the old and new values and the decision from the separate recovery disk. Compare the saved source volume UUID with the mounted keeper volume, confirm the two volumes occupy disjoint physical disks, and match the image digest and both file IDs to the exchange. Read the new value from the live replacement. For ordinary Finder arrangements, open the verified JPEG with the native image reader and retain the folder roster and metadata. Publish only synthetic examples.

When the album selects a different indexed rendering of the same asset, pin both producer resources and the current membership record. Register the earlier JPEG with Photo Filter’s retained-edition role, reopen it with `--verify-retained`, and exercise the ordinary export conflict. If the keeper carries a resource fork that the destination lacks, check the complete keeper fork before and after the exchange and verify its absence on the historical destination and replacement. Leave any original destination fork intact.

For an older pair, run the disposable native rehearsal and verify the full-clone reference count before enrolling the two paths. Perform each ordinary workflow readback while its previous image is recoverable. Measure the last original again after the first release. Audit the finished pair with `python3 evals/apfs_shared_pair.py --receipt pair.json`. For an unlisted historical album file, also confirm its existing image URL returns the same JPEG and its membership record retains the same contents. [Pair acceptance criteria](../../docs/specs/apfs-clone-materialization.md#older-clone-pairs)

Before changing a working file, find the archives that recorded it as their input. Check all three file digests, reopen each archive by its registered path, and compare the archive’s creation record with the saved original. Verify the latest working file ID separately. For a private curation run, also compare the checked-out corpus with its committed bytes, verify any decision that moved the photo and compare the ordinary curation image before and after the exchange. [Working-file checks](../../docs/specs/apfs-clone-materialization.md#working-files-and-their-archives)

For a numbered integration folder, find its receipt and each receipt that names it as a source, preceding round or endpoint. Preserve the access dates of the photos while checking the full inventories. Run the normal verifier on each affected output before the exchange, while the originals are recoverable and once more after release. Record the receipt digests, counts and game status. [Numbered integration rounds](../../docs/specs/apfs-clone-materialization.md#numbered-integration-rounds)

For a historical Top N output, read its album metadata, person filter, score category and current directory roster. Use Photo Filter’s ranking function to reproduce the complete occupied set. Check the registered album parents and precise producer editions, then reopen each ranked copy under its original score role. [Photo Filter ranked selection contract](https://github.com/openhouse/photo-filter/blob/69b0fee3b4c64d17ec45b30168e993c72daa9c85/rfcs/0009-apfs-album-exports.md)

If an older export and a working copy share an allocation, inspect the album parent before repairing either downstream path. Bind the export to the parent's reopened file ID. Keep a separate native measurement for each downstream member. For batches containing several chains, run `python3 -B evals/apfs_album_chains.py receipt.json` against the private measurements. The output gives the verified bytes for the album, export and working stages. [Album parent acceptance criteria](../../docs/specs/apfs-clone-materialization.md#album-parents-of-shared-exports)

Before giving a workflow an extra turn, check how quickly recent batches completed under the current full-file verification procedure. Include the independent readback time. Preserve the full historical measurements and identify which completed batches support the current ranking. [Continuation and timing tests](../../evals/test_apfs_continuation.py)

At the end of a repair, compare the fresh event-covered census with the repair records by path and file version. Send new eligible versions through the ordinary workflow, then repeat the check. Reopen both sides to confirm shared storage. Retain an itemized private exception list and the event cutoff with each result. Run `python3 -B evals/apfs_closing_survey.py report.json` to check the recorded conclusion. [Closing the volume survey](../../docs/specs/apfs-clone-materialization.md#closing-the-volume-survey)

For an integration source mirror, follow its producer manifest to the original level and its consumer receipt to the round that reads it. Check the full filtered roster. Reserve the original file IDs named in that manifest before selecting a repair anywhere on the volume. Recover a mirror only after its exact library edition, original photo and consuming rounds all verify. [Filtered source mirror acceptance criteria](../../docs/specs/apfs-clone-materialization.md#filtered-integration-source-mirrors)

## Restart rehearsal

Run `npm run evals:archive-resume` on macOS. Compare fresh processes using
the same synthetic level with and without `PHOTO_SELECT_FULL_VERIFY=1`.
Report time through the first verified group separately from all reads.
Check restored timestamps, a replaced archive, new links, late arrivals,
an unavailable cache and a previous request. Never delete old tickets to
prepare a restart. [Contract](../../docs/specs/apfs-clone-materialization.md#restarting-a-selection)
