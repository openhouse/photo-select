---
name: verify-apfs-photo-copies
description: Check whether Finder, Photo Filter and Photo Select preserve independent editable files and share APFS storage. Use for storage diagnosis, export staging or reviewing the APFS clone RFC.
---

# Verify editable photo copies

1. From the active checkout, record its Git revision and branch, the real launcher and its resolved package path, Node and libuv versions, macOS version, and each participating volume's filesystem and identity. On macOS use `diskutil info` on both volumes. A path on the same physical drive can be on a different APFS volume.
2. Run the observer self-test. Set `scratch_parent` to an existing writable directory on the volume under investigation and `filter_checkout` to the installed Photo Filter root. Each probe makes and cleans its own synthetic fixtures on that volume. Use the application's Node on PATH. The current working directory should remain the Photo Select checkout.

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

Use the installed Select checkout, the installed Filter checkout, and an existing scratch parent on the target APFS volume. Set `other_volume` to a writable scratch parent on a different volume. Finder duplicates only the generated files. The local decision fixture needs a loopback port. The evaluator removes its synthetic folders.

```sh
PYTHONDONTWRITEBYTECODE=1 python3 evals/apfs_workflow.py --scratch-parent "$scratch_parent" --filter-checkout "$filter_checkout" --other-volume "$other_volume" --finder
```

Read `staging`, `crossVolume`, `controls`, `codeSha256` and sibling counts in the output. Omitting `--finder` exercises macOS cp with its clone flag. Omitting a distinct volume leaves the cross-volume experiment unmeasured. A historical investigation can use `python3 evals/apfs_materialization.py --inventory "$project"`. It emits private JSONL with relative membership, digest, inode, link count and available private bytes. Redirect the stream outside the project. Read an existing selection when a conflict is reported. An explicit refresh can replace only the last verified, unedited destination and retains its former edition.
