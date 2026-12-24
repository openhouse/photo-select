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
- Keep the Flex seed, probe and 95% reuse checks. Meter Meta independently, with cold processing only under its approved terms. Throttling, cache failure or provider outage pauses that reader’s new work. Other admitted work can progress within funded limits. Stop all new admissions on shared integrity, account, metering, ownership or cap uncertainty. Drain outstanding replies. Never automatically retry an ambiguous send or switch models. A parse repair and a separately authorized replacement have different records.
- Validate two complete receipts before joining by ID. Report both, Luna only, Meta only and neither. Seal when their disjoint union equals every input exactly once, no unresolved intent remains and all evidence verifies. Write joint manifests, two sets of minutes and the parent seal. Only then shuffle joint keeps for the next level. Preserve empty, unanimous, incoming target, no-recursion, round and spend rules. A limit is a pause. Resume after any write boundary without another charge for verified work.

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

Account labels identify the operator's accounts. For ordinary Flex reuse, attest the prior account via `priorAccount` only with supporting records. Labels cannot prove account ownership. Both credentials bind locally to the pilot and successor. Provider limits default to the common ceilings. Costs are estimated base USD with at most six decimal places. Cumulative limits include pilot and replacement work across rounds. Sunk predecessor costs are shown separately. Confirm funding with each account. Leave reserve for the last possible repair. Set the disk floor for local needs. One round stops after Level 1. Target size is optional.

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

Use `./photo-select-here.sh pair status --workspace "$PAIR"`. Inspect both readers' groups and photos, adopted work, queued and unacknowledged attempts, outstanding reservations in micro-USD, joins, pauses, cache evidence, limits, throughput and estimated seconds. An in-flight intent after a crash can be ambiguous. Treat absent or stale estimates as unknown. Each level has `order.json`, private replies with minutes, per-group votes and a final `seal.json` containing joint keep and aside IDs. The next cut uses only these joint keeps. The original folders do not move.

After an interruption, repeat the same pilot command for a pilot or use `pair resume` with the launch digest and identical consent switches for full work. Allow replies to drain on Control-C. Inspect holds. Only add `--replace ATTEMPT` for one specifically authorized paid replacement. Earlier exposure remains reserved. A late, conflicting local reply blocks automatic progression. A billing error or unclassified 429 stops new work globally. An explicitly classified throttle pauses the affected reader.

A verified replacement can still have unresolved historical liability. Supply `pair settle --workspace "$PAIR" --approve "$PLAN_DIGEST" --settlement "$FILE"` before approval or sealing. Use a private JSON object with `version` 1, `plan` equal to the plan digest and an `entries` array covering every outstanding superseded attempt exactly once. Each entry has `role`, `attempt`, `account`, `outcome`, `micros` and `evidence` (provider confirmation SHA-256). Use `charged` with a positive amount within the reservation or `not-billed` with zero. The journal retains the conservative debit.

For authorized rollback, stop admissions, drain and check all attempts, then use `pair release --workspace "$PAIR" --approve "$PLAN_DIGEST"`. Paid work requires `--acknowledge-prior-spend` and remaining unsettled attempts require `--settlement "$FILE"`. A prior writer cannot consume the paired manifests. Assess repeat charges before restoring it. Never delete an owner file by hand.

### Scheduling evidence

`fixed` uses bounded shares. `lend` lends idle slots. The default `auto` uses lending until a private `compare` record attests matched trials. Include `evidenceSha256`, `trials`, `lendingMedianMs`, `adaptiveMedianMs`, `lendingP95Ms`, `adaptiveP95Ms`, `withinCost` and `noLosses`. Require three or more trials, at least 5% median improvement, no slower p95 and both checks true. Even then the runtime requires fresh measurements and backs off on pressure. Record cache fraction, losses, holds and unit cost with the trace. A prediction alone cannot enable a tuning trial.


## Implementation exit tests

Run `npm run evals:pair` and `npm run hillclimb`. The [offline examples](../../evals/test_pair_schedule_study.py) test arithmetic and invariants only. Use the [native fixture](../../tests/pairLegacy.test.js), [owner](../../tests/pairOwnership.test.js), [queues](../../tests/pairQueues.test.js), [allocation](../../tests/pairAllocation.test.js) and [CLI recovery](../../tests/pairLaunch.test.js) suites to evaluate these requirements. All automated traffic uses fixtures.

- Generate a native Flex fixture through the ordinary provider with simulated transport and actual temporary file moves. Interrupt mid-level. Import multiple orders and short tails, an earlier effort, a late reply and a settled conflict. Verify exact dispatch counts, held liability and unchanged originals. A fixture produced solely by the paired builder cannot establish compatibility.
- Pause Meta, then Luna, through an entire funded level. Let each overtake the other. Verify bounded memory, no premature descent, identical vote outputs, no deadlock with one funded group and recovery from provider and host backpressure.
- Kill and resume around handoff, intent, raw publication, vote and seal. Reject stale writers, concurrent starts, payment drift, changed tags, missing peers and an unconfirmed 520. Exercise a specific approved replacement and a late duplicate.
- Prove a missing live or editorial decision blocks launch. Re-read the approved full plan after pilot, run one start twice, verify no duplicate work, complete two levels and demonstrate a safe rollback on synthetic data.
