---
id: photo-select-rfc-0016
title: Preserve the local Photo Select workflow on GPT-6.3 Astra
kind: research-inquiry
status: maintained
stage: implemented
rfc: 0016
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-21
canonical_path: docs/rfcs/0016-openai-model-upgrade.md
summary: Keep the local openai-batch command and protect long-context runs when a model lacks Flex.
relations: [{type: uses_method, target: photo-select-openai-batch, href: ../../wiki/openai-batch.md, context: Check real cache reuse before increasing concurrency.}]
---

# RFC 0016 · Keep one command across OpenAI model generations

## Decision

A photographer should be able to change the model without rewriting an exhibition brief,
reducing the panel, or accepting an undisclosed price tier. For local `openai-batch`,
select transport from a reviewed model profile. Keep the installed launcher, explicit
directory, workers, renderer, tag additions, filename checks, archive and selection steps.
Leave GitHub tools, other providers and the default model alone.

[GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra)
accepts images, structured Responses and xhigh. Budget the complete request within
922,000 input, 128,000 output and 1,050,000 combined tokens. Count the shared text
locally once and allow for the changing instructions, schema, metadata, images and safety
reserve. Reject missing context, unusable budgets and unsupported efforts before sending.

## Why queued Batch

[Pricing](https://developers.openai.com/api/docs/pricing) excludes 6.3 Astra and 6.2
Astra and Sol from [Flex](https://developers.openai.com/api/docs/guides/flex-processing).
Use the [Batch API](https://developers.openai.com/api/docs/guides/batch) with
`/v1/responses` and the 24-hour completion window for them. Each stage may take
that long. Standard and expedited service, a model substitution and Chat Completions
fallback all change the bargain. Never switch to them on error.

## Cost and recovery

Preserve [explicit caching](https://developers.openai.com/api/docs/guides/prompt-caching)
with the existing 30-minute lifetime. Partition by actual reusable content. Use real
curation work as seed and probe, one at a time. Require at least 95% of the locally
counted prefix on the probe before sending readers. Check reader receipts too.
A Batch queue can outlast the cache. Earlier Terra tests with GitHub tools
recorded both [successful reuse](../../evals/probes/2026-09-11-github-cache-initial.json)
and [a probe miss](../../evals/probes/2026-09-11-github-cache-diagnostic.json).
Neither establishes reuse on Astra.
Hold on missing proof or a miss. One case permits a single further check. A
warm first read can be followed by an equal, completely new 30-minute write
within the same lifetime. Preserve both valid results and record the miss.
Use only the next requested group to verify reuse. If none remains, end
without a test purchase. A failed recheck blocks further work. The allowance
is consumed once per level and key and survives a restart.

Request [cache diagnostics](https://developers.openai.com/api/docs/guides/prompt-caching/diagnostics)
against the last comparable response. These can flag a changed setting.
The per-response usage remains the billing evidence. A stale receipt can
finish its own work. Ask for a fresh single read before submitting parallel
work. Limit long-context jobs to two readers initially, then four. This trades
throughput for a smaller potential loss on each accepted job.

### Experimental Sol pairing

The local `--sol-paired-probe` option for `gpt-6.2-sol` changes the check
after a single seed. Two previously requested groups may share a Batch job.
This exposes one additional group to a full write before the first cache
check completes. Require both reads and limit subsequent jobs to two groups.
Keep the single check as the default. The paired check has no rewrite exception.
See the [Sol procedure](../../wiki/openai-batch.md#sol-paired-probe).

At published long-context Batch rates, an illustrative 540,000-token prefix costs
$5.40 to write and $0.216 to read. Ordinary input, output and other charges are
additional. The discount does not guarantee a hit, the same bill or Flex latency.
Short contexts and eligible older Flex configurations remain separate cases.

## Acceptance

Exercise the local launcher with a large synthetic brief, nine fictional lenses,
twenty workers and xhigh. Inspect the wire body and receipts, failures, restarts,
filename coverage and full local hill climb. Separate offline transport evidence
from paid acceptance and blind editorial review. Keep all private inputs out of Git.
Follow the [spec](../specs/openai-model-upgrade.md) and [operator guide](../../wiki/openai-batch.md).
