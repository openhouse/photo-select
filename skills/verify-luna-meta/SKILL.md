---
name: verify-luna-meta
description: Verify Luna Max and Meta Xhigh selection, distinguish v1 from v2 takeover and evaluate full-run readiness.
---

# Review a second reading

For a [paired working directory](../verify-paired-finder/SKILL.md), check the physical files, late additions and release receipt before resuming. The full archive precedes filing. A complete mixed cut continues inside `_keep`, even below the ordinary target size. Existing financial limits and holds remain binding.

Read [RFC 0024](../../docs/rfcs/0024-luna-meta.md) and its [acceptance contract](../../docs/specs/luna-meta.md). Work offline from the repository root.

1. Run `npm run evals:pair`. For the saved vote cases alone run `python3 -B -m unittest discover -s evals -p 'test_luna_meta_study.py' -v`. Investigate changed evidence digests before drawing conclusions.
2. Check 500 input photos, 304 Astra picks and four disjoint buckets. Report both 344/500 retained and 268/304 recovered. Explain the cost of 34 extra reviews. Keep dialogue holds visible alongside audited decisions in the [study notes](../../docs/specs/multiround-study.md).
3. Identify the desired starting level. Recovering first-cut asides requires their original peers. Starting from Luna keeps answers a different question. Mark active runs, mixed efforts, uncertain charges or missing group proofs as holds.
4. Record separately what the saved decisions establish, what synthetic cases check and what still needs live and editorial acceptance. Keep private inputs local. This review starts no jobs, authorizes no transfers and changes no production folders.
5. Before recommending adoption, compare the [blinded pilot](../../docs/rfcs/0020-multiround-selection.md) with a matched review workload. Report losses outside the Astra reference too.

## When changing worker availability

