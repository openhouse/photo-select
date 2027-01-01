---
id: photo-select-sustained-throughput
title: Verify sustained throughput
kind: method
status: draft
visibility: public-safe
sensitivity: low
last_reviewed: 2027-01-01
canonical_path: docs/specs/sustained-throughput.md
relations: [{type: related_to, target: photo-select-hardware-preparation, href: "hardware-aware-preparation.md", context: "Compare resource limits."}, {type: related_to, target: photo-select-rfc-0031, href: "../rfcs/0031-sustained-throughput.md", context: "Read the experiment and acceptance criteria."}, {type: uses_source, target: source.pair-preparation, href: "https://github.com/openhouse/photo-select/blob/feature/open-weights/src/core/preparationPolicy.js", context: "Trace local trial and rollback."}, {type: uses_source, target: source.pair-service-health, href: "https://github.com/openhouse/photo-select/blob/feature/open-weights/src/core/serviceHealth.js", context: "Check reader-specific limits."}, {type: uses_source, target: source.pair-ready, href: "https://github.com/openhouse/photo-select/blob/feature/open-weights/src/pair/preparedQueue.js", context: "Inspect reservations and eviction."}, {type: uses_source, target: source.pair-performance, href: "https://github.com/openhouse/photo-select/blob/feature/open-weights/src/pair/performance.js", context: "Interpret the timing samples."}, {type: uses_source, target: source.pair-equivalence, href: "https://github.com/openhouse/photo-select/blob/feature/open-weights/tests/pairRequestEquivalence.test.js", context: "Verify raw request equivalence."}, {type: uses_source, target: source.pair-simulation, href: "https://github.com/openhouse/photo-select/blob/feature/open-weights/evals/paired-throughput.mjs", context: "Repeat the sensitivity study."}]
---

# Verify sustained throughput

[RFC 0032 settings](hardware-aware-preparation.md) extend this policy when a resource profile is enabled.

## What can change

The automatic v2 pair may adjust how many groups it prepares locally, which already eligible group it prepares ahead of time, and how much traffic each healthy reader can accept. A new plan can opt in with `--throughput-policy adaptive`. A manual or fixed allocation cannot opt in. Pilot, single-model and replacement work keep their existing admission rules. The ordinary default is classic. An approved adaptive run can select `--throughput-policy classic` on resume, leaving its ledger and grant intact.

The eight experiment variants in [RFC 0031](../rfcs/0031-sustained-throughput.md) use masks 0, 1, 2, 4, 3, 5, 6 and 7 in order. Zero means classic. Use `--throughput-features N` only on a fresh adaptive pair plan. The normal adaptive setting supplies 7. Approval binds the configuration. An active writer cannot change the mask.

## Admission and pressure

* Start with up to four local preparations. Use the same live limit at admission and rendering. After two starved one-minute windows, try adding half the current local slots, rounded up. Stop at 32 or the shared ceiling. A trial that gains less than 5% restores the last limit and rests for three windows. Pressure or a full queue halves the local limit, with a floor of one. Pressure can cut once every 15 seconds. Native image operations stay in place.
* Hold up to four speculative groups initially, recalculating from sends per second times the greater of 15 seconds or p95 preparation duration. Round up and bound by one to sixteen and the worker ceiling. Refuse speculation above 256 MiB including estimated work in progress. Account for the largest input, prepared JPEGs, base64, both requests and text. A group with an unknown render size uses the conservative foreground path. Ready bytes count serialized request bodies. These figures do not measure whole-process memory.
* Prefer eligible funded work. Skip unresolved verification, imported proofs, image holds and paused readers in speculative work. A speculative miss or eviction can only cause local rebuilding. A verified vote never grants a second send. Drain pending preparations on shutdown and discard ready data. RAM is disposable.
* Keep the single writer. At admission verify source edition, request identity, approved roster and labels, existing receipts, ownership, budget, cache, delayed retries and current level. Neither a queue entry nor a rebuild can grant a request. A single approved cloud send still has its own durable intent. Allow outstanding work to finish when the ceiling falls.
* Only previously demonstrated reader or cold traffic can isolate an ordinary transient failure. Require two recent successes in five minutes, at least two active requests and no mandatory cooldown. Two faults within a minute cut admission by a quarter. Five percent faults in a sample of at least 20 cut it in half. Use the last 100 outcomes. Cut at most once per minute. Five consecutive faults or a rate of 15% forces service recovery. After a quiet minute, eight successful readings at sufficient concurrency can recover up to a quarter. Restore recorded service limits on resume.
* A 429, throttle or provider retry deadline, seed or probe failure and persistent failure follow the existing lane gates. Account, cache, evidence and financial stops retain authority. Keep the predecessor's cumulative retry allowance. A local policy cannot create a replacement grant.

## What the terminal means

