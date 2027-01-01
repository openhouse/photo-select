---
id: photo-select-rfc-0017
title: Change only the model in Photo Select
kind: research-inquiry
status: draft
stage: pilot
implementation: Opt-in shared planner implemented and tested offline. Live trials pending.
rfc: 0017
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-22
canonical_path: docs/rfcs/0017-openai-model-portability.md
summary: Use one cache policy with reviewed OpenAI model capabilities and measured reuse.
relations: [{type: related_to, target: photo-select-rfc-0016, href: 0016-openai-model-upgrade.md, context: Preserve the existing launcher and recovery guarantees.}]
---

# RFC 0017 · Change only the model in Photo Select

## Pilot implementation

Supply `--openai-budget-usd` once per invocation or set `PHOTO_SELECT_OPENAI_BUDGET_USD` for fresh runs. Within that configuration, change only `--model`. Append `--preflight` to inspect the plan without starting the run. Keep the original setting on resume. Existing uncapped runs retain RFC 0016 behavior. See the [operator procedure](../../skills/verify-openai-model-change/SKILL.md).

## Decision requested

Adopt one cache policy for reviewed OpenAI models. On a new run, a photographer can change `--model` and keep the rest of the `--provider openai-batch` command. The model may change the photographs selected, cost and elapsed time. The photographer retains control of the brief, panel, service options and spending limit.

[RFC 0016](0016-openai-model-upgrade.md) already supports several models. Today, cost estimates cover only some profiles and the two routes handle reuse separately. This proposal changes no running job.

## One planner, two ways to submit

Give local preflight and paid dispatch the same planner. It takes a reviewed model profile, the requested groups, remaining budget and prior receipts. It returns the next eligible groups or a reason to wait. Flex sends individual requests. Batch submits a file and reconciles rows by ID. Both return the same usage fields to the planner. Adding a compatible model should require a profile and tests, without a new scheduling branch.

## Why one policy

In a [generated-text experiment](../../evals/openai-cache-observations.json), each trial began with a fresh 543,032-token prefix. After the initial write, Batch trials compared a single request with a two-request job sharing that prefix. A read needed at least 515,881 billed cached tokens.

| Completed trials through December 22, 12:12 UTC | Single reads | Paired reads | Pairs with both reads |
| --- | ---: | ---: | ---: |
| Astra 6.3 Batch | 2/3 | 6/6 | 3/3 |
| Sol 6.2 Batch | 1/3 | 5/6 | 2/3 |
| Terra 6.1 Batch | 3/3 | 4/6 | 1/3 |
| Total | 6/9 | 15/18 | 6/9 |

Terra and Luna each read 3/3 on Flex. Luna Batch was pending at the cutoff. The jobs shared cache history and the provider controlled execution timing. These small samples cannot establish a pairing advantage or a Sol-specific cause. Keep the first verification request single. Measure both individual reads and jobs where every row passed.

## What stays constant

Keep the requested group size, including a smaller final group. Preserve image order, the entire brief, people lookups, ordered curators, effort, decision schema and file handling. Freeze each group through repair and restart. A model that cannot do the requested work must explain the incompatibility before submission.

## How a run proceeds

1. **Plan locally.** Use one dated profile per exact model ID for image support, limits, reasoning, structured output, cache settings, eligible routes and prices. Show the chosen route for each group size, output allowance, expected cost and exposure if every read becomes a write. Recheck actual inputs and reserve funds before dispatch. Hold on unknown capability, price or insufficient budget.
2. **Separate the work.** Put stable instructions and context before the explicit 30-minute breakpoint. Keep photographs and changing details after it. Isolate reuse by model, route and compatible request settings. Preserve existing keys for unchanged requests. A changed request starts a separate history.
3. **Prove reuse.** For three or more compatible groups, send one requested group, then one more alone. The first may write. The second must read at least 95% of the local prefix. Check billed usage on every response. Keep valid decisions even when reuse fails. For shorter queues, show the full cost up front and proceed only under a permitted route without assuming savings.
4. **Increase gradually.** After proof, allow two concurrent readers, then four after a clean round. Respect lower worker, route and budget limits. On a miss, stop new submissions and reconcile outstanding work. Only a warm first read followed by an equal, verified short-lived rewrite can qualify for RFC 0016’s one recheck on the next requested group. Never buy a dummy request or silently switch tiers.
5. **Resume safely.** Match saved groups and request identities. Recover known jobs, retain validated decisions and hold ambiguous submissions or partial file moves. A restart cannot replenish a spent recovery allowance.

## Acceptance and rollout

Run the [offline checks](../specs/openai-model-portability.md) before changing dispatch. Compare the proposed plan with current behavior without sending requests. Then require a separately authorized, capped trial for each route. Report read coverage, rewrites, holds, cost per valid decision and elapsed time. Assess photographic judgment separately.

Enable the policy only after recovery tests pass and the trial stays within its agreed limits. On regression, stop new dispatches and restore the previous planner for new runs. Preserve outstanding jobs and their original records.

Review [cache semantics](https://developers.openai.com/api/docs/guides/prompt-caching), [Batch](https://developers.openai.com/api/docs/guides/batch), [Flex](https://developers.openai.com/api/docs/guides/flex-processing) and [pricing](https://developers.openai.com/api/docs/pricing) before admitting a model.
