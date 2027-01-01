# RFC 0024 v2 · When the pair can take over a full selection

[Proposal](../rfcs/0024-luna-meta.md) · [Installed v1 commands](luna-meta.md) · [Operator checks](../../skills/verify-luna-meta/SKILL.md) · [Executable examples](../../evals/test_pair_schedule_study.py)

**Installed v2.** A new private policy enables a stopped Level 1 handoff, separate queues and bounded allocation. Live acceptance requires a pilot and human review. Keep single-model commands, v1 plans and v1 resumes compatible. Never upgrade a running process in place.

## Capabilities and build order

| Capability | Responsibility | Depends on |
| --- | --- | --- |
| handoff | Inventory the full requested level and prove per-group reuse | v1 archive, people and receipt readers |
| queues | Give two readers independent progress and a single durable writer | handoff |
| allocation | Minimize time to a verified level under hard limits | queues |
| launch | Bind the photographer’s decision to a tested, recoverable plan | all three |

The implementation follows the table order. Keep scheduling policy pure in `src/core/`. Put storage, locks, provider calls and CLI routing in `src/pair/`. A new journal format needs an explicit version and read-only predecessor link. Cache keys change when their content contract changes. Preserve the [existing invariants](../../AGENTS.md) and [v1 safeguards](luna-meta.md#acceptance-requirements) except for the explicit changes here.

## Handoff

1. A read-only audit may run beside Luna and must disclose its observation time and moving counts. Before authoritative import, request a graceful handoff, stop admissions and automatic descent, drain accepted work and acquire the project, people, level and workspace locks in a common order. Re-read the inventory and ledgers under lock. Persist one ownership generation honored by every supported launcher, including after a crash. Reject stale writers. If legacy restarts cannot be fenced, hold. Never run an uncoordinated second writer.
2. This version takes over at a drained checkpoint. An in-process conversion of a running single writer remains out of scope. Transfer pending claims and reservations exactly once. A late reply belongs to its original attempt. For an existing unmodified process use the drained takeover above. Keep the source tree and predecessor receipts read-only. Record a durable release procedure that drains the successor and reconciles every outstanding intent before an authorized rollback.
3. Enumerate all verified archive identities, including earlier keeps, asides and unfiled originals. Hold already moved descendants until there is proof across deeper cuts. Reconstruct **all** queue generations from ordered requests, claims, results, moves, corrections and settlements. A remaining order is only one source. Match IDs, filenames, original hashes and prepared bytes. Different IDs with identical pixels remain distinct. Verify disjoint membership, keep all original short groups intact, and show both distinct photo and group counts. Hold all groups linked by an unresolved overlap. Never derive missing peers from timestamps or directory order.
4. Bind each assignment to project, level, group version, ordered IDs and prepared hashes, prompt, complete context digest, frozen people edition, per-photo tags, exact finalized roster, profiles and output contract. Apply the usual two-photo curator rule once. Later name changes require a successor edition. Rebuild prepared bytes on demand and reject drift before submission. No peer votes, old reasons or Astra picks enter a request.
5. Check historical requests with a versioned adapter for each supported original builder. Verify the exact saved wire against its own identity, Max effort, actual Flex route, account evidence, response ID, usage, cache evidence, speaker, minutes, reasons and filename coverage. Compare the resulting assignment with the target contract. Allow only reviewed transport differences with proven equivalent content. A different guard, schema, output limit or missing prompt proof is incompatible until explicitly validated. Preserve both wire hashes and explain differences. No generic hash bypass.

| Disjoint group class | Plan treatment |
| --- | --- |
| Two verified answers | Join locally, zero calls |
| One verified answer | Preserve it and schedule the proven missing reader on the same peers |
| Proven never submitted | Freeze new groups of ten with a possible short tail, schedule both |
| Known incompatible, settled | Quote a separate replacement for the affected whole groups. Only approved successor assignments count |
| Unknown charge, missing proof, ambiguous membership or unresolved correction | Quarantine the affected set. Reconcile or obtain specific replacement authority with liability retained |

Absence of a receipt cannot prove absence of submission. Resolve identity gaps before a full launch. A reconciled change of membership invalidates both old votes for that assignment. Record any new grouping separately. A later-level start must name exclusions and cannot satisfy full first-level coverage.

## Queues and recovery

- Use one durable key per plan, level, assignment version and role, with distinct attempt IDs. Persist reservation, intent, raw reply, validation, joined vote and level seal in order. Restore valid local evidence before sending. Reject duplicate response identities and replayed claims. A successor may reuse an exact pilot receipt once.
- Keep independent ready queues, cache windows and limits. Release a reader permit when its own request settles. No worker waits for the other role. Retain only IDs and receipts for unmatched groups on disk. Bound in-memory preparation by active capacity. A fast reader may finish the entire level with sufficient reservations.
- Atomically reserve both missing roles, including the single permitted parse repair each, against shared and per-provider request and cold base-cost ceilings. Count historical liabilities, pilot and replacement attempts once. Let an already funded counterpart proceed even with zero unreserved headroom. Wake blocked workers when metered spend releases capacity. Never spend another group’s reservation.
- Keep the Flex seed, probe and 95% reuse checks. Meter Meta independently, with cold processing only under its approved terms. Throttling, cache failure or provider outage pauses that reader’s new work. Other admitted work can progress within funded limits. Stop all new admissions on shared integrity, account, metering, ownership or cap uncertainty. Drain outstanding replies. Keep the same models. A parse repair and a separately authorized replacement have different records.
- Validate two complete receipts before joining by ID. Report both, Luna only, Meta only and neither. Seal when their disjoint union equals every input exactly once, no unresolved intent remains and all evidence verifies. Write joint manifests, two sets of minutes and the parent seal. Only then shuffle joint keeps for the next level. Ordinary plans preserve empty, unanimous, incoming target, no-recursion, round and spend rules. In the [paired working directory](paired-finder.md), even a small mixed cut descends. Budget limits and unresolved work still pause selection. A limit is a pause. Resume after any write boundary without another charge for verified work.

## Allocation

Minimize elapsed time to seal under approved spend, quality, capacity and cache limits. Use validated groups per wall second at the **candidate** concurrency, including unsuccessful time. Count unsatisfied groups once per reader, including in-flight work. Separate inaccessible holds and show an unknown finish time when blocked. Never use submission speed as completion speed.

1. Start with fixed provider ceilings and a shared ceiling for active requests. With spare host capacity both providers may reach their own limits. Treat 64 as a configurable example. Reserve service for each eligible reader where feasible and alternate fairly if only one slot is available.
2. The baseline lends idle slots to a reader with work. For adaptation, enumerate feasible integer allocations. Estimate the slower completion time as the larger of each remaining count divided by its measured rate. Respect account limits, provider cooldowns, host CPU, memory, storage and network pressure. Learn with bounded changes on real work. No extra paid probes for tuning.
3. Use conservative rates from recent samples. If evidence is missing, lend capacity within confirmed limits. Proposed defaults use two consecutive 60-second windows with at least five verified groups per active reader per window, a predicted gain of at least 5%, and a change of one slot per window. Record and pin tunable values. Use the lending baseline on sparse, stale or contradictory samples. Cut admission immediately on overload. Never cancel paid work to resize. Log the measured rates, decision, reason and fallback.
4. Replay the same speed, throttle, cache, cost and failure traces against fixed, lending and adaptive policies. Before live adoption, require repeatable improvement over lending on the target workload without more losses, unauthorized calls or budget violations. Report median and slow-tail time to seal, cache hit fraction, holds and unit cost. Select lending if adaptation cannot demonstrate a gain. An optimal split for one trace is no universal guarantee.

## Launch and recovery interface

Use Node 20 or later in this checkout. Give the wrapper absolute paths. Use owner-only files (0600) and a new private workspace outside Git, the source and the input paths. Keep keys in the checkout environment. Never paste keys, private histories, names or output into GitHub.

### 1. Observe and prepare

```sh
./photo-select-here.sh pair audit --dir "$SOURCE" --legacy
```

`OBSERVATION` includes observation times, active writer, archive size, latest order, tickets, delivery errors and settlements. Counts can overlap. An order gap does not imply loss. Only the locked plan classifies groups.

Arrange an approved graceful stop before the old writer descends. Wait for its pending calls to drain and confirm exit. Disable restarts by older checkouts and schedulers. The installed launcher checks the durable source marker. An older binary cannot be fenced by a file it does not read. Never point two writers at this selection. Do not edit the old archive or erase an unresolved attempt.

Write a reviewed private policy at `$POLICY`. Here is a small illustrative example. These figures grant no authority and are too small for a large collection.

```json
{
  "version": 2,
  "accounts": {"luna":"openai-project-a","meta":"meta-account-b"},
  "priorAccount":"openai-project-a",
  "budgetUsd": 20,
  "requestLimit": 100,
  "luna": {"budgetUsd": 12, "requestLimit": 60},
  "meta": {"budgetUsd": 8, "requestLimit": 60},
  "workers": {"luna": 4, "meta": 4, "shared": 6},
  "pilot": {"groups": 3, "budgetUsd": 2, "requestLimit": 12},
  "editorial": {"minGain": 1, "maxExtraUsd": 5, "maxReviews": 50},
  "reserveBytes": 1073741824,
  "rounds": 2,
  "targetLevelSize": 10
}
```

Account labels identify the operator's accounts. For ordinary Flex reuse, attest the prior account via `priorAccount` only with supporting records. Labels cannot prove account ownership. Both credentials bind locally to the pilot and successor. Provider limits default to the common ceilings. Costs are estimated base USD with at most six decimal places. Cumulative limits include pilot and replacement work across rounds. Sunk predecessor costs are shown separately. Confirm funding with each account. Leave reserve for the last possible repair. Set the disk floor for local needs. For plans without a working directory, one round stops after Level 1 and target size is optional.

```sh
./photo-select-here.sh pair plan --dir "$SOURCE" --level 1 --basis catch-up \
  --context "$CONTEXT" --curators "$CURATORS" --workspace "$PAIR" \
  --schedule auto --policy "$POLICY"
```

Use the complete project root and exactly the original sourcebook, curator list and people edition. `--basis fresh` is limited to an unused source. The planner checks each image against the archive and filing evidence, rebuilds the original ordinary Flex panel when possible and verifies dispatch hashes on demand. The supported adapter is `ordinary-flex-panel-v1`. It preserves the original panel instructions for the missing Meta reader. Account, profile, request and output compatibility are checked separately. The private plan lists each group's IDs in order, its class and any proof. Already charged, verified incompatible groups require approval for a new reading. Missing metering, unknown Batch completion, unresolved overlaps, active local reviews and existing descendant cuts block this transfer. Restoring the original receipts is essential. The importer cannot infer a bill from a filename.

### 2. Claim the source

Inspect the private plan, Level 1 request counts, reuse totals, first-level cold and repair bounds, named destinations, costs and stop conditions. Use its `digest` for takeover. If priced replacements exist, inspect the exact list before explicitly adding `--accept-replacements`. A held classification produces no launchable plan.

```sh
./photo-select-here.sh pair takeover --workspace "$PAIR" --approve "$PLAN_DIGEST"
./photo-select-here.sh pair ready --workspace "$PAIR"
```

The owner is a private sibling of the source. The workspace contains the immutable plan, receipt files and hash-linked journal. Repeating a takeover after loss of acknowledgement is safe for the same generation. A release permanently closes it. Audit, planning, takeover, status, readiness, settlement, approval and release have no provider calls. Only pilot, run and resume can spend.

### 3. Verify the pilot

`HOLD` reports a missing check or unresolved decision. `PILOT_ONLY` permits only a separately authorized subset under its smaller ceilings. Verify the pilot group indices, profiles, accounts, potentially identifying photo tags, context, transfer and retention rules, cache terms, spending and one parse repair before using the pilot digest.

```sh
./photo-select-here.sh pair pilot --workspace "$PAIR" --approve "$PILOT_DIGEST" \
  --accept-private-inputs --accept-retention --allow-cold --allow-repair
./photo-select-here.sh pair ready --workspace "$PAIR"
```

The pilot uses the exact planned assignments. A long prefix needs two new Luna groups for a seed and probe when available. A recursive launch requires a fresh Luna test and enough groups for the applicable cache check. Prefer at least three pilot groups when testing reuse too. A fully reusable first level can pilot only Meta with one round. A later invocation starts a new cache window. Verified pilot decisions are credited once.

### 4. Decide whether to continue

Check actual spend, reservations, forecast and any warning. The forecast multiplies observed pilot costs by remaining Level 1 groups. Prompt reuse, future retention and elapsed times can change. The readiness check holds if even the minimum remaining requests plus final repair reservations exceed limits. A cold or repair-heavy workload may still pause at a cap.

Follow the [blind comparison](../rfcs/0020-multiround-selection.md). The private review JSON must contain `reviewDigest` from the post-pilot check, `evidenceSha256` of the private record, true values for `blind`, `untouched` and `independent`, the integer counts `reviewed`, `baseline`, `random`, `paired` and numeric `extraUsd`. Compare equal review workloads. Paired recoveries must beat the better control by at least the specified gain within both limits. This is the photographer's attestation. Software validates the binding and thresholds. It cannot perform the human review.

```sh
./photo-select-here.sh pair approve --workspace "$PAIR" --approve "$REVIEW_DIGEST" \
  --review "$REVIEW" --accept-private-inputs --accept-retention \
  --allow-cold --allow-repair --confirm-editorial-review
./photo-select-here.sh pair ready --workspace "$PAIR"
```

Only `READY` returns the single full command with the successor `launchDigest`. Receipt checks, source evidence, policy, tariff freshness, runtime, ownership and account binding are rechecked before starting. The first start consumes that authorization. The pilot cannot be replayed as a fresh job.

### 5. Follow and recover

For full v2 runs see [local decision recovery and bounded retries](paired-recovery.md). Check saved decisions first. Only an explicit `--retry-limit N` grant permits routine replacement requests. The run shares this limit across readers, restarts and levels. Inspect the remaining allowance before resuming. A verified retry can leave the original charge unresolved.

Use `./photo-select-here.sh pair status --workspace "$PAIR"`. Inspect both readers' groups and photos, adopted work, queued and unacknowledged attempts, outstanding reservations in micro-USD, joins, pauses, cache evidence, limits, throughput and estimated seconds. An in-flight intent after a crash can be ambiguous. Treat absent or stale estimates as unknown. Each level has `order.json`, private replies with minutes, per-group votes and a final `seal.json` containing joint keep and aside IDs. The next cut uses only these joint keeps. The original folders do not move. When a [working directory](paired-finder.md) is bound, it contains independent photographs. The selector moves those files and starts each new level in its parent's `_keep` folder.

After an interruption, repeat the same pilot command for a pilot or use `pair resume` with the launch digest and identical consent switches for full work. Allow replies to drain on Control-C. Inspect holds. Only add `--replace ATTEMPT` for one specifically authorized paid replacement. Earlier exposure remains reserved. A late, conflicting local reply blocks automatic progression. A billing error or unclassified 429 stops new work globally. An explicitly classified throttle pauses the affected reader.

A verified replacement can still have unresolved historical liability. Supply `pair settle --workspace "$PAIR" --approve "$PLAN_DIGEST" --settlement "$FILE"` before approval or sealing. Use a private JSON object with `version` 1, `plan` equal to the plan digest and an `entries` array covering every outstanding superseded attempt exactly once. Each entry has `role`, `attempt`, `account`, `outcome`, `micros` and `evidence` (provider confirmation SHA-256). Use `charged` with a positive amount within the reservation or `not-billed` with zero. The journal retains the conservative debit.

For authorized rollback, stop admissions, drain and check all attempts, then use `pair release --workspace "$PAIR" --approve "$PLAN_DIGEST"`. Paid work requires `--acknowledge-prior-spend` and remaining unsettled attempts require `--settlement "$FILE"`. A prior writer cannot consume the paired manifests. Assess repeat charges before restoring it. Never delete an owner file by hand.

### Automatic recovery for full runs

For an explicit Flex capacity error or a large backlog of funded pairs, [check the provider reason, advance limit and reservations](paired-capacity.md). A supported stopped throughput release has a [separate upgrade procedure](paired-capacity.md#upgrade-a-stopped-throughput-release).

On full v2 runs and resumes, [isolate a single eligible transport failure](paired-throughput.md) when recent verified responses establish reader health. A burst, explicit backoff, throttle or insufficient evidence parks the affected reader. Keep the attempt and its full cost reservation. Other readers can continue. Finish outstanding calls and return prepared, unsent groups to their existing reservations. A timer wakes the scheduler even when both readers are idle. Control-C cancels the timer.

Check service on the next eligible assignment after at least 30, 60 and 120 seconds. Respect a longer provider delay and leave waits over an hour to the operator. Only an explicitly funded retry can repeat an eligible uncertain send. Admit one group at a time while rebuilding the cache window. Give cache initialization priority at the next local preparation slot. A seed alone cannot reset the failure limit. Once reuse passes or an authorized cold reply verifies, restore concurrency in [bounded waves](paired-throughput.md#decide-what-waits) within the original limits. Stop that reader after three unsuccessful checks. Real cache misses, unclassified quota or account errors, missing metering and integrity failures retain their separate safeguards. Explicit replacements and pilots do not perform automatic service checks.

For the drained 256-worker Level 1 speaker upgrade only, preview the successor with `pair upgrade --service-recovery --workspace "$PAIR" --approve "$PLAN_DIGEST" --release "$RELEASE" --workers 256 --dry-run`. Check the prior release, matching launch, both service holds, no outstanding sends and unchanged limits. Installing the reviewed successor without `--dry-run` adds a linked receipt. Resume separately using the original approval. Preserve earlier review holds for reconciliation before sealing.

If a connection fails, a response breaks while reading, or the provider envelope cannot be decoded, keep the uncertain send and its charge. The failed stage is recorded as `request`, `body` or `envelope`, without logging private response text. Apply the recorded deadline to the affected request or reader. Credential checks, certificate or redirect faults and failures outside the transport boundary require inspection. The terminal distinguishes provider recovery from a global stop while outstanding requests drain.

The service release can transfer a drained transport stop with a new uncertain attempt to the reviewed successor. Use the same upgrade command with `--transport-recovery --stopped-tip "$STOPPED_TIP"` in place of `--service-recovery`. Verify both prior receipts, the exact inactive journal tip, no open intents and the command preview. A changed tip invalidates the handoff.

### Scheduling evidence

`fixed` uses bounded shares. `lend` lends idle slots. The default `auto` uses lending until a private `compare` record attests matched trials. Include `evidenceSha256`, `trials`, `lendingMedianMs`, `adaptiveMedianMs`, `lendingP95Ms`, `adaptiveP95Ms`, `withinCost` and `noLosses`. Require three or more trials, at least 5% median improvement, no slower p95 and both checks true. Even then the runtime requires fresh measurements and backs off on pressure. Record cache fraction, losses, holds and unit cost with the trace. A prediction alone cannot enable a tuning trial.


## Implementation exit tests

Run `npm run evals:pair` and `npm run hillclimb`. The [offline examples](../../evals/test_pair_schedule_study.py) test arithmetic and invariants only. Use the [native fixture](../../tests/pairLegacy.test.js), [owner](../../tests/pairOwnership.test.js), [queues](../../tests/pairQueues.test.js), [allocation](../../tests/pairAllocation.test.js) and [CLI recovery](../../tests/pairLaunch.test.js) suites to evaluate these requirements. All automated traffic uses fixtures.

- Generate a native Flex fixture through the ordinary provider with simulated transport and actual temporary file moves. Interrupt mid-level. Import multiple orders and short tails, an earlier effort, a late reply and a settled conflict. Verify exact dispatch counts, held liability and unchanged originals. A fixture produced solely by the paired builder cannot establish compatibility.
- Pause Meta, then Luna, through an entire funded level. Let each overtake the other. Verify bounded memory, no premature descent, identical vote outputs, no deadlock with one funded group and recovery from provider and host backpressure.
- Kill and resume around handoff, intent, raw publication, vote and seal. Reject stale writers, concurrent starts, payment drift, changed tags, missing peers and an unconfirmed 520. Exercise a specific approved replacement and a late duplicate.
- Prove a missing live or editorial decision blocks launch. Re-read the approved full plan after pilot, run one start twice, verify no duplicate work, complete two levels and demonstrate a safe rollback on synthetic data.

### Restoring previously settled work from a private recovery directory

The optional `recovery` object in a catch-up policy requires four fields.

| Field | Meaning |
| --- | --- |
| `directory` | Canonical absolute path of the private recovery tree. It contains the saved Batch statuses, results and input index plus the isolated replacement records. |
| `settlements` | Exact set of SHA-256 digests of all reviewed settlement records on this level. A changed or additional settlement requires a new review. |
| `maxOverlapPhotos` | Upper bound on distinct names covered by both an ordinary earlier ticket and a sealed replacement. |
| `maxUncertainRequests` | Upper bound on original HTTP 520s with a verified, already completed replacement. |

Use the original account declaration. Check the local plan before accepting any replacements. The pilot and the full selection retain separate approvals. The original writer stays in charge until an exclusive handoff.

1. Verify the original inputs, service tier, application records, moves, raw responses and usage. Pin external evidence digests and recheck them at takeover and resume. Include verified prior charges once. Keep the possible cost of each qualified original HTTP 520 in a separate estimate and mark its billing status unknown. An unacknowledged live dispatch still blocks.
2. Preserve the original queue groups when a sealed repair redistributed all their photos. For earlier tickets, retain the original peer list and require proof of every unaffected filing. Read the entire conflicting group again. Only the remaining uncovered applications from the repair enter their own groups, in recorded order. Every new group gets both readers. Missing peers, incomplete group coverage, conflicting ordinary owners and unbound repairs stop the transfer.
3. A metered ordinary reply with invalid filename coverage may be quoted for replacement if the original claim binds the exact input, every photo is still at source, and the group matches the queue. An ordinary filename correction requires a new reading. The plan lists replacement photo counts by reason.
4. For an exact original Max Flex request, check the stored response against the ordinary free-text speaker schema. Preserve its labels and flag nonliteral dialogue in the proof and report. Filenames, decisions, billing and the recorded roster remain independently checked. New dispatches retain their strict roster validation. Historical receipts cannot be sent.

### Stage a small pilot before decoding the full archive

For a stopped Level 1 catch-up only, set `"pilotFirst": true` in the **private** v2 policy before planning. The default remains full verification during planning. Use this option when an unrelated image needs investigation. Keep that photo with its original group. Preserve the archive, filing, people edition, context, ordinary evidence and prior charges.

Planning still checks all members, both file generations, manifest identities, the legacy ledger, settlements and exact assignments. Earlier prepared image hashes outside the pilot are candidates. Only the selected groups receive newly verified archive and filing hashes, a strict render, reconstruction of both requests and verification of any adopted vote. A broken pilot image stops planning. The preview quotes a conservative cost while other candidates remain pending. The global ceiling and a takeover confer no permission to launch.

After `pilot-complete`, expect a verification hold. The default **offline** step checks the whole archive. For a long scan, see [per-group verification](#verify-remaining-groups-before-dispatch).

```sh
./photo-select-here.sh pair verify --workspace "$PAIR"
./photo-select-here.sh pair ready --workspace "$PAIR"
```

Verification checks both copies, rendering, historical preparations, saved votes and both requests for every group. It sends no requests. Keep the resulting `full-verification.json` with the owner and journal. A failed check withholds the review digest. Check the reported photo ID against the private inventory. Never truncate a group, invent a decision, replace the original in place or turn off strict decoding. Changes to a pinned source or implementation require a reconciled successor. Preserve the paid pilot record during that transition.

When verification succeeds, the journal binds the new evidence to the unchanged pilot plan. Approval still requires independent blind review and separate authority for full spending. Full runs and resumes check this evidence before dispatch. See [the offline examples](../../tests/pairPilotFirst.test.js).

### Keep an unreadable JPEG with its original peers

After a completed staged pilot, opt into a local scan. Use the one-based group number from the **paired** order for an optional priority check. This changes verification order only.

```sh
./photo-select-here.sh pair verify --workspace "$PAIR" --isolate-decode-errors
./photo-select-here.sh pair status --workspace "$PAIR"
./photo-select-here.sh pair ready --workspace "$PAIR"
```

- For an interrupted scan, repeat the first command. Use `--first-group N` to check a suspect group first. The journal stores the verifier identity, image evidence and both request hashes in checkpoints of up to 12 groups. Restart rechecks source and filing generations, the ledger and pilot before reusing a checkpoint. An interrupted checkpoint may need local reprocessing.
- The supported three-group predecessor pilot can upgrade once with `--upgrade-plan ORIGINAL_PLAN_DIGEST` on this verification command. The verifier checks the exact prior runtime, policy, renderer, transport, receipts, plan and ownership. It pins the successor runtime alongside the unchanged plan.
- A repeated recognized JPEG decoder failure after matching both file hashes can hold a non-pilot group with no prior preparation for that image. Check every peer. Create no shortened request, vote or reservation. Changed sources, prior evidence mismatches, candidate reuse failures, unknown errors and damaged pilot frames still stop verification. Without the option, decoding remains strict for every group.
- Check `imageHolds` for the group number, ordered photo IDs, failures and reasons. `checkedGroups` includes holds. In full-scan mode, finish the pass to get `verified-with-holds` and a review digest in readiness. The review binds the exact exceptions. Approval also requires `--accept-image-holds`, independent blind review and separate spending authority. The original historical report remains unchanged. New estimates and queues exclude the held groups.
- When all eligible work is filed, `image-review-required` keeps Level 1 open. There is no level seal, automatic exclusion, or descent. Preserve the original group and receipts for a reviewed successor. Never edit the archive, pilot or verification files to clear a hold.

### Verify remaining groups before dispatch

After a staged pilot, before verification finishes, optionally defer the remaining Level 1 checks. This allows paid work to begin while other groups can still fail. Both flags are required.

```sh
./photo-select-here.sh pair verify --workspace "$PAIR" --isolate-decode-errors --per-group
./photo-select-here.sh pair ready --workspace "$PAIR"
```

1. This offline step keeps completed checkpoints and holds, checks the pilot and any requested `--first-group N`, and writes `per-group-verification.json`. To carry a partial scan across the supported scanner upgrade, add `--upgrade-plan "$PLAN_DIGEST"`. The journal binds the predecessor and successor to the original plan. Other runtime changes require reconciliation.
2. At `per-group-ready`, run `pair ready`. Expect `HOLD` with `verificationMode: "per-group"` and a `reviewDigest` if the checks pass. Inspect `checkedGroups`, `pendingGroups`, `pendingPhotos` and `imageHolds`. Treat `pendingReusePhotos` as provisional. Only `verifiedReusePhotos` have confirmed reuse.
3. Add `--accept-per-group` to the standard **approval** command to accept deferred checks and possible later holds. Also add `--accept-image-holds` for known holds. Keep the blind review, transfer terms and separate spending decision. Use the launch command only at `READY`.
4. Before either reader sends, verify both copies, strict rendering, both requests and any prior vote for that group. Journal the result for resume. A qualifying JPEG failure holds all peers without requests or votes. Other groups can finish, but any hold prevents sealing and descent. Source drift and unclassified failures still stop work.

### Direct owner authorization for a per-group plan

The default requires independent editorial evidence. If the owner explicitly decides to skip that comparison for a specific verified per-group plan, substitute `--skip-editorial-review PLAN_DIGEST` for both `--review FILE` and `--confirm-editorial-review` on approval. Use the same substitution for the confirmation flag on run and resume. Retain the separate `--approve` digest for each stage, transfer consents, charges, holds and verification flags. A missing ballot or an elapsed wait never authorizes this choice.

The acceptance contains an owner record and a distinct launch digest bound to this plan, pilot, transport, verification, runtime and ceilings. No review, votes, score or improvement over controls may be inferred. The original per-group scanner evidence stays immutable. The runner recognizes that scanner only at explicit approval and pins its successor for continuation. A different runtime after approval requires reconciliation. All input, accounting, recovery, hold and level completion rules still apply.

### Live Terminal readback

In an approved v2 command, insert `--readback` immediately after `pair run` or `pair resume` and before `--workspace DIR`. Use a private Terminal. Control-C pauses the writer and lets requests drain. The observer reads the existing checkpoint silently and prints newly verified readings with fictional speaker labels, tag additions, exact speaker counts, votes and reasons. Historical Luna readings are marked as reused. Held responses stay out of the discussion. The joint summary lists photos only one model kept.

`./photo-select-here.sh pair readback --workspace DIR` follows new events independently. Control-C there closes only the display. Append `--summary` for a one-time aggregate without the private text.

Progress counts photographs with both votes filed against all photos on this level. The slower queue sets the ETA, excluding review. The forecast adds each reader's measured base cost per completed paid group times its remaining queue to the level meter. It includes pilot work and metered failures, excludes previously purchased Luna readings, reservations and future replacements, and assumes similar cache use. Stale or paused queues suppress projections. An unpriced outcome makes the meter partial and hides the forecast. These figures do not change the spending cap.

### Speaker labels and shared workers

New v2 runs allow 1–2,000 workers in total. Both queues share this ceiling.
Cache admission, local preparation, provider holds and host pressure can
reduce concurrency. The ceiling does not change either spending limit.

Paired replies keep the raw transcript. If strict validation fails on a
speaker, a unique match in the same group's frozen roster may resolve
a title, typographic variant, omitted parenthesized description or titled
surname. The reader checks the entire answer again against the roster.
Readback separates exact turns from matched ones. Ambiguous or unknown
speakers stay unverified. A full v2 run can retain independently complete
decisions with a dialogue warning. Unsafe replies and incomplete decisions
cannot supply a vote.

A paused Level 1 per-group owner run from the supported predecessor can
adopt this release offline. Check the plan, release and intended worker
count. Compute the release digest from the reviewed checkout with
`node --input-type=module -e "import {release} from './src/pair/speakerUpgrade.js'; console.log(release())"`.
Use `pair upgrade --workspace DIR --approve PLAN_DIGEST --release RELEASE_DIGEST --workers N --dry-run`
before applying the same command without `--dry-run`. Under the existing
writer locks the upgrade records the release and worker ceiling, rechecks
saved final replies, and appends receipts only for proven label recoveries.
It preserves the original plan, billing history, approval, requests and
unsettled holds. No network requests occur during the upgrade. Only the
normal authorized resume may send new work. Use the approved launch digest
and original owner flags for that resume, without a replacement flag.

## Automatic throughput

See [adaptive preparation and reader health](sustained-throughput.md) for the opt-in scheduler, the five worker ceilings tested, queue memory bounds and stopped upgrade. Existing assignments determine request formatting for both providers. New assignments use the original filenames. A saved verified ballot is reused. An earlier short label remains bound to its own photographic group.
