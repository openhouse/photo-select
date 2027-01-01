---
id: photo-select-hardware-preparation
title: Verify hardware-aware image preparation
kind: method
status: draft
visibility: public-safe
sensitivity: low
last_reviewed: 2027-01-01
canonical_path: docs/specs/hardware-aware-preparation.md
relations: [{type: related_to, target: photo-select-rfc-0032, href: "../rfcs/0032-hardware-aware-preparation.md", context: "Review the decision."}, {type: uses_method, target: photo-select-sustained-throughput, href: "sustained-throughput.md", context: "Check underlying adaptive scheduling."}, {type: uses_source, target: source.pair-resource-policy, href: "https://github.com/openhouse/photo-select/blob/feature/open-weights/src/core/resourcePolicy.js", context: "Check bounds and rollback."}, {type: uses_source, target: source.pair-image-store, href: "https://github.com/openhouse/photo-select/blob/feature/open-weights/src/pair/imageStore.js", context: "Check verified JPEG reuse."}, {type: uses_source, target: source.pair-hardware, href: "https://github.com/openhouse/photo-select/blob/feature/open-weights/src/pair/hardware.js", context: "Inspect ordering and native concurrency."}, {type: uses_source, target: source.pair-hardware-tests, href: "https://github.com/openhouse/photo-select/blob/feature/open-weights/tests/pairHardware.test.js", context: "Repeat failure cases."}]
---

# Verify hardware-aware image preparation

Use `--resource-profile balanced` with automatic paired selection. A fresh v2 plan binds the feature. An existing adaptive project requires a stopped upgrade with `--resource-profile balanced --stopped-tip HASH --dry-run`, then the same proposal with `--accept-preview DIGEST` in place of the dry run. Keep launch consent, accounts, caps and original workers. A subsequent run or resume can choose an approved feature's local profile.

| Profile | Image slots | Threads per image | libuv default | MiB initial / ceiling | Ready target |
|---|---:|---:|---:|---:|---:|
| interactive | 2 | 2 | 8 | 512 / 1,024 | 2 |
| balanced | 4 | 2 | 16 | 1,024 / 2,048 | 4 |
| intensive | 8 | 1 | 16 | 2,048 / 4,096 | 8 |

The wrapper respects an existing `UV_THREADPOOL_SIZE`. For run and resume, override with `--image-concurrency` and `--native-threads` (1–12), `--prepared-groups` (1–16) and `--preparation-memory-mib` (256–4096). Numeric limits accept `auto`. CPU availability, worker grants and one sixteenth of physical memory bound defaults, with a 256 MiB floor. Memory figures estimate preparation only. The renderer, HTTP requests and Node runtime may hold additional memory.

After contention, grow reservations by up to 50% inside the ceiling. Revert a trial below 5% improvement in prepared groups per second. Pressure halves reservations to the floor, reduces image concurrency and drops speculative work. Drain started work. Demand may process one oversize group with no retained queue.

## Private local cache

The default is `verified-images-v1` inside the private workspace. An absolute `--image-cache-dir` may name a separate, private directory outside source and working trees. Keep it on a volume with room for the archive. Enable with `--image-cache verified` or disable with `--image-cache off`. The default is 250 GiB. Set `--image-cache-max-gib` from 1 to 2048. Evict owned entries on insertion and preserve at least 4 GiB or the larger project reserve. Files are private and content addressed. Never publish this directory.

Each lookup follows the original source stamp and hash checks. Bind source digest, original digest when available, expected JPEG digest and length, renderer implementation, settings, platform and native versions. Verify the bytes again after lookup. Reject foreign markers and unsafe paths. Coalesce identical in-flight renders. A cache hit still requires the ordinary final request checks. To revert on a drained job use `--throughput-policy classic` without resource flags. Keep all receipts.

## Evidence

Run `npm run evals:preparation` with isolated fixtures. The recorder compares URL, method and exact body for Luna and Meta, including a short final group, historical labels, a guest curator, resumed work and a repair. The remaining tests cover limits, pressure, source changes, symlinks, eviction, disk reserve, physical filing and upgrade lineage.

An offline check repeated one ten-image group five times with a short sample context and a 2048-pixel, quality-100 render. Median times were 10.851 s serial, 3.429 s balanced cold and 0.611 s warm. Every pair matched the baseline byte for byte. These are local preparation measurements on one group. Check live rates separately using matched windows with similar backlog, service health and cache mix.

When resuming, an absent or false proposal reads the installed profile. Projects that installed the initial hardware release require one more stopped preview of the same profile. Retain the original receipt and append a linked correction. Verify both the ordinary command path and the receipt reader.
