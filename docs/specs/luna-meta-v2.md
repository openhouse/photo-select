# RFC 0024 v2 · When the pair can take over a full selection

[Proposal](../rfcs/0024-luna-meta.md) · [Installed v1 commands](luna-meta.md) · [Operator checks](../../skills/verify-luna-meta/SKILL.md) · [Executable examples](../../evals/test_pair_schedule_study.py)

**Proposed.** The existing CLI cannot join a running job, import part of a level or allocate workers dynamically. Keep single-model commands, v1 plans and v1 resumes compatible. Never upgrade a running process in place.

## Capabilities and build order

| Capability | Responsibility | Depends on |
| --- | --- | --- |
| handoff | Inventory the full requested level and prove per-group reuse | v1 archive, people and receipt readers |
| queues | Give two readers independent progress and a single durable writer | handoff |
| allocation | Minimize time to a verified level under hard limits | queues |
| launch | Bind the photographer’s decision to a tested, recoverable plan | all three |

Build and test in table order. Keep scheduling policy pure in `src/core/`. Put storage, locks, provider calls and CLI routing in `src/pair/`. A new journal format needs an explicit version and read-only predecessor link. Cache keys change when their content contract changes. Preserve the [existing invariants](../../AGENTS.md) and [v1 safeguards](luna-meta.md#acceptance-requirements) except for the explicit changes here.

## Handoff

1. A read-only audit may run beside Luna and must disclose its observation time and moving counts. Before authoritative import, request a graceful handoff, stop admissions and automatic descent, drain accepted work and acquire the project, people, level and workspace locks in a common order. Re-read the inventory and ledgers under lock. Persist one ownership generation honored by every supported launcher, including after a crash. Reject stale writers. If legacy restarts cannot be fenced, hold. Never run an uncoordinated second writer.
2. An upgraded single writer may add Meta at a journal checkpoint after approval of the new generation. Transfer pending claims and reservations exactly once. A late reply belongs to its original attempt. For an existing unmodified process use the drained takeover above. Keep the source tree and predecessor receipts read-only. Record a durable release procedure that drains the successor and reconciles every outstanding intent before an authorized rollback.
3. Enumerate all verified archive identities, including earlier keeps, asides, moved descendants and unfiled originals. Reconstruct **all** queue generations from ordered requests, claims, results, moves, corrections and settlements. A remaining order is only one source. Match IDs, filenames, original hashes and prepared bytes. Different IDs with identical pixels remain distinct. Verify disjoint membership, keep all original short groups intact, and show both distinct photo and group counts. Hold all groups linked by an unresolved overlap. Never derive missing peers from timestamps or directory order.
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

These **future examples** describe the contract. Current flags are documented in [v1](luna-meta.md). Start with today’s read-only `./photo-select-here.sh pair audit --dir "$SOURCE" --level 1`. For takeover, perform the authorized handoff first. Provide the full original project root, a new private workspace and a reviewed private policy file.

```sh
./photo-select-here.sh pair plan --dir "$SOURCE" --level 1 --basis catch-up \
  --context "$CONTEXT" --curators "$CURATORS" --workspace "$PAIR" \
  --schedule auto --policy "$POLICY"
./photo-select-here.sh pair ready --workspace "$PAIR"
```

The policy pins the two account labels and destinations, model profiles, transfer scope, prior-work rules, provider and aggregate ceilings, scheduler limits, stop conditions, approved pilot size and editorial criteria. Plan, audit, status and readiness are local. Explicitly price a bounded live pilot separately. A preview, study authorization or credential never confers permission to start.

Proposed pilot entry point is `./photo-select-here.sh pair pilot --workspace "$PAIR" --approve "$PILOT_DIGEST"` with the private-input, retention, cold-price and repair switches. Bind that digest separately to authorized destinations, subset, limits and the parent plan. A test lacking eligibility for the primary comparison stays a separate study. After the pilot, freeze a successor launch digest over the plan, verified receipts, remaining authority and evidence. Collect the photographer’s approval of that digest. Further unreviewed changes require re-planning.

| Readiness check | Required evidence |
| --- | --- |
| Coverage | Full identified level, no unexplained IDs, disjoint groups, named exclusions zero for Level 1, verified ownership and available private storage |
| Reuse | Counts by group and photo for each class and role, differences from predecessor, exact fresh and replacement list, no unapproved duplicate risk |
| Economics | Sunk, authorized pilot, outstanding liability and new spend separately. Expected, cold and repair bounds, current rates, remaining provider and aggregate funds and request limits. Show only supportable projections across later levels and warn if caps may pause progress |
| Acceptance | Passing real CLI recovery cases, a separately authorized small live test of both paths including cache and metering, and operator acceptance of the blind comparison on untouched groups under the intended schedule |
| Approval | Exact plan digest, provider identities and accounts, private photos, complete context, roster, potentially identifying tags, retention, cold pricing, repair and stop terms |

Use `HOLD` for failed or missing checks, with counts, a reason and a next action. Use `PILOT_ONLY` when only the separately approved pilot qualifies. A pilot command must enforce its own subset and ceiling. Use `READY` only when the full packet is complete and the photographer's recorded decision matches. Recheck the digest, evidence generation and policy under lock at launch. Any drift invalidates readiness. Handoff and rollback need their own authenticated ownership transitions.

Offer one copyable command only at `READY`. Keep secrets out of arguments. Reuse the existing explicit consent switches. Bind readiness to the reviewed plan and consume it once without duplicating the pilot.

```sh
./photo-select-here.sh pair run --workspace "$PAIR" --approve "$PLAN_DIGEST" \
  --accept-private-inputs --accept-retention --allow-cold --allow-repair \
  --confirm-editorial-review
```

Status must show per-reader verified, reused, queued, in-flight and held groups and photos, the four joined counts, backlog, actual concurrency, cache evidence, spend, remaining reservations, level ETA and uncertainty. Restart through `pair resume` under the original limits, with an explicit attempt ID for any replacement. Never imply a fresh run is safe after a partial write.

## Implementation exit tests

Run `npm run evals:pair` and `npm run hillclimb`. The [offline examples](../../evals/test_pair_schedule_study.py) test arithmetic and proposed invariants only. Require these additional tests on the actual v2 CLI before allowing Go.

- Generate a native Flex fixture through the ordinary provider with simulated transport and actual temporary file moves. Interrupt mid-level. Import multiple orders and short tails, an earlier effort, a late reply and a settled conflict. Verify exact dispatch counts, held liability and unchanged originals. A fixture produced solely by the paired builder cannot establish compatibility.
- Pause Meta, then Luna, through an entire funded level. Let each overtake the other. Verify bounded memory, no premature descent, identical vote outputs, no deadlock with one funded group and recovery from provider and host backpressure.
- Kill and resume around handoff, intent, raw publication, vote and seal. Reject stale writers, concurrent starts, payment drift, changed tags, missing peers and an unconfirmed 520. Exercise a specific approved replacement and a late duplicate.
- Prove a missing live or editorial decision blocks launch. Re-read the approved full plan after pilot, run one start twice, verify no duplicate work, complete two levels and demonstrate a safe rollback on synthetic data.
