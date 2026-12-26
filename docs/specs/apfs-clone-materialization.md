# Acceptance specification for editable APFS copies

Implemented with [RFC 0015](../rfcs/0015-apfs-clone-materialization.md). The unit of identity is an exported rendition. An original, an edited render and a video component may belong to the same Photos asset while carrying different bytes. Bind a rendition to the Photos asset ID where available, resource/version and digest. Preserve provenance for byte-identical assets with different memberships.

## Decisions and evidence

| Condition | Result | What the receipt establishes |
| --- | --- | --- |
| A clone-only primitive succeeds on an eligible same-volume regular file | `cloned` | New independent file identity. Record primitive, source version, volume and result. The physical canary below qualifies the runtime. |
| An explicit byte transfer completes under an allowed fallback policy | `copied` | Logical bytes transferred, reason and policy. Physical bytes are a separate observation. |
| A same-volume rename succeeds | `moved` | The working file changed path. Its identity and previously shared or private blocks carry forward. |
| Destination matches the recorded rendition and its intended role | `reused` | No new transfer. Keep the last known sharing evidence and its date. |
| Best-effort API succeeded or old manifest has only size and mtime | `unknown` for sharing | Preserve available facts. Equal hashes establish content identity, distinct inodes establish separate files. Neither alone establishes shared storage. |

Record attempted operation, policy, source/destination volume and file identities, result, logical payload size, evidence method and error if any. Keep any budget estimate separate from measured private bytes. A conflict, lack of space, permission error or interrupted write leaves the item incomplete. A fallback is allowed only for a recognized capability or cross-volume condition and an explicit copy-permitted policy.

For an explicitly permitted byte copy, use the source file’s fractional access and modification times when setting the destination dates. Verify positive and pre-1970 modification times using the precision supported by the timestamp writer. Historical native repairs compare the complete set of recorded Mac dates. [Fallback regressions](../../tests/apfsMaterialization.test.js)

## Acceptance through the workflow

| Case | Pass condition for an implementation |
| --- | --- |
| Two album memberships | Photo Filter's prepare, on-demand and Export All paths resolve the same canonical rendition, create independent entries, and report the measured result. A changed Photos edit produces another rendition. |
| Finder staging | Record copy/duplicate versus move and the source/destination volumes. Inspect the received file. A project can retain a frozen rendition after a later album refresh. Include a second APFS volume when checking the same-device assumption. |
| Ranking and archives | Exercise Photo Filter Top-N's score folders and `_all` outputs. Through the ordinary Photo Select launcher, exercise the root and a nested level. Each materialized archive copy qualifies separately. Within a mixed round one working image moves to `_keep` and another to `_aside`. Distinguish curated folders created in Finder from application-created folders. Verify decisions, filenames and sibling bytes across resume. |
| Edit and storage | With dense, incompressible synthetic payloads, capture same-volume different inodes, matching hashes, returned APFS clone-group IDs and private sizes before a small in-place write. Confirm the edited hash changes, the source and other siblings retain theirs, and private allocation grows for changed blocks. Calibrate against native-clone, forced byte-copy and hard-link controls. An unavailable or ambiguous attribute yields unknown for that measurement. |
| Fallback and failure | Exercise required-clone and copy-permitted modes, a second volume or injected `EXDEV`, an unsupported primitive, and an out-of-space or permission failure. Only the explicitly permitted copy may consume the full payload. A filesystem error must preserve any prior valid destination. |
| Collisions, concurrency and retry | Create an equal-size/equal-mtime file with different bytes, an edited destination, an existing hard link, competing writers and an interrupted refresh. Preserve divergent content and last committed receipts. Stage into unique siblings on the destination volume, verify source stability and apply create-if-absent or guarded replacement. Reconcile the actual destination on restart. |
| Historical inventory | Inventory project membership, version/digest, hard-link identity and available APFS measurements read-only. Record unknowns. Folder totals may count shared bytes repeatedly. Any future migration needs separate review, scoped rehearsal and backup. |

