---
id: photo-select-multiround
title: What survives the next cut?
kind: method
status: draft
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-24
canonical_path: wiki/multiround.md
summary: Follow a photograph from a first-round disagreement to a proposed fresh review.
relations: [{type: related_to, target: photo-select-rfc-0024, href: ../docs/rfcs/0024-luna-meta.md, context: Plan an independent second reading.}, {type: related_to, target: photo-select-rfc-0020, href: ../docs/rfcs/0020-multiround-selection.md, context: Read the proposed pilot.}, {type: uses_method, target: photo-select-model-comparison, href: model-comparison.md, context: Start with the shared 500 photographs.}]
---

# What survives the next cut?

Imagine a photograph that Luna set aside. Meta kept it. Does the editor see it again? That depends on when Meta gets a vote.

## Three different questions

**What happened in the original groups?** Luna kept 310. Adding Meta Xhigh brought in 34 more. Compare [Luna’s overlap with Sol](../evals/model-study/expanded/overlap.csv) with [the pair’s overlap with Sol](../evals/model-study/cascade/selectors.csv). The two overlaps were 248 and 261, including 232 and 243 Astra picks. Subtraction gives 13 extra photographs, 11 of which Astra selected. Of the other 21 additions, five were Astra picks. Look at those five before trusting Sol as a deciding vote.

**What might the whole edit cost?** Starting with Luna and pairing it with Meta later gives a $1,201 estimate for the example workload. Pairing from the beginning gives $1,404. The middle 80% of simulated costs span $1,021–$1,396 and $1,183–$1,637 respectively. For the first route, the hypothetical chance of surviving to the end changes from 4.61% to 20.37% when later miss rates halve. That spread is a reason to measure later rounds directly.

**Which pictures would an editor miss?** We do not know yet. The proposed pilot compares two ways to give extra photographs a chance. One uses Meta’s judgment. The other draws the same number at random. Give both lists a fresh Sol reading and check what the editors still want from the original 500. Keep an independent record of every picture lost at the first cut.

[Read RFC 0020](../docs/rfcs/0020-multiround-selection.md) · [Check the design](../docs/specs/multiround-study.md) · [Reproduce the numbers](../skills/run-model-study/SKILL.md#compare-multiple-rounds) · [Run the regression cases](../evals/test_cascade_study.py)

## Can Meta join an existing Luna run?

[Proposed in RFC 0024](../docs/rfcs/0024-luna-meta.md). Imagine two photographs from the same ten. Luna kept the first and set the second aside. To give the second a fair hearing, show Meta both photographs and their eight neighbors. A closed level with verified Luna Max receipts can supply that group. A folder of keeps cannot.

| Saved votes | Photographs | Also picked by Astra | Next cut |
| --- | ---: | ---: | --- |
| Both | 240 | 206 | Advance once |
| Luna only | 70 | 46 | Advance once |
| Meta only | 34 | 16 | Advance once |
| Neither | 156 | 36 | Set aside |

The table reconstructs audited decisions. A missing reply would put its group on hold. For each new group, freeze [names and the curator roster](people-snapshot.md) before either request. The [handoff contract](../docs/specs/luna-meta.md), [review guide](../skills/verify-luna-meta/SKILL.md) and [offline examples](../evals/test_luna_meta_study.py) separate saved evidence from the proposed runtime.
