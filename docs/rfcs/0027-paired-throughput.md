---
id: photo-select-rfc-0027
title: Keep paired readers working through isolated failures
kind: research-inquiry
status: draft
stage: implemented
rfc: "0027"
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-25
canonical_path: docs/rfcs/0027-paired-throughput.md
relations: [{type: uses_method, target: photo-select-paired-throughput, href: ../specs/paired-throughput.md, context: Verify reader recovery and the stopped handoff.}]
---

# RFC 0027 · Keep paired readers working through isolated failures

[Operating specification](../specs/paired-throughput.md) for the [paired scheduler](0024-luna-meta.md) and [Finder rounds](0026-paired-finder.md).

## Problem and goal

A slow successful request can take minutes. Today a single failed transport can halt a
reader, wait for its slowest sibling, discard a proven cache window, then run a seed
and probe in series. Each success earns one more worker. A second fault can erase
the entire recovery. A healthy peer can run ahead while few groups reach Finder.

Optimize paired photographs filed per hour under unchanged model, effort, grouping,
roster, context, votes, budgets and cache requirements. Keep the shared worker ceiling.
Separate provider requests in flight from local preparation and paired completion.

## Decision

1. Scope the change to service recovery in full paired v2 runs. For each reader track
   recent verified transport successes and failures. With recent evidence of health
   isolate a lone transient reader or cold request fault. Leave its reservation and
   evidence in the journal. Keep other work moving. A failed transport supplies no
   cache measurement. Preserve a warm reader only for its original key and lifetime.
2. Do not isolate a throttle, Retry-After, seed or probe failure, unknown fault,
   or burst. Respect the existing provider cooldown, drain, finite probe budget,
   and hard stops for integrity, billing and real cache failures. A different reader
   may still progress independently. A cache probe must still pass 95% reuse.
3. Defer an eligible replacement until its own deadline. Wake on the earliest due
   work even if no requests remain active. Reconstruct deadlines after restart.
   Reuse the original retry policy, one successor per eligible reader and group,
   and both financial and request ceilings. Local recovery stays first. Never
   free an unresolved charge or replay a successful peer.
4. After a provider pause admit one check. Require fresh cache proof where applicable.
   Then restore a bounded fraction of recently successful concurrency. Grow in
   measured steps on fresh successes toward the configured limit. Count only real
   requests when estimating prior concurrency. Respect backlog, host pressure,
   shared allocation, cancellation and another fault at every step. Persist enough
   schedule information to distinguish a probe, limited recovery and normal work.
5. For the running owner project add an explicit, dry-runnable
   `pair upgrade --throughput-recovery --stopped-tip HASH` from the pinned routine
   release. Require the existing plan and launch, same worker count, drained lanes,
   an exact journal tip and unchanged receipts. Append a linked upgrade without
   editing history. Use the same workspace, writer lock and Terminal tab on resume.
   A process restart starts with fresh cache checks. Its retry counter survives.

## Evaluation and rollout

Use deterministic, offline failures and clocks. Verify an isolated failed reader
does not block another group, a delayed successor stays unique across restart,
a burst or provider deadline pauses admissions, and proven recovery restores
parallelism faster than one permit per result. Test cold and cached readers,
cancellation, wrong upgrades, failures during probes, actual cache misses and
unchanged caps. Replay the predecessor with no new provider calls before activation.

Compare scheduler limits, service downtime, receipt times, successful cache reads,
paid retries, held requests and physical filings over equivalent windows. Report
adopted votes separately. A resumed process alone proves no throughput gain.

On a failed preview leave the predecessor intact. After installation pause and
diagnose against the latest journal if checks fail. Never revert a live journal
to an earlier tip, silently expand a budget, or start a second writer.