Read the per-level paired count, discussions, tag-derived curators, decisions and reasons as before. The extra lines show local slots in use, ready groups, retained MiB, current-session photographs filed per hour, service health, and seconds of eligible local admission wait. That wait includes preflight. Service health and unprocessed groups are separate. Check backlog when a reader already finished. ETA can be absent during a hold or before reliable rates exist. Existing meters distinguish observed cost from upper bounds.

Inspect the latest durable schedule for individual timing percentiles, queue drops and lag. Timing samples roll over after 200 observations per stage. Count actual joined, filed photographs over comparable healthy windows and report service pauses separately. A fresh process starts a fresh rate sample.

## Rehearse and hand over

Run `npm run evals:sustained`. Require exact destination, method, raw bytes, counts and order within each request. Test the classic baseline, each experimental combination, interruption, one permitted parse repair, unchanged reviewed selections, byte corruption and missing or duplicate sends. A mismatch blocks deployment. Keep the synthetic references frozen. Use the separate [sensitivity study](../../evals/paired-throughput.mjs) to investigate pressure. Its absolute rates cannot forecast production.

For the reviewed full-run upgrade, start from the matching canonical-filename and independent-reader receipts. Interrupt once. Wait for a paused journal on the same level with no active readers, pending attempts or sends and no writer. Record its tip. On the reviewed candidate run `pair upgrade --workspace DIR --approve PLAN --workers N --release RELEASE --throughput-policy adaptive --stopped-tip TIP --dry-run`. Check launch, preserved ceilings, billing and retry consumption. Install the exact candidate under the writer lock. Repeat that upgrade command with `--accept-preview DIGEST` replacing `--dry-run`. A stale tip requires a new preview. Resume the original command with its approved inputs, policies and readback. Check one live writer, the installed release, the target level and new verified filings. Do not rewrite earlier receipts to roll back. Drain first and resume the same release with the classic override.

## Read the sensitivity study

Run `node evals/paired-throughput.mjs --json` for every result, including non-frontier settings. Each metric reports minimum, median and maximum across three common seeded traces. These ranges show scenario sensitivity. They are not confidence intervals.

This is a simplified offline model. Each trace spans up to two hours in ten-second buckets with 3,000 groups of ten, or 15 groups in the last-groups scenario. It uses the actual preparation and service controllers. It approximates provider slots, queue demand, preparation, failures and local load. Luna's measured 456-second median anchors the latency input. The other latencies, 16 MiB ready group size, native saturation at eight preparations and failure timings are assumptions. For each trace the count of filings is approximated by the smaller completed lane total. The model omits warm-up, exact group joins, filesystem contention and live billing. Failed readings stay open for reconciliation in the simulation. Compare attempts per 100 modeled filings as an exposure measure, never as a dollar quote.

### Recorded results

Modeled photos per hour at a 2,000-slot ceiling, median (range). The final column lists non-dominated settings under the simulated median throughput, busy desktop time, failed readings, attempts per 100 filings and peak retained MiB. Equal alternatives can share the frontier. The A through H definitions follow the RFC.

| Scenario | Classic A | All changes H | Modeled frontier |
| --- | ---: | ---: | --- |
| healthy | 6,675 (6,545–6,735) | 13,225 (13,150–13,240) | B, E, F, H |
| slow Luna | 6,205 (6,120–6,285) | 12,300 (12,290–12,310) | B, E, F, H |
| slow Meta | 6,255 (6,165–6,285) | 12,250 (12,225–12,410) | A, B, C, D, E, F, G, H |
| only Luna | 13,355 (13,245–13,405) | 24,379 (24,215–24,771) | B, E, F, H |
| isolated | 5,965 (5,775–6,070) | 11,425 (11,255–11,565) | A, B, D, F |
| clustered | 6,085 (5,955–6,120) | 11,835 (11,650–11,970) | A, B, D, F |
| outage | 5,655 (5,600–5,695) | 11,005 (10,975–11,075) | A, B, D, F |
| cache miss | 6,560 (6,430–6,625) | 12,990 (12,910–12,995) | B, E, F, H |
| memory pressure | 3,690 (3,620–3,750) | 3,070 (3,055–3,100) | A, C, D, G |
| busy desktop | 5,350 (5,255–5,370) | 3,990 (3,965–4,070) | A, B, C, D, E, F, G, H |
| last groups | 885 (857–885) | 885 (857–885) | A, B, C, D, E, F, G, H |
| restart | 6,615 (6,505–6,685) | 12,970 (12,895–12,970) | B, E, F, H |

At the smallest ceiling the lone-reader medians tie at 745. At 256 the model predicts a preparation benefit. With 2,000 slots in healthy operation the preparation-only setting and the full policy tie. In the outage trace and on a busy desktop the more conservative controls have throughput costs. These results support observing individual controls and keeping a fallback. Verify any improvement with actual filings and the same document, photograph mix, cache state and provider availability before making a speed claim.
