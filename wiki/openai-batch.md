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
allows twenty requests in a group. The first request can write the shared
prefix and the second checks reuse. Remaining requests wait for the receipt.
A failed check stops future work. Requests already accepted can still cost money.

The private `.batch` directory holds the queue, requests and receipts. Keep
it with the level. After interrupted polling, run the same command with
unchanged inputs to collect an accepted job. If the job ID is unknown, reconcile
it against the service before proceeding. A cache miss is a cost hold even if
the model returned useful decisions.

Read [RFC 0016](../docs/rfcs/0016-openai-model-upgrade.md),
the [acceptance cases](../docs/specs/openai-model-upgrade.md) and
the [operator skill](../skills/verify-openai-batch/SKILL.md).
The [offline eval](../tests/openaiUpgrade.test.js) and
[launcher rehearsal](../tests/openaiLauncher.test.js) exercise software behavior.
An editor still needs to judge what the model noticed in the photographs.
