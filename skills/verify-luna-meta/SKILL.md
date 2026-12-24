---
name: verify-luna-meta
description: Check the Luna Max and Meta Xhigh replay, assess a proposed handoff and distinguish offline evidence from production readiness.
---

# Review a second reading

Read [RFC 0024](../../docs/rfcs/0024-luna-meta.md) and its [acceptance contract](../../docs/specs/luna-meta.md). Work offline from the repository root.

1. Run `npm run evals:model-study`. For the paired cases alone run `python3 -B -m unittest discover -s evals -p 'test_luna_meta_study.py' -v`. Investigate changed evidence digests before drawing conclusions.
2. Check 500 input photos, 304 Astra picks and four disjoint buckets. Report both 344/500 retained and 268/304 recovered. Explain the cost of 34 extra reviews. Keep dialogue holds visible alongside audited decisions in the [study notes](../../docs/specs/multiround-study.md).
3. Identify the desired starting level. Recovering first-cut asides requires their original peers. Starting from Luna keeps answers a different question. Mark active runs, mixed efforts, uncertain charges or missing group proofs as holds.
4. Record separately what the saved decisions establish, what synthetic cases check and what still needs a runtime test. Keep private inputs local. This review starts no jobs, authorizes no transfers and changes no production folders.
5. Before recommending adoption, compare the [blinded pilot](../../docs/rfcs/0020-multiround-selection.md) with a matched review workload. Report losses outside the Astra reference too.
