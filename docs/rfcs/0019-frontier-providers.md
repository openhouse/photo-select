---
id: photo-select-rfc-0019
title: Test six new models on the same photographs
kind: research-inquiry
status: draft
stage: offline-validation
implementation: Study adapters and offline tests implemented. Hosted Mistral Max remains held. RFC 0020 replays the later Meta decisions separately.
rfc: 0019
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-23
canonical_path: docs/rfcs/0019-frontier-providers.md
summary: Add Meta, Google, Mistral and DeepSeek to Photo Select studies and compare 13 settings on frozen groups of ten photographs.
decision_owner: Jamie Burkart
review_areas: [photographic judgment, provider compatibility, reproducibility, cost, source custody]
relations: [{type: related_to, target: photo-select-rfc-0018, href: 0018-anthropic-provider.md, context: Extend the study runner.}, {type: uses_method, target: photo-select-model-comparison, href: ../../wiki/model-comparison.md, context: Preserve the matched comparison.}]
---

# RFC 0019 · Test six new models on the same photographs

See the [implementation guide](../specs/frontier-study.md) for setup, remaining holds and the split between offline and live evidence.

## Decision requested

Add four first-party providers to [Photo Select’s study runner](0018-anthropic-provider.md). Start with Muse Ember and Gemini Helium. Keep selection defaults, original files and existing results unchanged. Approval of this design grants no permission to upload material or spend money.

## What would change our choice?

On the [same 500 photographs](../../wiki/model-comparison.md), Luna Max and Sonnet Medium each sent 310 frames to the editor. They recovered 252 and 257 of Astra Max’s 304 picks respectively. They [shared 229 of those picks](../../evals/model-study/expanded/overlap.csv). The five-pick advantage hides 51 disagreements among reference photographs. Which of the 23 that only Luna recovered and the 28 that only Sonnet recovered would an editor want back?

