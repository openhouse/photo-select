---
id: photo-select-rfc-0032
title: Hardware-aware preparation for paired photographic selection
kind: research-inquiry
status: draft
stage: implemented
rfc: "0032"
decision_owner: Jamie Burkart
summary: Prepare verified JPEGs in parallel without changing the photographs or what either reader receives.
visibility: public-safe
sensitivity: low
last_reviewed: 2027-01-01
canonical_path: docs/rfcs/0032-hardware-aware-preparation.md
relations: [{type: related_to, target: photo-select-rfc-0031, href: "0031-sustained-throughput.md", context: "Carry forward reader health and scheduling."}, {type: uses_method, target: photo-select-hardware-preparation, href: "../specs/hardware-aware-preparation.md", context: "Check limits and equivalence."}, {type: uses_method, target: photo-select-image-preparation, href: "../../wiki/hardware-aware-preparation.md", context: "Interpret running output."}]
---

# RFC 0032 · Hardware-aware preparation for paired photographic selection

**Implemented as an opt-in · January 1, 2027**

## Decision

Give the local renderer its own limits. A photographer can ask for thousands of available reading slots while the workstation processes just a few images concurrently. Keep all editorial and financial choices separate from these limits.

## Evidence and hypothesis

A twelve-core workstation with 96 GiB of memory showed an empty ready queue, roughly ten seconds to prepare a ten-image group and about a second per JPEG. Most time in preparation went into rendering. While one reader was catching up, the other had no backlog. Increasing the HTTP ceiling alone would leave that work serial.

Measure elapsed time from acquiring a group to both request bodies being ready. Also count photographs filed per hour. Faster preparation helps when a provider can accept more work. A service pause, exhausted allowance or slower response can still determine completion time.

## Design

1. Retain the adaptive scheduler from [RFC 0031](0031-sustained-throughput.md). A single FIFO shared across groups limits concurrent file reads, verification and rendering. Reassemble results in input order. Drain started work on an error. Keep the existing diagnostic pass for unverified damaged groups.
2. Select the profile before launch. Set the libuv pool before Node starts. Limit native Sharp threads for the level and restore the prior value at exit. Use the same CPU renderer on every profile.
3. Budget preparation independently from provider concurrency. Account for concurrent originals, temporary buffers, JPEGs, request copies and text. Allow a large foreground group to run alone. Avoid prefetching an unknown-size group. Respond to contention, host pressure and event-loop delays with bounded trials and rollback.
4. Reuse a JPEG only with an existing commitment to its digest and length. Check the current original first. Publish private files atomically under a project marker. A miss, corrupt entry or unavailable disk falls back to the existing renderer. The output must still match the commitment.
5. Keep demand in control of billing and transmission. A cached JPEG grants no permission to send, retry, charge, vote or move an image. Preserve group membership, position, original or historically bound filename, image bytes, tags, curator order, full context, prompts, settings, request hashes and response checks.
6. Record per-level timings, photo throughput, local pool occupancy, memory budget, pressure, waits and cache outcomes. Readback remains available while decisions arrive. Keep personal content out of metrics.

## Activation and reversal

Use a fresh automatic v2 plan or the reviewed, drained adaptive predecessor. A live migration binds the stopped tip, exact release, launch, predecessor, level, profile, worker grant and inherited recovery policy. Refuse a stale tip, an active sender, incomplete history or changed grant. Preview under one writer and accept only that preview. Confirm the new writer and a new joined group after restart.

Use the [operating contract](../specs/hardware-aware-preparation.md) for settings and rollback. Disable speculation and hardware tuning together with classic scheduling if needed. Preserve the journal and existing receipts across every mode.

## Acceptance

Run the synthetic byte comparison and local failure checks. Exercise cold and warm reads, interruption, repair, pressure and a repeated install. Observe the same photograph in the archive and exactly one destination. Review representative matched windows before claiming a sustained gain. Stop for a request mismatch, a change in accounting or a second writer.

## Alternatives

A different encoder, lower resolution, GPU conversion, abbreviated context or changed group size could change editorial inputs. None are part of this release. Persistent provider responses stay in the existing journal. The disposable local cache stores JPEGs alone.
