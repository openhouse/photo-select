---
id: photo-select-model-comparison
title: Which photographs did a model bring back?
kind: method
status: maintained
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-23
canonical_path: wiki/model-comparison.md
summary: Compare matched photograph decisions, cost and review workload using anonymous evidence.
relations: [{type: uses_method, target: photo-select-multiround, href: multiround.md, context: Trace which additions survive the next cut.}, {type: related_to, target: photo-select-rfc-0019, href: ../docs/rfcs/0019-frontier-providers.md, context: Screen new settings on the same groups.}, {type: related_to, target: photo-select-rfc-0018, href: ../docs/rfcs/0018-anthropic-provider.md, context: Review the study protocol.}, {type: related_to, target: photo-select-openai-batch, href: openai-batch.md, context: Check what counted as cache reuse.}]
---

# Which photographs did a model bring back?

For a first pass I would ask how much work comes back to the editor. Luna Max and Sonnet Medium each kept 310 of the same 500 photographs. Sonnet recovered five more of Astra Max’s choices. Look at those differences before deciding whether to spend more. A model can recover everything by keeping everything.

[Rebuild the chart](../docs/specs/expanded-model-study.md) · [Run the study](../skills/run-model-study/SKILL.md) · [See the original benchmark](../evals/model-study/README.md)

![Recall against a single Astra Max selection, with cost per 40 photos and a shaded table for ten settings](../evals/model-study/expanded/matched.png)

For the subsequent Meta comparison, see [What survives the next cut?](multiround.md). The ten-setting chart here stays frozen. [RFC 0020](../docs/rfcs/0020-multiround-selection.md) uses the same 500 photos to plan a fresh trial.

## What changed with the larger sample?

Of the five settings tested on another 350 photos, **Sonnet Medium, Opus Medium, Opus Low and Astra Medium** joined the observed cost–recall frontier. Sonnet Low cost more and recovered fewer reference picks than Luna Max. This is an exploratory comparison. The first 160 photos helped us choose the challengers. Read the next 340 complete photos separately.

| Setting | Recovered / 304 | Recall | Extra keeps | Estimated USD / 40 | Frontier |
| --- | ---: | ---: | ---: | ---: | --- |
| MiMo Flash 2.6 | 243 | 79.9% | 87 | 0.067 | Yes |
| Luna 6 Max | 252 | 82.9% | 58 | 0.070 | Yes |
| Sonnet 5.6 Low | 249 | 81.9% | 56 | 0.471 | No |
| Sonnet 5.6 Medium | 257 | 84.5% | 53 | 0.483 | Yes |
| Opus 5.6 Medium | 272 | 89.5% | 82 | 0.681 | Yes |
| Opus 5.6 Xhigh | 274 | 90.1% | 73 | 0.865 | Yes |
| Opus 5.6 Low | 276 | 90.8% | 80 | 0.930 | Yes |
| Sol 6.2 Max | 263 | 86.5% | 31 | 1.23 | No |
| Astra 6.3 Max | 304 | 100% | 0 | 5.62 | Reference |
| Astra 6.3 Medium | 281 | 92.4% | 33 | 6.46 | Yes |

The 100% row compares Astra Max to its own decisions. An independent repeat belongs on its own matched sample. The dashed line excludes the reference. Its position above and to the left of Astra Medium reflects different cache histories. The prices include actual cache reads and writes at the study rates.

## Why examine the disagreement?

Astra Medium and Opus Low both recovered 261 reference picks. Astra Medium alone recovered 20 more, Opus Low alone recovered 15 more and both missed eight. The net difference of five hides **35 distinct photographs**. Opus Low sent 356 pictures to review and Astra Medium sent 314. A higher number of keeps outside the reference can include valuable discoveries.

For a blind reading, include the disagreements, shared misses and frames outside the reference. Look for quiet images, people at the edge of a frame and close alternatives. Record judgments before revealing the settings. Keep identities, contact sheets and reasons private. No human quality ranking was established here.

## What the price depends on

Across the 49 complete groups with cache reads for all three Opus settings, Low recovered 269 of 297 at $0.668 per 40, Medium recovered 266 at $0.679 and Xhigh recovered 267 at $0.864. Low's pooled price includes a cache write. This subset changes the cost ordering and the photographs. It cannot predict the next run's bill. On the full matched sample Low and Xhigh differed by just two hits. Removing one group at a time left each on the frontier in 49 of 50 checks.

The additional 175 requests used an estimated **$67.02** of base charges. All returned. The study verified 1,749 of 1,750 decisions. Ten Astra Medium discussions had speaker-label issues and two lacked the required closing question. The independent decision check confirmed all ten frames in each of those groups. Keep those dialogue holds in the record. [RFC 0018](../docs/rfcs/0018-anthropic-provider.md) covers the stricter live contract.

## Which photographs count?

The [44-setting overview](../evals/model-study/expanded/all-44.png) marks the ten expanded settings with rings. The other 34 have only the original 160 photos. The matched analysis omits one whole group because Sonnet Low returned nine answers. Across the 510 eligible photos that leaves Sonnet Low at 254–255 of 311 reference picks. Either outcome preserves the same frontier. The [anonymous group totals](../evals/model-study/expanded/groups.csv), [pair intersections](../evals/model-study/expanded/overlap.csv) and [offline tests](../evals/test_expanded_study.py) let a reader check these claims without archive access.

## Which photographs would a new model change?

Luna Max and Sonnet Medium both selected 310 frames. Of the 304 reference keeps, they [shared 229](../evals/model-study/expanded/overlap.csv). Luna alone recovered 23 and Sonnet alone recovered 28. The net advantage of five leaves 51 reference photographs worth comparing blind.

[RFC 0019](../docs/rfcs/0019-frontier-providers.md) adds a [study workflow](../docs/specs/frontier-study.md) for 13 candidate settings. The four new providers have no measured points here. The 160-photo pilot determines which complete settings qualify for the remaining 340. Preserve the original chart alongside every new edition.

### Interpreting new provider results

Use [the Google Batch cache checks](../docs/specs/frontier-study.md#google-batch-cache-checks) to distinguish an identical prompt from a billed cache read. An authorized full comparison uses all 50 matched groups. Preserve separate 160 and 340 views. Held dialogue, missing decisions and uncertain billing are different conditions. A separate audit of filename decisions must disclose any dialogue holds and retain the strict report.