Follow the [paired worker procedure](../../docs/specs/paired-capacity.md#increase-paired-worker-availability).
Check the foreground process, stopped tip, worker receipt, host file limit
and earlier service errors before a change. Use a locked preview. Verify
unchanged votes, budget and retry history before resuming. Compare requests
in flight, local work and new Finder filings across equal intervals.
A first HTTP 402 stops admissions. Keep it out of the routine retry queue.
Run `npm run evals:paired-workers` offline and report the simulated peak
separately from live occupancy.

## Work through a v2 handoff

Read the [installed contract and policy example](../../docs/specs/luna-meta-v2.md) and [scheduling evidence](../../wiki/pair-scheduling.md). Follow the steps below in the installed checkout. An active ordinary job stays in charge until a separate, authorized handoff.

1. Use `./photo-select-here.sh pair audit --dir "$SOURCE" --legacy`. Record both timestamps, writer state, full archive and latest order, missing status, other efforts and corrections. Counters overlap. A gap only identifies records to investigate. Never claim that these are lost photographs or adoptable receipts.
2. Before takeover, get a graceful drain before Level 2 and retire any launcher that ignores the new owner marker. Inspect the full project with `pair plan --basis catch-up --level 1 --policy "$POLICY" --schedule auto` and the original root, people, context, curators and a fresh private workspace. Never duplicate the folder or merge keeps manually. Use `--basis fresh` only for an unused source.
3. Check the original ordered peers of every assignment including short tails, ordinary Flex prompt, bytes, account evidence, usage, prior spend and paired request hashes. Check both group and photo counts for reuse, fresh, replacement and held work. Compare the remaining costs, cold reserve, repair limits, retention and workers with the photographer's limits. Resolve every gap before launch. Never use a forecast as authority.
4. Use `pair takeover` only with the plan digest. Explicitly approve priced replacements if present. Use `pair ready`. At `HOLD`, report the reason and next step. At `PILOT_ONLY`, inspect subset and ceiling and obtain specific pilot authority before `pair pilot`. Check long-context seed and probe, account binding, Meta spending and minutes. Preserve the pilot receipts.
5. Compare fixed, lending and adaptive policies with the same traces and limits. Log median, p95, cost, losses, stalls and cache fraction. Choose lending on sparse evidence. Only include verified comparisons in the policy. Check ETA against actual completions, including throttle time. An idle slot can move to a different reader without changing any photo assignment.
6. Obtain independent blind review of untouched groups against the two controls. Check reviewed count, extra cost and improvement. Bind the private review to the evidence and the review digest through `pair approve`. Only give the photographer the command emitted at `READY`. Review separate consent for destinations, private images, complete context, tags, retention, cold pricing and repair. An offline pass, a credential and a previous benchmark each provide no spending authority.
7. On interruption, use `pair status`. Re-enter the same pilot or use `pair resume` for full work with its launch digest and original switches. Check the retry allowance below first. For a separately authorized targeted replacement use `--replace` with the exact attempt. Check `unsettled` and use `pair settle` with private confirmation for all superseded charges before approval or sealing. A settled liability stays in the conservative budget.
8. Verify the disjoint four-way counts, both raw replies and each parent-linked seal. Use only the joint keeps for another level. For authorized rollback drain the writer and use `pair release` with the plan digest and any required acknowledgement and billing proof. Retain receipts outside Git. Report test, live and editorial results separately.


## Verify full v2 recovery

1. Follow the [recovery guide](../../docs/specs/paired-recovery.md). Leave a live writer in charge through cooldown. For a pinned filename upgrade, verify the inactive journal tip, predecessor, release and exact launch before previewing `--routine-recovery`. Install only the approved transition. Retain the original tip.
2. Compare the raw reply, request hash, meter, ordered group, frozen roster, peer and saved warning. Verify explicit decisions with reasons for every photo. Check filename uniqueness across the project including late arrivals. Report recovered decisions and unresolved dialogue separately.
3. Inspect the existing `--retry-limit` grant before resuming. Only with explicit authority for possible duplicate charges, set a first run-wide limit. Keep all caps. Confirm only the missing reader repeats and no repair or replacement triggers a third automatic attempt. An interrupted intent without an outcome retains its original liability. Verify the wait before retrying it.
4. Run `npm run evals:paired-recovery`. Check that local replay adds zero requests, restart keeps the remaining allowance and cooldown, and unresolved charges prevent sealing. Report synthetic results separately from live spending, editorial review and completion.

## Diagnose slow paired filing

1. Follow the [throughput checks](../../docs/specs/paired-throughput.md). Record two journal snapshots, elapsed time, both readers’ active sends, local recoveries, adopted votes, retries and paired filings. Compare the reader limits, pauses and host pressure before adding workers.
2. Test isolation, throttling, a missed cache probe and a restart with a deferred retry using `npm run evals:paired-throughput`. An isolated timeout has no cache measurement. A confirmed miss still closes the affected window.
3. For a pinned routine predecessor, [preview the stopped upgrade](../../docs/specs/paired-throughput.md#upgrade-a-stopped-owner-run). Match the plan digest for installation and the launch digest for resume. Preserve all reservations and the retry count. Verify one writer and fresh receipts before assessing speed.

## Inspect capacity before resuming

1. [Check the 429 reason and deadline](../../docs/specs/paired-capacity.md). Preserve unknown earlier responses as holds. Never switch tiers or reset a spent retry allowance. Check that eligible first requests can proceed after a temporary capacity pause.
2. Separate metered estimates, unpriced attempts and unsent commitments. Check both spending and request ceilings. A large commitment alone cannot establish a billing failure.
3. Run `npm run evals:paired-capacity`. For a pinned throughput predecessor, [preview the capacity upgrade](../../docs/specs/paired-capacity.md#upgrade-a-stopped-throughput-release) under the original locks. Verify the receipt and unchanged checkpoint before one authorized resume in the original idle tab.

## Prepare a v1 selection

1. Use the existing launcher and Node version. Read `./photo-select-here.sh pair --help`. Check credential presence privately. Never put keys on the command line.
2. Run `./photo-select-here.sh pair audit --dir "$SOURCE" --level 1`. An active writer prevents handoff. If a single-model run recurses, arrange a graceful one-level restart before it drains. Do not stop an active job without the operator's direction.
3. Use the [plan template](../../docs/specs/luna-meta.md#operating-the-command). Keep the project root, exact context edition, roster and pinned people. Adopt only a complete, compatible closed level. Otherwise choose a fresh full replay or explicitly ask whether earlier asides may be excluded before choosing a later start. Never copy two source trees or merge their working folders.
4. Record the digest, accounts, requested level, exclusions, whole cold reservations, limits and stop rule privately. Confirm the two destinations, retention, cold charges, one permitted parse repair, editorial decision and spending limits before using the [paid command](../../docs/specs/luna-meta.md#paid-operation). A preview or a prior provider study alone grants no permission.
5. Inspect `pair status --workspace "$PAIR"` after the first groups. Check the Flex seed and probe, Meta reads, separate costs, both receipt identities and the four-way vote partition. Verify whether either reader is waiting, held or missing from a group. Keep the workspace private.
6. For an interruption, allow replies to drain. Use `pair resume` with the original terms. Inspect holds individually. A replacement is a new paid decision, even when an earlier attempt returned no usable reply. Never repeat an uncertain dispatch automatically.
7. Verify each completed level’s seal, parent link, original count, joint keep IDs, aside IDs and both sets of minutes. Keep unreviewed editorial findings distinct from technical completion.

### If the earlier run has separately saved settlements

Review the [recovery fields](../../docs/specs/luna-meta-v2.md#restoring-previously-settled-work-from-a-private-recovery-directory). Run the pair tests and exercise changed or missing evidence, excess overlaps, unknown delivery and replacement limits. Check the unmodified archive against the resulting one-owner partition. Count affected names, whole peer groups and all other replacement reasons separately. Show possible old 520 exposure alongside verified charges. Confirm `--accept-replacements` covers the actual quote. Preserve every original receipt and private speaker label. Keep any unresolved dialogue review visible. Stop before pilot or full dispatch when its own spending or transfer authority is missing.

### If an unrelated frame fails to decode

Preserve both copies and the original peer group. Confirm the exact file hashes and reproduce the failure with the installed renderer. For a separately authorized bounded pilot, see [staged verification](../../docs/specs/luna-meta-v2.md#stage-a-small-pilot-before-decoding-the-full-archive). Confirm the affected group is outside the selected set. Distinguish inventory stamps, candidate reuse, prepared groups and paid decisions. A `pilot-complete` record with a verification hold is expected. Check the chosen verification receipt and blind review before any production approval. Exercise a damaged tail, a damaged pilot photo, altered evidence and a valid paired promotion with mocks.

For an owned, completed staged pilot, follow [local JPEG isolation](../../docs/specs/luna-meta-v2.md#keep-an-unreadable-jpeg-with-its-original-peers). Match the failed ID and **all** ordered peers to the new plan before choosing a one-based priority group. Confirm a repeated strict decoder failure and matched archive and filing hashes. Verify a healthy adjacent group and reproduce the pilot hashes with the exact renderer settings. Watch checked groups and image holds separately from decisions and charges. On interruption, resume the same isolation scan. Confirm the plan digest, votes, journal prefix, caps and paid totals survive. Test the hold acceptance gate, withheld seal, skipped group, and no replay on resume with synthetic replies. Keep spending and editorial approval separate.

### If checks continue during Level 1

For [per-group verification](../../docs/specs/luna-meta-v2.md#verify-remaining-groups-before-dispatch), use `pair verify --workspace "$PAIR" --isolate-decode-errors --per-group` after the pilot or an interrupted scan. Confirm earlier checkpoints, holds and pilot receipts survive. At `per-group-ready`, inspect `pair ready` for pending photos, provisional reuse and the review digest. Expect `HOLD` until independent review and approval. Add `--accept-per-group` to `pair approve` and include `--accept-image-holds` for known holds. Explain that later holds can leave paid work without a level seal.

Run [the staged pilot cases](../../tests/pairPilotFirst.test.js) with `npm run evals:pair`. Check both a checkpoint hold and one discovered before dispatch. In the 51-photo fixture, expect 41 filed photos, no request for the ten held peers, no replay on resume and no Level 2. A changed filing must stop both readers. Run `npm run hillclimb` for the wider checks.

Only on explicit owner direction for this exact per-group plan, use [direct owner authorization](../../docs/specs/luna-meta-v2.md#direct-owner-authorization-for-a-per-group-plan). Confirm `editorialReview: skipped` on readiness, an owner record without a review, and the same plan, paid pilot and caps. Keep the authorization separate from evidence of quality. Use the same plan digest after `--skip-editorial-review` on resume. Never infer a waiver from silence or an incomplete review.

## Check the directory command

Follow [RFC 0025](../../docs/rfcs/0025-one-command-selection.md) and the
[paired command guide](../../docs/specs/paired-command.md). Use the original
source and append `--preflight` to the command. Confirm both readers, shared
workers, schedule and total cap. Leave an active writer alone. Require the
original plan for an existing project and explicit pilot and review decisions
for a new one. Never infer a waiver from a filename or a previous project.
Run `npm test -- tests/pairShortcut*.test.js tests/pairFreshPeople.test.js tests/pairReadback.test.js tests/openaiLauncher.test.js --maxWorkers=2 --minWorkers=1`
with synthetic inputs before a handoff.

## Read disagreement offline

Follow [the paired reading spec](../../docs/specs/paired-finder.md#compare-the-three-kinds-of-keep). Start in the checkout with Node 20 and the installed dependencies. Set PAIR to the absolute paired workspace and WORKING to its physical root. Choose a new private directory outside Git. Run these checks with no credentials or new requests.

```sh
(
  set -eu
  umask 077
  repo="$PWD"
  npm exec --offline -- vitest run tests/pairReading.test.js
  out=$(mktemp -d "$HOME/photo-reading-XXXXXXXX")
  echo "$out"
  cd "$out"
  cp "$PAIR/tip.json" checkpoint.json
  node --max-old-space-size=8192 "$repo/evals/pair-reading.mjs" "$PAIR" checkpoint.json > counts.json
  node --max-old-space-size=8192 "$repo/evals/pair-sheet.mjs" "$PAIR" "$WORKING/_level-001" checkpoint.json
)
```

Open `contact-sheet.html` locally. Record each guess and its visible cue before revealing any votes. Return to all ten to check redundancy, a counterexample and any reason that fits a different frame. Review repeated files separately and verify all copies against the recorded hashes. Preserve the original decisions. Compare the guesses to the balanced baseline separately from the checkpoint counts. Keep the sheet, checkpoint, reasons and any individual records private. Stop on an integrity error and inspect the inputs without restarting the writer.

## Verify automatic level recovery

Use [RFC 0029](../../docs/rfcs/0029-paired-level-recovery.md) and the [executable contract](../../docs/specs/paired-level-recovery.md). Run `npm run evals:level-recovery` for the receipt parser, bounds, shortcut, readback and Finder tests. Run `npm run evals:paired-recovery` for surrounding regressions. Both use synthetic evidence.

### Fresh project

1. Add `--level-recovery auto` to the usual paired shortcut. Run with `--preflight` first. Verify the provider settings, source, private workspace, separate working root, worker limits and ceilings. Preserve the pilot and editorial review.
2. A direct v2 plan needs a fresh recursive basis. Its full `pair run` needs `--working-root` at an unused sibling. Older requests keep their exact filenames. A new labelled request must map every alias to its own file, bytes, roster and reader. Verify discussion and original names in readback.
3. Confirm the existing cumulative `--retry-limit` if extra readings are authorized. Never increment it to bypass a hold. Check the separate parse repair allowance and the remaining request and cost limits before proceeding.

### Existing job

Keep a healthy writer in control. Only the stopped Level 1 owner path with the reviewed worker predecessor is eligible for this upgrade. Check the source, destination, plan, launch, release, worker receipt and stopped journal tip. Check that active and sending counts are zero and all dispatch intents have outcomes. Use values from that one generation.

```sh
./photo-select-here.sh pair upgrade --workspace "$PAIR" \
  --approve "$PLAN_DIGEST" --release "$RELEASE_DIGEST" \
  --workers "$APPROVED_WORKERS" --stopped-tip "$STOPPED_TIP" \
  --level-recovery auto --dry-run
```

Compare the preview with the stopped ledger and separate status report. Verify the predecessor chain, policy, scope, held readers, open charges and spent retry grants. A preview makes no selection and sends nothing. To install an authorized upgrade, replace `--dry-run` with `--accept-preview "$PREVIEW_DIGEST"`. If anything changes, stop and review a new preview. Installation and paid resume are separate operations. Use the same launch, accounts and authorized terms on resume.

### At the boundary

- Check counts by reason, the next wake, the saved peer, both attempt identities and the whole replacement ballot. An early saved reply can eliminate a send. A late conflict after dispatch needs review.
- Confirm the turn to `_keep` after a mixed cut, the complete numbered backup, empty source, exact destinations and single child. An intake, decode or identity hold stays open.
- Compare outstanding reserves to the original ledger. Verify every open predecessor once and require a verified successor. An independent billing statement can settle the original charge. A later settlement must leave earlier decisions, receipts and live debit unchanged.
- Keep all filenames, alias maps, prompts, replies and billing evidence private. Drain on any mismatch. Preserve the journal and use the matching release to resume.

## Rehearse the adaptive pair

Use the [sustained throughput contract](../../docs/specs/sustained-throughput.md). Run `npm run evals:sustained` without account credentials. Review both 40-setting passes and the fault controls before the simulation. Never refresh the reference bodies with the candidate. A passing simulation alone cannot authorize a change. Preserve original names for newly assigned groups and historical bindings for already assigned groups. Compare the complete outbound body and route, including ordered images and additional curators. Keep all real inputs and receipts private.

For a live upgrade verify the sole writer and exact terminal. Interrupt once, drain, capture the paused tip, compare cumulative usage and review a stopped preview. Preserve prior ballots and the total retry grant. Use the approved successor receipt once. Check the same tab, the worker ceiling, one writer, the new schedule, actual joined filings, and unresolved holds. If necessary drain again and select classic on the same release. Never erase the journal to downgrade.

## Hardware-aware preparation

Run `npm run evals:preparation` without credentials. Compare both serialized bodies on cold, warm, interrupted and repaired groups. Before a handoff check one drained writer, the exact reviewed tip, launch, workers, cumulative usage and retries. Preview and accept the same profile. After resume check the new schedule, pending holds and newly verified receipts. See the [operating contract](../../docs/specs/hardware-aware-preparation.md).

Check resume with both an omitted and a false upgrade proposal. If the original hardware release stopped before admission, preserve its receipt and append the corrected release against the unchanged tip. Verify the new process reaches a fresh schedule.

## Verify the curatorial inputs

Read [the editorial contract](../../docs/specs/curatorial-inputs.md) before changing a request or tuning performance. Run the frozen HTTP comparisons for both providers. Compare a fresh group, a previously assigned full-name group and a short-label group. Confirm that a deferred partner uses the first reader's edition. Verify the filename list against the image notes, including a genuine `P01.jpg`. Keep the prior request fixture and report any model-visible difference for approval. A display-only change cannot establish request parity.
