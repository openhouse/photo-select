---
id: photo-select-multiround
title: What survives the next cut?
kind: method
status: draft
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-24
canonical_path: wiki/multiround.md
summary: Trace one disagreement through matched votes, a verified level handoff and a fresh paired review.
relations: [{type: uses_method, target: photo-select-pair-scheduling, href: pair-scheduling.md, context: Follow the verified handoff.}, {type: uses_method, target: photo-select-people-snapshot, href: people-snapshot.md, context: Freeze one edition for both readers.}, {type: related_to, target: photo-select-rfc-0024, href: ../docs/rfcs/0024-luna-meta.md, context: Plan an independent second reading.}, {type: related_to, target: photo-select-rfc-0020, href: ../docs/rfcs/0020-multiround-selection.md, context: Read the proposed pilot.}, {type: uses_method, target: photo-select-model-comparison, href: model-comparison.md, context: Start with the shared 500 photographs.}]
---

# What survives the next cut?

Imagine a photograph that Luna set aside. Meta kept it. Does the editor see it again? That depends on when Meta gets a vote.

## Three different questions

**What happened in the original groups?** Luna kept 310. Adding Meta Xhigh brought in 34 more. Compare [Luna’s overlap with Sol](../evals/model-study/expanded/overlap.csv) with [the pair’s overlap with Sol](../evals/model-study/cascade/selectors.csv). The two overlaps were 248 and 261, including 232 and 243 Astra picks. Subtraction gives 13 extra photographs, 11 of which Astra selected. Of the other 21 additions, five were Astra picks. Look at those five before trusting Sol as a deciding vote.

**What might the whole edit cost?** Starting with Luna and pairing it with Meta later gives a $1,201 estimate for the example workload. Pairing from the beginning gives $1,404. The middle 80% of simulated costs span $1,021–$1,396 and $1,183–$1,637 respectively. For the first route, the hypothetical chance of surviving to the end changes from 4.61% to 20.37% when later miss rates halve. Both scenarios include later Sol and Astra rounds. The paired command stays with Luna and Meta, so its costs need a separate estimate.

**Which pictures would an editor miss?** We do not know yet. The proposed pilot compares two ways to give extra photographs a chance. One uses Meta’s judgment. The other draws the same number at random. Give both lists a fresh Sol reading and check what the editors still want from the original 500. Keep an independent record of every picture lost at the first cut.

[Read RFC 0020](../docs/rfcs/0020-multiround-selection.md) · [Check the design](../docs/specs/multiround-study.md) · [Reproduce the numbers](../skills/run-model-study/SKILL.md#compare-multiple-rounds) · [Run the regression cases](../evals/test_cascade_study.py)

## Can Meta join an existing Luna run?

[The v1 workflow](../docs/specs/luna-meta.md) requires an exclusive, closed handoff. [RFC 0024 revision 2](../docs/rfcs/0024-luna-meta.md) adds [independent queues and partial reuse](pair-scheduling.md). Use `--policy` on a new plan after the prior writer drains. Imagine two photographs from the same ten. Luna kept the first and set the second aside. To give the second a fair hearing, show Meta both photographs and their eight neighbors. An independently verified Luna Max receipt and its original assignment can supply that group even when other groups remain unfinished. A folder of keeps cannot.

| Saved votes | Photographs | Also picked by Astra | Next cut |
| --- | ---: | ---: | --- |
| Both | 240 | 206 | Advance once |
| Luna only | 70 | 46 | Advance once |
| Meta only | 34 | 16 | Advance once |
| Neither | 156 | 36 | Set aside |

The table reconstructs audited decisions. A missing reply would put its group on hold. For each new group, freeze [names and the curator roster](people-snapshot.md) before either request. The [handoff contract](../docs/specs/luna-meta.md), [review guide](../skills/verify-luna-meta/SKILL.md) and [offline examples](../evals/test_luna_meta_study.py) explain which checks use saved votes.

### Choose the first group Meta will see

These instructions describe v1.

Start with `photo-select pair audit --dir "$SOURCE" --level 1`. This read-only check can expose an active writer or incomplete order. Only a full plan verifies every group. Wait for a closed level before planning in a separate private workspace.

| Starting point | What happens to a first-round aside? |
| --- | --- |
| `--basis adopt-luna` | Meta sees it with its original peers. The planner requires complete matching Luna Max records from the native Flex ledger or a verified private handoff supplied with `--luna-proof`. |
| `--basis fresh --level 1` | Both readers see it in a new group. Budget for both readings. |
| `--basis fresh --level 2` | It stays out. The planner checks the previous level and reports how many asides were excluded. |

If a group lacks evidence or used another effort, leave the old selection intact. Decide explicitly whether to fund a fresh pass. `pair plan` processes private inputs locally. `pair run` and `pair resume` can submit paid requests under the approved limits. Use `pair status` to check holds and outstanding reservations. A held group blocks the next cut.

### Follow one group through the code

| Question | Implementation | Offline evidence |
| --- | --- | --- |
| Which photographs and tags entered? | [Command](../src/pair/cli.js), [inventory](../src/pair/inputs.js) and [plan](../src/pair/plan.js) | [Archive and people checks](../tests/pairInputs.test.js) |
| Can an earlier answer count? | [Receipt verification](../src/pair/adopt.js) and [group coverage](../src/core/pairAdopt.js) | [Handoff cases](../tests/pairAdopt.test.js) |
| What did each reader receive? | [Provider requests](../src/pair/wire.js) and [response checks](../src/core/pairWire.js) | [Transport cases](../tests/pairWire.test.js) |
| What remains after interruption? | [Dispatch](../src/pair/dispatch.js) and [reservation and recovery journal](../src/pair/journal.js) | [Journal cases](../tests/pairJournal.test.js) |
| Does a frame advance exactly once? | [Runner](../src/pair/runner.js) and [vote and stop rules](../src/core/pairedPlan.js) | [Decision cases](../tests/pairedPlan.test.js) and [simulated workflow](../tests/pairWorkflow.test.js) |

The runtime tests use synthetic inputs. Live provider acceptance, editorial usefulness and the cost of repeated paired rounds remain unverified.