The older native prototype [opens the working directory for a destination-relative call and unlinks a destination before success](https://github.com/openhouse/photo-select/blob/0ae3a4d44102f9c967930a22cba4020805285663/bin/apfs-clone.c). Include a nested destination outside the process working directory and a failed replacement in any evaluation of that code.

## Verification

From the Photo Select checkout, run `python3 evals/apfs_materialization.py --self-test`. On the target APFS volume run the synthetic controls using the [verification skill](../../skills/verify-apfs-photo-copies/SKILL.md). Qualify the application only after exercising its normal entry points against the workflow cases above on the runtime and volume being claimed. Publish synthetic fixtures and aggregate outcomes. Keep library identifiers, album names, absolute private paths and measurements of existing photos in the local run record.

## Operator controls and receipts

Photo Filter follows the indexed edited JPEG when album metadata reports Photos adjustments. It holds a missing adjusted rendition. An explicit refresh can advance the same asset from original to edited while the project and its saved prior edition retain their bytes.

The macOS default is `require-clone`. Select accepts `--copy-policy require-clone|allow-copy`. Both programs accept `PHOTO_COPY_POLICY`. On other platforms the default is `allow-copy`. A clone-only error for unsupported storage or a volume boundary may permit an explicit byte stream. Permission and capacity errors fail the item. A previous full copy requires an explicit refresh to meet a later strict-clone request.

Each destination directory holds private per-name records under `.photo-materialization/`. The write-ahead intent names the expected file identity. A per-shard OS lock, exclusive publication and atomic exchange preserve both editions on retry. The receipt records the creation operation separately from reuse. A refresh saves the old object beside the journal. Keep that directory with the project when moving it. Copying loose files through Finder carries the small asset/resource/digest extended attribute on supported filesystems. An ordinary untagged input still gets a hash and filesystem identity. Historical content acquires no retrospective clone claim.

The [workflow evaluator](../../evals/apfs_workflow.py) uses the real HTTP routes and ordinary launcher, a synthetic export database and a local deterministic model. Its [receipt](../../evals/reports/apfs-materialization.json) records code fingerprints, independent allocation observations, counts and runtime. The portable [storage regression suite](../../tests/apfsMaterialization.test.js) also kills a writer between atomic refresh and journal commit, reopens the files under a new lock, and checks both editions.

## Replacing a historical archive copy

An operator can recover an old JPEG’s private allocation by keeping an identical rendition on the same volume and replacing the archive entry with an independent clone. Apply this contract to one named set of single-link, data-only JPEGs. Existing export and refresh commands retain their collision behavior.

| Step | Required observation |
| --- | --- |
| Select | Bind the mounted volume, archive directory, exact file list and baseline digest. Hash the entire JPEG at both paths. Record file IDs, link counts, clone IDs, private and allocated bytes, dates at nanosecond precision, ownership, mode, flags, ACL and a digest for each extended attribute. Reserve the keepers, verify a backup of the image bytes, and check archive references and active writers. |
| Compare | Preserve each destination’s creation, modification, access, backup and Date Added values, Finder tags and other attributes. The replacement has a new file ID and filesystem change time. A directory’s modification time can record the operation. |
| Resolve a difference | An exact comparison is the default. If macOS assigns a new value to an existing `com.apple.provenance` attribute, an operator may accept that one difference for the named volume, directory, baseline SHA-256 and file count. Record both fingerprints privately. Record any additional authorized difference separately. An unexplained metadata difference holds the file. Each baseline binds to the operator decision that covers it. A standing decision may cover newly verified downstream copies on the named volume. Retain the original decision digest and identify each new batch and its exact file count. |
| Exchange and verify | Stage and verify clones before atomically exchanging names. Keep every displaced original until the whole cohort passes. Reopen the actual paths and verify independent identities, matching full hashes, a common clone ID, zero private payload allocation, unchanged controls and directory membership. On interruption, identify both sides by file ID before continuing. |
| Release and measure | Recheck all three files before releasing each displaced original. Reopen the surviving files and bind their identities to the pre-release observations. Count each original’s private bytes once. Record the APFS container’s free space with its observation times. Staging or an exchange alone releases zero bytes. |

The [read-only receipt evaluator](../../evals/apfs_historical_repair.py) checks the recorded observations before and after release. Keep the baseline, authorization and per-file receipts in private storage. The [verification skill](../../skills/verify-apfs-photo-copies/SKILL.md) describes the inputs.

## Continuing after a pilot

The unit of release is a named set in one directory. The next operator starts with the private comparison inventory and an observation of the mounted volume taken after the last release. Reconcile the exact inventory bytes, completed receipts, and current file identities before adding private bytes across sets. [Read-only reconciliation evaluator](../../evals/apfs_continuation.py)

To choose which eligible workflow gets the next turn, compare verified private bytes per minute under the release procedure in use. Divide the sum of released bytes by the sum of elapsed batch times, including independent readback. The reference comparison uses up to eight recent batches of at least 32 photos, with two completed batches per workflow. Keep the historical series available for comparison. Smaller pilots and workflows with less timing evidence retain their normal eligibility. [Scheduling tests](../../evals/test_apfs_continuation.py)

| Evidence | Treatment |
| --- | --- |
| Prior whole-file hash and matching metadata | Reopen both paths without following links. Match volume, device, inode, change time, length, historical metadata fingerprints and clone identity. Observe a fully private, single-link, fork-free target. Reserve keepers and backup allocations across sets. Count the distinct original allocation once as a candidate for fresh preflight only in a named downstream JPEG directory. Preserve library packages, hidden workflow trees and sidecars. |
| Completed exchange | Replay both phases against their own baseline and scoped decision. Match the old allocation and the replacement and keeper at their actual paths. Retire that target from the estimate. A missing phase, changed file identity or missing measurement holds the entry. |
| Divergent editions, metadata differences or discovery by name and length | Report each class separately. Keep the original edition and its private allocation out of the actionable total. A metadata-only reread carries forward a pinned prior whole-file hash. Every selected batch still needs fresh whole-file verification. |
| Next batch | Identify the exact members, a reserved keeper and verified backup for each, control files and unaffected siblings. Recheck writers and file-ID consumers. Include the source and destination directories, protected paths and observed volume in the private plan. Rehearse the actual directory layout and recovery from interruption on disposable files. For a Filter export, inspect the saved status and destination receipts. Exercise ordinary Export All and refresh against a legacy destination and a changed file ID. Require recognized identities and an intact sibling before claiming the export can be regenerated. |
| Release boundary | Retain displaced originals through the whole-batch check. Finish content reads, restore any drift in historical access times, then reopen for a metadata-only check. Bind any provenance exception to this batch. Stop on an unexplained difference. After release, verify again and record the timed container delta separately. |

Run the software hill climb in a disposable, code-only checkout with its own configuration, caches, dependencies and debug output. Record the installed cache inventory before and after local verification. Keep a sentinel outside the test fixture to detect an overbroad cleanup. Cache restoration has its own receipt and accounting window.

### Library keepers in historical repairs

For each album member, pin the Photos asset, the indexed JPEG rendition and its full SHA-256 in the Photo Filter library. Use that edition as the retained copy for album images, exports and round archives. A clone of a verified clone may supply the same data. A historical selection with a different edit requires its own identified keeper.

Preserve each destination’s dates, tags, permissions and extended attributes. Compare a staged replacement with the historical destination before exchange. Record any specifically accepted macOS provenance or quarantine difference for the named files before publication. Verify separate file IDs, shared APFS clone ID, zero private destination payload, preserved sibling hashes and an independently readable recovery copy. Hold displaced versions until the new receipt survives a process restart and repeat export. Count measured private bytes once per released allocation.

The launcher’s `--print-checkout` option reports the executable checkout for the supplied arguments. Verify both the ordinary invocation and `--github-all` with the native storage controls. The [historical adoption rehearsal](../../evals/apfs_library_adoption_probe.py) verifies a partial registration, a conflicting edition, two fresh export processes and independent edits.

For historical JPEGs, prefer each destination’s recorded quarantine state. An untagged album JPEG can share the keeper’s image blocks while keeping its historical opening behavior. Verify any restoration on the unpublished image, including its content hash, expected quarantine value or absence, dates and private allocation. Preserve the keeper’s own marker. Treat new macOS provenance as a separate metadata difference.

A named historical repair may instead inherit the indexed keeper’s exact quarantine value or absence when the operator chooses it. Record the old and new state, independently verify the recovery JPEG on a separate device, and check the five dates and the file identities after a restarted export. Photo Filter’s private same-volume hash directory lets the verifier read the image without advancing the keeper’s access time.

Keep the release-time observation. During a later audit, compare the recorded time of the completed check with any newer access date. Verify the same file identity, complete payload, other dates, attributes and shared allocation. Record the historical and later access dates separately. A difference that predates verification still holds the file.

## Whole-volume keeper coverage

Enumerate every edition in the Photo Filter export index, including alternate renderings and entries that could not be read. Walk the intended mounted volume once. Record every regular path, including hidden and extensionless paths, without following symbolic links or crossing mount points. Record unreadable directories, individual entry errors and concurrent changes. Match actual logical data length first. A differing byte sample can rule out an edition. Only a full digest bound to a stable file generation can establish a content match.

Photo Filter's album and export records select a specific asset and resource. For an independently arranged copy, require one exact indexed edition among all possible editions of the same length, or an independently verified producer binding. An unreadable edition with unknown length keeps unbound matches provisional. Reserve all keeper file identities. Hold hard links, application-managed stores, recovery copies, unusual metadata and old partially shared allocations for their respective checks.

Use the volume UUID, device, file ID, data length, modification time and change time to reuse a previously verified fingerprint. Re-read the mounted identity, metadata and allocation immediately before repair. Keep one result per path and count the original file's private bytes once. The audit reports potential private bytes. A release requires its own transaction, independent recovery image, application readback and measured capacity window.

Record the volume's event-journal identity and cursor. A changed folder triggers a fresh listing and comparison of its file generations, including edits made under an existing name. A dropped event, changed journal or unavailable history requires a new walk. Retain unresolved gaps in the coverage report. Periodic full walks also discover changes outside an incremental observation window.

### Closing the volume survey

After the repair queues drain, start an independent walk with the volume event stream attached. Pin the producer index and the complete keeper roster. Revisit directories changed during the walk and account for their descendants, including removed or renamed trees. Record the volume, journal and event cutoff. Retry a dropped window with a fresh census. A changed keeper or producer control requires a fresh binding before an affected path can close.

Compare the new roster with previous results by full relative path and file generation. Enroll each new or changed eligible generation through its ordinary repair workflow and retain prior receipts. A removal belongs to the historical record. For a managed Photo Select image, look for an established private curation workflow. Return a documented working image, keeper selection or level archive to its specific verifier. Retain unfamiliar private runs and layouts for review. For every current exact match reported as sharing, reopen the target and its bound keeper and obtain separate file IDs, the same positive native clone ID and zero private target payload. Compare the complete ordered outcome roster to the independently enumerated roster.

Run the survey again after further repairs. An empty worker queue alone leaves the audit open. Report outstanding work, explicit scope exclusions, unreadable locations and ambiguous editions separately. A clean volume-wide result requires a continuous cutoff, current keepers, equal path-and-generation rosters, and zero pending or unresolved entries. A pass that made no further progress retains the outstanding paths and their reasons in the private report. [Closing survey evaluator](../../evals/apfs_closing_survey.py)

An existing rendition tag on the same observed generation can distinguish two byte-identical library editions. Verify its asset, resource and full digest against the producer index and the photo. A current album copy must agree with the album's selected edition.

An earlier rendering of the same asset can remain at an album or Export All path. Record the current album metadata digest, the selected resource and the one exact stored edition of that asset. Confirm both producer records and their different full-content digests. Register the historical file under a retained role and reopen it through Photo Filter’s retained-edition reader. Ordinary export must preserve the occupied path during a refresh. Missing membership or an ambiguous version remains a distinct coverage result.

A library keeper can carry an additional Mac resource fork while a historical destination contains only the JPEG data fork. Measure and hash the complete keeper fork before and after the operation. Confirm its absence on the original and on the staged clone after copying Finder metadata. Preserve the original fork on the keeper, verify independent data-fork sharing and test the destination’s ordinary application path. A destination with its own resource fork requires a transaction that preserves those bytes.

A drive-wide quarantine decision and a decision to replace an existing macOS provenance record have separate scopes. When the operator requests private preservation of a changed provenance record, retain the exact original and replacement values with their file identities, original change time, and the decision digest. Before releasing the displaced photo, read the saved records and decision from a separate physical disk. Compare the source volume UUID in the backup with the mounted keeper volume. Resolve both volumes to their whole physical disks and require disjoint sets. Match every saved path, image digest, old and new file ID and both complete provenance values against the individual exchanges. Preserve the record assigned by macOS on the live clone. An ordinary Finder arrangement can be reopened by file content with Image I/O, including an image with an unfamiliar filename. Verify image type, dimensions and a decoded preview as well as the independent full-file fingerprint. Keep its repair history outside the curated folder.

A legacy level archive can register a verified clone against an actual working input and a specific indexed keeper. Record both identities. The ordinary Photo Select input may be untagged. Preserve that input's original resource name and tag state so a subsequent archive run can reuse it. Require the producer's index lookup to corroborate the selected asset and keeper path, verify the retained original, then exercise the ordinary archive path before release. A moved working image needs a documented keep or aside decision chain and a current full-content match.

A completed legacy round can outlive its original working path. Require the still-present stage and manifest to bind the original working path, the archive path and the byte length. Check the indexed keeper, displaced file and replacement in full. Register the keeper as the known clone source and preserve the absent working path explicitly. Reopen the frozen selection from a fresh process. If a working input later returns, ordinary staging must verify its path, bytes and any existing rendition tag before reuse.

## Working files and their archives

When the working input of a registered level archive receives a new file identity, retain the archive’s original creation record. Look up downstream records by their registered source path before replacing a working photo. Check the new input, its archive and the indexed keeper in full. Reopen the archive through ordinary Photo Select staging. The archive must retain its identity and creation operation. Record the current input identity in the reuse observation. A different input path or a hard-linked input requires review before release. [Archive regression](../../tests/archiveHistoricalClone.test.js)

Private curation runs can retain an untracked working tree beside their committed corpus. Confirm the exact committed filename and content digests, the source path, the run mode and any subsequent keep or aside decisions. Reopen the same image through the curation image encoder before and after repair. Preserve the Git history and keep notes attached to their existing paths. [Curation image regression](../../tests/knowledgeRun.test.js)

## Older clone pairs

For two downstream files in an older clone group, require two distinct regular file identities on the keeper volume, one link per file, equal whole-file hashes and exactly two full-clone references. Both files must have zero private image bytes and the same measured allocation. Save the original file generations and the separate path-specific workflow checks. Verify independent recovery before each exchange.

After the first replacement reopens at its original path, measure the remaining original again. Its identity and change time must still match the enrolled file. Require a single full-clone reference and private bytes equal to its allocation. Reopen the second replacement and verify both paths share the keeper’s clone group. Credit the first release with zero and the second with its measured private bytes. A third reference or a partially private remainder keeps the group open. [Native rehearsal and receipt evaluator](../../evals/apfs_shared_pair.py)

An occupied historical album filename can still be served when the current album catalog omits it. Require one exact indexed keeper, a stable catalog or verified absence, and the existing path’s normal image URL. After exchange, retrieve the full JPEG through that URL and verify its digest. Preserve album membership, filename, sibling roster, Finder metadata and independent editability. A file without an established edition stays in the inventory.

## Album parents of shared exports

An album image can occupy a full private allocation while its export and a working copy share a second allocation. Record the indexed edition, the three paths and original file IDs, both distinct allocations and the two native references on the downstream pair. Verify the album’s membership and independently reopen its replacement through Photo Filter. Bind the export to that exact reopened album file ID before proceeding with the pair.

Several chains with the same workflow folders can share a batch. Reopen each file through its own workflow and pin the full-file and recovery readbacks. Attribute the album’s measured private bytes to the parent stage, zero to the first member of the old pair, and the measured remainder to the last member. Reconcile every path and displaced ID with exactly one batch release. Record volume free space once per measurement window. [Chain receipt evaluator](../../evals/apfs_album_chains.py)

## Numbered integration rounds

An integrated selection records its image names, full digests, byte lengths, source directories and curatorial decisions. Bind the saved receipt to its original output directory. Use `verifyIntegration` on a numbered round and `verifyIntermediateSelection` on a midpoint. Run the appropriate verifier for the output and each recorded round that reads that output. Preserve the decisions, source lists, receipt contents and sibling filenames.

On macOS, supply a private, same-volume directory through `PHOTO_SELECT_HISTORICAL_HASH_SCRATCH` when a historical read must preserve access dates. Verify the resulting photos through the ordinary integration reader before and after the exchange. A changed witness, a missing receipt or an edited output leaves that set for review. Reopen the replacement and the recorded rounds again after release. [Integration readback tests](../../tests/integratedSelection.test.js)

## Filtered integration source mirrors

Some integration games copy a filtered selection of an original level into `_sources/<run>/_level-NNN`. Discover the mirror from the project’s recorded paths. Verify the original-level roster, the mirror manifest and the configuration of the consuming round against the digests in the project’s completed verification. Require the same exact filenames, sizes and SHA-256 values for the filtered selection. Reject duplicated names, redirected paths and disagreement between the records.

The manifest records the original file ID and modification time. Preserve that original identity on the authenticated volume across every repair workflow. Reopen both files, hash the original and the mirror using disposable read clones, and compare the recorded time at the producer’s precision. The current mount’s device number can change after a remount. Check the current volume identity and the original file ID independently. The historical time tolerance applies to interpreting the producer’s records. The replacement still preserves the full destination timestamps measured during the transaction.

Require one verified library edition for each replacement. Reopen every consuming integration round and dependent midpoint before exchange and after replacement. Independently recheck the ordinary readback, separate recovery image and native sharing before crediting the released allocation. Keep ambiguous renditions, changed rounds and missing evidence in the per-path record. [Source inventory checks](../../evals/apfs_integration_mirrors.py) · [Regression cases](../../evals/test_apfs_integration_mirrors.py)

## Restarting a selection

The entire eligible level must pass before processing. Inside the existing
receipt lock, reconcile pending operations, check the rendition and destination
identity, reject aliases and respect the copy policy. Keep historical and
refresh paths on the original checks. A staging failure holds the whole level.

For ordinary APFS clones, compare each file against a previous stable SHA-256
read of that exact object. The key binds the digest to the volume UUID, device,
inode, birth time, size, nanosecond modification and change times and a nonzero
Darwin write generation (`getattrlist(2)`, `ATTR_CMN_GEN_COUNT`). Compare the
generation on the open handle before and after inspection. A rename of a
just-hashed exclusive stage may advance its change time. Reopen the published
object and bind the new change time only after confirming the same generation
and identity. Missing or invalid evidence requires a byte read. A change during
verification holds the file.

Before an affected group starts, reread both files in full and check their
startup identities again. A mismatch stops the queue. A generation compares
filesystem writes and cannot detect silent media damage. Such damage could be
discovered later than under a full startup scan. Use `PHOTO_SELECT_FULL_VERIFY=1`
for an upfront media check. No mode establishes an independent backup.

The optional preparation script reads the active siblings of a named archive,
leaves its journals untouched and checkpoints every 5,000 observations.
`verified` includes `reused` pairs. `absent` means a working path disappeared.
Inspect failures separately. A checkpoint can speed the next launch but never
clears it. The default private cache lives under
`~/Library/Caches/photo-select/archive-v1`. An override via
`PHOTO_SELECT_RESUME_DIR` must be private and outside the selection.
[Regression cases](../../tests/archive/fastResume.test.js)
