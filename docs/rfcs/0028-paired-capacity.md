---
id: photo-select-rfc-0028
title: Keep paired work moving when Flex runs out of capacity
kind: research-inquiry
status: draft
stage: implemented
rfc: "0028"
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-26
canonical_path: docs/rfcs/0028-paired-capacity.md
relations: [{type: uses_method, target: photo-select-paired-capacity, href: ../specs/paired-capacity.md, context: Check recovery and funding before a paid resume.}]
---

# RFC 0028 · Keep paired work moving when Flex runs out of capacity

## Why

A Luna HTTP 429 stopped both queues. Its provider code was discarded.
We cannot tell retrospectively whether capacity, an account restriction or
something else caused it. Meanwhile a faster reader had finished thousands of
groups before its partner sent a first request. Unsent requests and their
possible repairs reserved most of the shared budget. Only a pair of verified
votes can move a photo into Finder.

## Decisions

- Follow [OpenAI Flex guidance](https://developers.openai.com/api/docs/guides/flex-processing).
  Recognize an explicit Luna Flex 429 with code `flex_unavailable`. Preserve an
  allowlisted reason and the retry deadline. Save no provider message, arbitrary
  code, credentials or response headers. Billing signals, retry vetoes and
  unknown 429s remain stops. Preserve the existing recognized rate limits.
- Slow only the affected provider for temporary capacity. Respect
  `retry-after-ms`, then `Retry-After`, otherwise bounded exponential backoff
  with jitter. Keep the existing finite checks, fresh cache proof and long
  delay protection. Count every request. Never switch tiers, infer a refund
  from a bare status, or replay a verified reading. Keep conservative exposure
  for unpriced attempts. The pinned retry limit covers routine resubmissions,
  including capacity errors. Once exhausted, continue with eligible first
  requests after cooldown and hold the rejected group for review.
- On full automatic paired runs, prioritize groups that already have a verified
  peer. When a reader has enough funded work waiting, slow new claims by its
  faster partner. Limit the lead in proportion to shared workers, lend freed
  slots to the reader with the backlog, and reopen fresh admissions as it
  catches up. Account for work still being prepared. Preserve independent
  progress on existing claims and avoid deadlock if one side is unavailable.
  Keep fixed scheduling, pilot scopes and cold-price ceilings intact.
- Never erase an old reservation. Reduce future advance reservations by
  controlling admissions. Report metered estimates, unresolved exposure and
  unsent commitments separately. Keep the same launch, workers, photos,
  sourcebook, people, groups, votes, provider accounts and caps. Earlier
  ambiguous holds stay protected. A successful local salvage needs no retry.
- Provide a dry-run and a linked `pair upgrade --capacity-recovery` receipt
  from the exact drained throughput release under the existing locks. Verify
  the plan, release, stopped tip, history, working folder and projections,
  then resume once with readback in the same terminal.

## Acceptance

Reproduce the 429 misclassification offline and test provider identity, delays,
veto, unknown and billing errors, exhausted allowance and fresh work. Exercise
both directions of the lead, warmup, budget pressure, starvation and restart.
Reject changed or active upgrade predecessors. Verify unchanged journal rows,
retry ledger and reservations at upgrade. Check actual requests, paired filings
and the Finder counts after resume. Compare throughput only over comparable
windows. A blocked upgrade leaves the old evidence intact. Pause and diagnose
any inconsistency without rolling back a paid journal.
