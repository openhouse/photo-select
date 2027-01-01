---
id: photo-select-rfc-0020
title: Which photographs survive a second opinion?
kind: research-inquiry
status: draft
stage: proposed
implementation: Offline replay only. Regrouped trials and production routing remain proposed.
rfc: "0020"
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-23
canonical_path: docs/rfcs/0020-multiround-selection.md
summary: Test whether a second model saves photographs an editor values after the next cut.
decision_owner: Jamie Burkart
relations: [{type: uses_method, target: photo-select-multiround, href: ../../wiki/multiround.md, context: Distinguish replay from fresh decisions.}, {type: related_to, target: photo-select-rfc-0019, href: 0019-frontier-providers.md, context: Preserve the study boundary.}]
---

# RFC 0020 · Which photographs survive a second opinion?

## Decision requested

Extend Photo Select’s study runner to test a change of model between rounds. Start with a blind comparison on the existing 500 photographs. Leave the normal selection command, its defaults and any run in progress unchanged.

The question for an editor is simple. Given the same time to look, which photographs would we regret losing, and does a second opinion keep them in consideration through the next cut?

## What the saved decisions tell us

Astra Max kept 304 of 500. Recall measures how many of those 304 a rule recovers. Editors decide what matters.

| Rule applied to the original votes | Kept | Astra matches | Recall |
| --- | ---: | ---: | ---: |
| Luna Max | 310 | 252 | 82.9% |
| Luna Max or Meta Xhigh | 344 | 268 | 88.2% |
| Luna Max or both Meta Xhigh and Sol Max | 323 | 263 | 86.5% |
| Sol Max alone | 294 | 263 | 86.5% |

Meta added 34 photographs. Sol also chose 13 of them, including 11 of the 16 extra Astra picks. Reapplying Luna’s original votes would erase all 34. A fresh group may produce a different judgment.

The last two rules tie on recall but share only 243 Astra picks. Each finds 20 that the other misses. Put those 40 photographs in front of editors before treating the rules as interchangeable.

## Which sequence should we test?

For 171,547 photographs, we modeled 6,162 schedules. Luna means Luna Max. The pair advances a photograph if either Luna Max or Meta Xhigh keeps it. Each route below switches to Sol Max at 1,000 or fewer incoming photographs and Astra Max at 100 or fewer. A unanimous round ends the run.

| Route | First round | Later large rounds | Estimated total | Over $1,500 in 10,000 simulations |
| --- | --- | --- | ---: | ---: |
| A | Luna | Luna | $882 | 0 |
| B | Pair | Luna | $1,052 | 2 |
| C | Luna | Pair | $1,201 | 307 |
| D | Pair | Pair | $1,404 | 2,779 |

Test C against A first. D offers a second opinion earlier at greater budget risk. The $1,500 figure is a planning target. Final recall remains unmeasured.

## The pilot

1. Before revealing model votes, have editors mark the photographs they would regret losing across all 500. Freeze that list, the review limit, the minimum worthwhile gain and the maximum extra cost.
2. Start with Luna’s 310 saved keeps. Shuffle them into 31 new groups of ten. Ask Luna Max and Meta Xhigh independently about the same groups. Hide all prior votes.
3. Compare Luna alone with the pair. For a third list, start with Luna’s choices and add as many photographs as Meta added, drawn randomly from this round’s Luna rejects. Do Meta’s additions outperform a random sample of the same size?
4. Regroup each arm’s survivors using a common seeded order. Give Sol Max a fresh look at each group. Measure how many original editor picks survive, which ones changed, the review workload and the cost.
5. Separately mix the original 34 additions with control photographs for blind review. Route C cannot recover first-round rejects. Keep any proposal to reopen them separate from the main trial.

The pilot uses explicit rounds. Applying the production thresholds to 500 photographs would skip the very comparison we need.

## When to proceed

Advance C to an untouched sample only if it clears the agreed gain over both controls within both limits. Report missing decisions, unresolved differences and uncertain costs as inconclusive. Require independent confirmation and a photographer’s decision before changing production.

Use a private study directory, immutable inputs and resumable receipts. Charge a shared request once and report what each route would cost on its own. A missing vote stays unresolved. Approval of this RFC authorizes no transfers, spending or file moves.

[Study specification](../specs/multiround-study.md) · [Reproduce the estimates](../../skills/run-model-study/SKILL.md#compare-multiple-rounds) · [Evidence and limits](../../wiki/multiround.md)