Use [Artificial Analysis](https://artificialanalysis.ai/leaderboards/models) to choose trials. Record the dated model and effort rows for [Terminal-Bench-Science, CritPt v2 (Hard Subset), GDP.pdf and Terminal-Bench 4.1](https://artificialanalysis.ai/methodology/intelligence-benchmarking), including gaps. [Ember Max](https://artificialanalysis.ai/models/muse-ember-1-1) outscored [Luna Max](https://artificialanalysis.ai/models/gpt-6-luna) on all four in the December 23 screen. These tests give us a reason to look. Only matched photographs can establish recall here.

Against the current frontier, a setting costing $0.10 per 40 photographs needs at least 253 matches to join it. At $0.50 it needs 258. At $0.75 it needs 273. Recompute these thresholds as results arrive.

## Which settings?

| Order | Provider and model ID | Transport | Efforts | Question |
| --- | --- | --- | --- | --- |
| 1 | Meta `muse-ember-1.1` | Direct | high, xhigh, max | Can it match Luna for less? |
| 2 | Google `gemini-helium` | Batch | medium, high, xhigh | Can it match Sonnet below $0.48? |
| 3 | Mistral `mistral-5-flash` | Direct | max | Can it improve on Luna near $0.10? |
| 4 | Google `gemini-4-neon` | Batch | medium, high, xhigh | Can it compete with Opus Medium? |
| 5 | DeepSeek `deepseek-flash` | Direct | high, max | Does it compete at peak rates too? |
| 6 | Mistral `mistral-5-nano` | Direct | max | Can it undercut MiMo Flash? |

Keep Kimi K3.2 Flash, SubQ Savant 1.5, MiniMax M4 and Gemini 4 Carbon on the watchlist. Revisit when access, fit and pricing justify another comparison.

## How a photographer runs it

Extend the [existing commands](../specs/anthropic-study.md). Ship one versioned matrix per provider. This Meta example shows the first three settings.

```json
{"version":1,"settings":[{"provider":"meta","model":"muse-ember-1.1","transport":"direct","efforts":["high","xhigh","max"],"replicates":1}]}
```

Point `$MATRIX` at that file. For a verified private pilot with no prior spend, plan 16 groups at three efforts.

```sh
./photo-select-here.sh study plan --study "$study" --account "$ACCOUNT" \
  --matrix "$MATRIX" --budget-usd "$LIMIT" --request-limit 48 --workers 4
```

Planning is offline. Show each eligible or held setting, destination, retention, count method, request count and worst-case charge. Keep `count`, `run`, `resume --collect-only`, `report` and `review --blind` in Photo Select. No separate experiment script or automatic provider fallback.

## Provider contract

Extend `src/core/studyAdapters.js`, `src/core/studyPlan.js` and `src/providers/study.js`. Share validation and the ledger. Give each provider an explicit endpoint, credential, request encoder, response reader, token counter and dated tariff. Reject unknown routes before loading credentials.

- **Meta** uses `META_API_KEY` and [Chat Completions](https://dev.meta.ai/docs/reasoning) with `reasoning_effort`.
- **Google** uses `GEMINI_API_KEY` and [Batch generateContent](https://aistudio.google.com/docs/batch-api). Set the thinking level for [Helium](https://aistudio.google.com/docs/models/gemini-helium) and [Neon](https://aistudio.google.com/docs/models/gemini-4-neon). Match results by request key, even if reordered.
- **Mistral** uses `MISTRAL_API_KEY` and Chat Completions. Require model-specific evidence that each [preview](https://docs.mistral.ai/resources/release-notes/2026-12-17-mistral-5-nano-and-flash-public-preview) honors Max. Hold an unverified setting. Never relabel a default.
- **DeepSeek** uses `DEEPSEEK_API_KEY` and Chat Completions with [thinking enabled](https://api-docs.deepseek.com/guides/thinking_mode/) and explicit effort. Verify the [alias and tariff](https://api-docs.deepseek.com/quick_start/pricing/) against V4.1 Flash 1214. Record UTC and price each call in its applicable window.

Bind plans to provider, account, region, transport, model revision, effort, tariff and packet hashes. Record the served version where available. Hold drift or uncertain identity. Use synthetic fixtures to check ten images, full-length context, output headroom and structured replies. Never trim the correspondence, split a group or substitute an effort to make it fit.

## Preserve the experiment

1. Verify the original private packets against the [study archive](../../evals/model-study/README.md). Freeze ordered image bytes, filenames, context, prompt, people labels and each group’s curator roster. Add a verified import for the 44-setting pilot and ten-setting expansion. Join by group and packet identity across plans. Public aggregates support replay only.
2. Screen groups 1–16 against 105 reference picks. All 13 settings would require 208 group requests for 2,080 decisions. Report the 160-photo frontier separately. Among new settings, advance those on the pilot frontier or within one recovered pick of the best at or below their cost. Require complete results. Record the promotion list before opening further results.
3. Add groups 17–51 except group 27, which lacks one historical answer. Reuse the first 16 groups. Each promoted setting needs 34 more requests. Report the 340 new photographs separately and compare all 500 against the same 304 picks. Preserve the [historical sensitivity check](../specs/expanded-model-study.md).
4. Validate every filename exactly once, a keep or aside with a reason, the frozen speakers and a closing question. Keep dialogue holds visible. Preserve optional field notes separately. Never score a missing answer as an aside or put an incomplete setting on the matched frontier.

## Spending and recovery

Authorize each destination separately, including private tags, source text, images, geography and retention. Remote counts require their own approval. Require explicit Batch retention acceptance. Keep packets, keys, receipts and reviews private.

Reserve cold input, maximum output and fees before dispatch. Enforce cumulative dollar and request limits across resumes. Start with one seed and one reader. Pause on doubtful usage or less than 95% prefix reuse unless cold pricing was approved. Track cache reads, writes, images, reasoning and output without double counting. Reconcile uncertain sends by stored ID. Never retry a paid request automatically.

## Acceptance

- Run offline fixtures for all 13 settings, unsupported efforts, wrong destinations, oversized packets, malformed replies, interrupted jobs, duplicate results, changed prices and exhausted budgets. Prove that collection sends no new work and that no photo moves.
- Reproduce the 44-setting pilot and ten-setting expanded chart unchanged. Plot measured base USD per 40 photographs against recall. Show sample size, misses, extra keeps, total review load and cache use. Exclude the reference from dominance. Use unrounded values and repeat after dropping each group in turn.
- Review disagreements, shared misses and quiet frames blind before revealing models. Keep the editor’s judgment separate from agreement with Astra.
- Update the study guide, [operator skill](../../skills/run-model-study/SKILL.md), comparison page and offline fixtures. Require `npm run evals:study` and `npm run hillclimb` before enabling any adapter. Decide production use separately.
