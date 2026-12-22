---
name: verify-openai-batch
description: Check a local Photo Select openai-batch model upgrade, estimate shared-context cost, and reconcile an interrupted queued Responses job.
---

# Verify a local OpenAI Batch run

Start from the selected checkout. Run the exact launcher with `--print-checkout`
and confirm which source tree handles this invocation. Preserve the actual
directory, context, model, effort, ordered names, workers and heap option.

1. Read [RFC 0016](../../docs/rfcs/0016-openai-model-upgrade.md) and the
   [specification](../../docs/specs/openai-model-upgrade.md). Verify the current
   model card, service eligibility and prices before adding a profile. A model's
   presence in an account cannot establish its tier or image capabilities.
2. Append `--preflight` to the local command. Inspect the final JSON line. Check
   the image count, first-level requests, prefix size, useful output and actual
   transport plan. Quote prefix-only costs separately from images, ordinary
   text, reasoning, replies, retries and subsequent levels. Never launch paid
   curation as a side effect of verification.
3. For an upgrade, first demonstrate a failing behavior on synthetic input.
   Run `npm run evals:openai-upgrade`, then `npm run hillclimb`. Use the local
   checkout through the same script. The separate prompt-cache pilot scripts
   can incur real costs.
4. If interrupted, verify the active process and inspect the level’s private
   `.batch` directory. Match the frozen order, claims, job IDs, results and
   ledger. A known job can be retrieved with unchanged inputs. Leave an
   uncertain create or partial move held for reconciliation. Never delete a
   claim to force progress or retry on a more expensive tier.
5. For a cache hold, inspect each result's `response.body.usage` and match it
   by custom ID. Compare the rendered prefix and request settings locally.
   Check `cache_result` and `cache_diagnostic` in `jobs.ndjson`. The label
   `rewrite` means billed write and failed reuse. Preserve the level's
   `rewrite-v1-*` records along with the original claims, including any
   `.check` binding. Never remove one to reset the allowance.
6. A validated warm read followed by an equal short-lived write may keep both
   decisions. A next requested group goes alone. Never buy a dummy request.
   Require a verified read on that recheck before advancing. A hard miss,
   conflicting claim or missing evidence needs reconciliation. Rehearse the
   two-row ending, interrupted recheck, stale read, partial move and repeated
   miss offline. Run `npm run evals:people-index` when checking tag behavior.
7. Report simulated coverage, real billing and human editorial review separately.
   Keep names, images, briefs, keys and request bodies out of public evidence.

For an explicitly chosen local Sol trial, include `--sol-paired-probe` in
preflight. Report `seedAndPairWrites` as a prefix-only risk estimate. Check
both `paired_probe` rows and distinct response IDs in one job. A single
miss holds the next job. Preserve both original claims across recovery.
Use `npm run evals:openai-upgrade` to check paired failure, partial replay,
stale evidence, individual usage and the default singleton path offline.
