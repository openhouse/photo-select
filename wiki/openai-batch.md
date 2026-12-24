---
id: photo-select-openai-batch
title: How to check a large local OpenAI Batch run
kind: method
status: maintained
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-21
canonical_path: wiki/openai-batch.md
summary: Separate preflight estimates, live reuse evidence and the photographic decision.
relations: [{type: related_to, target: photo-select-rfc-0016, href: ../docs/rfcs/0016-openai-model-upgrade.md, context: Review model and transport choices.}]
---

# What changes when the model changes?

Append `--preflight` to a local `openai-batch` invocation. Read the last JSON
line. A large context can fit and still cost a great deal. Multiply the price
of a read by all remaining first-level requests and add the first write.
The preview does this for the reviewed Batch-only models. It excludes images,
changing text, generation and deeper rounds. A cache hit is never guaranteed.

[Model support](https://developers.openai.com/api/docs/models/gpt-6.3-astra)
and [tier pricing](https://developers.openai.com/api/docs/pricing) answer
different questions. Astra 6.3 uses queued Responses. A worker count of twenty
can prepare twenty photo groups. The first group seeds the cache and the
second checks reuse. For large inputs, the next job holds at most two groups,
then up to four at a time. More jobs can take longer. Each accepted group
can still cost a full write.

If the first group reads an existing entry and the next rewrites that exact
amount within 30 minutes, Photo Select warns and keeps both validated results.
It records a failed read. The next requested group, if any, must show a real
read before the queue expands. A second miss stops the run. The allowance
applies once per level and cache key. There is no additional paid test group.
A successful offline replay cannot predict the hit rate for a large run.

## Sol paired probe

Use `--sol-paired-probe --preflight` with local `openai-batch` and
`gpt-6.2-sol`. Check `prefixOnlyUSD.seedAndPairWrites` before deciding on
paid work. That amount covers up to three prefix writes. Images, other
input, output and subsequent jobs cost extra. Keep any trial separate from
an active run. The option stays off unless requested.

In a small synthetic study both single follow-ups rewrote the prefix. Four
requests submitted in two pairs read it. The 30-minute seed unexpectedly
hit an existing entry, and scheduling differed. These observations justify
a test. They cannot establish that pairing causes reuse on photographs.

A fresh seed can be followed by two groups sharing one job and one comparison
ID. Find both `paired_probe` entries in `jobs.ndjson`. Each needs a billed
read covering at least 95% of the prefix. A failed pair stops the queue.
The next jobs are capped at two groups each. A single remaining group goes
alone. The program never adds a purchase to fill a pair.

The private `.batch` directory holds the queue, requests and receipts. Keep
it with the level. After interrupted polling, run the same command with
unchanged inputs to collect an accepted job. If the job ID is unknown, reconcile
it against the service before proceeding. Keep the recovery records with the level even after files move. Check the
per-request usage and the diagnostic reason, if available. A read and a write
can produce equally useful decisions at very different costs.

Read [RFC 0016](../docs/rfcs/0016-openai-model-upgrade.md),
the [acceptance cases](../docs/specs/openai-model-upgrade.md) and
the [operator skill](../skills/verify-openai-batch/SKILL.md).
The [offline eval](../tests/openaiUpgrade.test.js) and
[launcher rehearsal](../tests/openaiLauncher.test.js) exercise software behavior.
An editor still needs to judge what the model noticed in the photographs.

## Rolling Flex

[RFC 0021](../docs/rfcs/0021-rolling-flex.md) lets verified readers refill
individual slots. Compare delivered decisions per hour with provider completion
times. A cache hit alone cannot establish throughput. Check the
[recovery rules](../docs/specs/openai-model-upgrade.md#rolling-flex) before resuming.
