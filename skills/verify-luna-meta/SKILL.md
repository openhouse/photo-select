---
name: verify-luna-meta
description: Check the Luna Max and Meta Xhigh replay, plan and verify a paired handoff and distinguish offline evidence from production readiness.
---

# Review a second reading

Read [RFC 0024](../../docs/rfcs/0024-luna-meta.md) and its [acceptance contract](../../docs/specs/luna-meta.md). Work offline from the repository root.

1. Run `npm run evals:pair`. For the paired cases alone run `python3 -B -m unittest discover -s evals -p 'test_luna_meta_study.py' -v`. Investigate changed evidence digests before drawing conclusions.
2. Check 500 input photos, 304 Astra picks and four disjoint buckets. Report both 344/500 retained and 268/304 recovered. Explain the cost of 34 extra reviews. Keep dialogue holds visible alongside audited decisions in the [study notes](../../docs/specs/multiround-study.md).
3. Identify the desired starting level. Recovering first-cut asides requires their original peers. Starting from Luna keeps answers a different question. Mark active runs, mixed efforts, uncertain charges or missing group proofs as holds.
4. Record separately what the saved decisions establish, what synthetic cases check and what still needs live and editorial acceptance. Keep private inputs local. This review starts no jobs, authorizes no transfers and changes no production folders.
5. Before recommending adoption, compare the [blinded pilot](../../docs/rfcs/0020-multiround-selection.md) with a matched review workload. Report losses outside the Astra reference too.

## Prepare a real selection

1. Use the existing launcher and Node version. Read `./photo-select-here.sh pair --help`. Check credential presence privately. Never put keys on the command line.
2. Run `./photo-select-here.sh pair audit --dir "$SOURCE" --level 1`. An active writer prevents handoff. If a single-model run recurses, arrange a graceful one-level restart before it drains. Do not stop an active job without the operator's direction.
3. Use the [plan template](../../docs/specs/luna-meta.md#operating-the-command). Keep the project root, exact context edition, roster and pinned people. Adopt only a complete, compatible closed level. Otherwise choose a fresh full replay or explicitly ask whether earlier asides may be excluded before choosing a later start. Never copy two source trees or merge their working folders.
4. Record the digest, accounts, requested level, exclusions, whole cold reservations, limits and stop rule privately. Confirm the two destinations, retention, cold charges, one permitted parse repair, editorial decision and spending limits before using the [paid command](../../docs/specs/luna-meta.md#paid-operation). A preview or a prior provider study alone grants no permission.
5. Inspect `pair status --workspace "$PAIR"` after the first groups. Check the Flex seed and probe, Meta reads, separate costs, both receipt identities and the four-way vote partition. Verify whether either reader is waiting, held or missing from a group. Keep the workspace private.
6. For an interruption, allow replies to drain. Use `pair resume` with the original terms. Inspect holds individually. A replacement is a new paid decision, even when an earlier attempt returned no usable reply. Never repeat an uncertain dispatch automatically.
7. Verify each completed level’s seal, parent link, original count, joint keep IDs, aside IDs and both sets of minutes. Keep unreviewed editorial findings distinct from technical completion.
