---
name: verify-luna-meta
description: Verify Luna Max and Meta Xhigh selection, distinguish v1 from v2 takeover and evaluate full-run readiness.
---

# Review a second reading

Read [RFC 0024](../../docs/rfcs/0024-luna-meta.md) and its [acceptance contract](../../docs/specs/luna-meta.md). Work offline from the repository root.

1. Run `npm run evals:pair`. For the saved vote cases alone run `python3 -B -m unittest discover -s evals -p 'test_luna_meta_study.py' -v`. Investigate changed evidence digests before drawing conclusions.
2. Check 500 input photos, 304 Astra picks and four disjoint buckets. Report both 344/500 retained and 268/304 recovered. Explain the cost of 34 extra reviews. Keep dialogue holds visible alongside audited decisions in the [study notes](../../docs/specs/multiround-study.md).
3. Identify the desired starting level. Recovering first-cut asides requires their original peers. Starting from Luna keeps answers a different question. Mark active runs, mixed efforts, uncertain charges or missing group proofs as holds.
4. Record separately what the saved decisions establish, what synthetic cases check and what still needs live and editorial acceptance. Keep private inputs local. This review starts no jobs, authorizes no transfers and changes no production folders.
5. Before recommending adoption, compare the [blinded pilot](../../docs/rfcs/0020-multiround-selection.md) with a matched review workload. Report losses outside the Astra reference too.

## Work through a v2 handoff

Read the [installed contract and policy example](../../docs/specs/luna-meta-v2.md) and [scheduling evidence](../../wiki/pair-scheduling.md). Follow the steps below in the installed checkout. An active ordinary job stays in charge until a separate, authorized handoff.

1. Use `./photo-select-here.sh pair audit --dir "$SOURCE" --legacy`. Record both timestamps, writer state, full archive and latest order, missing status, other efforts and corrections. Counters overlap. A gap only identifies records to investigate. Never claim that these are lost photographs or adoptable receipts.
2. Before takeover, get a graceful drain before Level 2 and retire any launcher that ignores the new owner marker. Inspect the full project with `pair plan --basis catch-up --level 1 --policy "$POLICY" --schedule auto` and the original root, people, context, curators and a fresh private workspace. Never duplicate the folder or merge keeps manually. Use `--basis fresh` only for an unused source.
3. Check the original ordered peers of every assignment including short tails, ordinary Flex prompt, bytes, account evidence, usage, prior spend and paired request hashes. Check both group and photo counts for reuse, fresh, replacement and held work. Compare the remaining costs, cold reserve, repair limits, retention and workers with the photographer's limits. Resolve every gap before launch. Never use a forecast as authority.
4. Use `pair takeover` only with the plan digest. Explicitly approve priced replacements if present. Use `pair ready`. At `HOLD`, report the reason and next step. At `PILOT_ONLY`, inspect subset and ceiling and obtain specific pilot authority before `pair pilot`. Check long-context seed and probe, account binding, Meta spending and minutes. Preserve the pilot receipts.
5. Compare fixed, lending and adaptive policies with the same traces and limits. Log median, p95, cost, losses, stalls and cache fraction. Choose lending on sparse evidence. Only include verified comparisons in the policy. Check ETA against actual completions, including throttle time. An idle slot can move to a different reader without changing any photo assignment.
6. Obtain independent blind review of untouched groups against the two controls. Check reviewed count, extra cost and improvement. Bind the private review to the evidence and the review digest through `pair approve`. Only give the photographer the command emitted at `READY`. Review separate consent for destinations, private images, complete context, tags, retention, cold pricing and repair. An offline pass, a credential and a previous benchmark each provide no spending authority.
7. On interruption, use `pair status`. Re-enter the same pilot or `pair resume` for full work with its launch digest and original switches. Never repeat an uncertain send automatically. For an explicitly funded replacement, target the exact attempt with `--replace`. Check `unsettled` and use `pair settle` with private confirmation for all superseded charges before approval or sealing. A settled liability stays in the conservative budget.
8. Verify the disjoint four-way counts, both raw replies and each parent-linked seal. Use only the joint keeps for another level. For authorized rollback drain the writer and use `pair release` with the plan digest and any required acknowledgement and billing proof. Retain receipts outside Git. Report test, live and editorial results separately.


## Prepare a v1 selection

1. Use the existing launcher and Node version. Read `./photo-select-here.sh pair --help`. Check credential presence privately. Never put keys on the command line.
2. Run `./photo-select-here.sh pair audit --dir "$SOURCE" --level 1`. An active writer prevents handoff. If a single-model run recurses, arrange a graceful one-level restart before it drains. Do not stop an active job without the operator's direction.
3. Use the [plan template](../../docs/specs/luna-meta.md#operating-the-command). Keep the project root, exact context edition, roster and pinned people. Adopt only a complete, compatible closed level. Otherwise choose a fresh full replay or explicitly ask whether earlier asides may be excluded before choosing a later start. Never copy two source trees or merge their working folders.
4. Record the digest, accounts, requested level, exclusions, whole cold reservations, limits and stop rule privately. Confirm the two destinations, retention, cold charges, one permitted parse repair, editorial decision and spending limits before using the [paid command](../../docs/specs/luna-meta.md#paid-operation). A preview or a prior provider study alone grants no permission.
5. Inspect `pair status --workspace "$PAIR"` after the first groups. Check the Flex seed and probe, Meta reads, separate costs, both receipt identities and the four-way vote partition. Verify whether either reader is waiting, held or missing from a group. Keep the workspace private.
6. For an interruption, allow replies to drain. Use `pair resume` with the original terms. Inspect holds individually. A replacement is a new paid decision, even when an earlier attempt returned no usable reply. Never repeat an uncertain dispatch automatically.
7. Verify each completed level’s seal, parent link, original count, joint keep IDs, aside IDs and both sets of minutes. Keep unreviewed editorial findings distinct from technical completion.
