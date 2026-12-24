# Selection snapshot acceptance criteria

Draft for [RFC 0022](../rfcs/0022-selection-people-snapshot.md). Applies to every provider using people metadata. The current [prefetcher](../../src/peoplePrefetch.js) stages a level in memory. The durable gate below remains proposed.

## PS1 · Before dispatch

Freeze the ordered manifest of eligible originals and archive hashes. For transport only, validate basenames, trim and normalize to NFC before comparing echoes. Detect collisions using Photo Filter’s lowercase key without the final extension. Preserve exact original filenames for prompts, receipts and filing. Resolve each distinct lookup key once. Preserve the mapping to image IDs. Require an explicit mapping for collisions. Keep the existing explicit `--disable-photo-filter` choice separate and record it. An outage cannot select it.

| Observation | Action |
| --- | --- |
| First page | POST `/api/photos/by-filenames/persons` in pages of at most 500. Use `verify` or explicit `--refresh-people-index` for a new edition. |
| Later pages | Use `snapshot` and first `expectedCorpusSha256`. Require v1 schema, a 64-character lowercase hex digest and identical generation. Reject missing, extra, reordered, duplicate or malformed rows. |
| Exact or unique alias | Require matching filename, nonblank resolution and an array of nonblank strings. Sanitize placeholders and deduplicate per image. Preserve status, resolved name and original evidence. Record verified empty or tagged. |
| Missing, ambiguous, invalid or unsupported endpoint | Hold before spending. Surface all affected rows in one private report. Resolve against corrected exports or an explicit, recorded operator policy. Never infer an empty match. |
| Transport failure, 429 or transient server error | Discard partial work. Show waiting state. Retry read-only verification with exponential backoff, jitter and a 60-second cap, respecting longer server delays. Allow graceful interruption. |
| 409 on pinned read | Abandon all staged pages and start verification again with backoff. Never append a new generation to an old one. |

Treat absent sources as unavailable. Show the reason and next check. Issue no individual lookup fallback or paid request until coverage is complete. Keep Apple Photos freshness unknown without separate evidence.

## PS2 · Restart and later rounds

Write a new versioned, owner-only snapshot outside watched inputs and Git. Bind ordered manifest, per-photo identity, corpus, schema, name policy, resolution rows and snapshot digest to a durable run record. Validate, flush and atomically publish under a single writer lock. Ignore incomplete writes. Verify pins on restart. Hold changed evidence. A later level can reorder a verified subset by ID without another lookup.

Use the existing roster function on distinct photographs per group. Preserve explicit names and configured normalization. Freeze the ordered group, roster, context and prompt digests, model, effort and exact request identity before sending. Journal claims before transmission. Reuse validated receipts. An uncertain claim requires reconciliation. Metadata retries cannot authorize another paid request.

## PS3 · Operations and release

Bound preparation by memory and queue depth. Once the snapshot is ready, overlap preprocessing, provider work, validation and filing. Report stage wait times, queue depth, active requests, completed versus filed photos, provider cache reads and estimated spend. Redact identifying data. Test narrow terminals and keep original filing, archive and stopping safeguards.

For a legacy run, compare saved request labels and rosters against evidence for the relevant edition. Mark unknown historical coverage explicitly. Flag the entire affected group and trace later dependent selections. Preserve earlier decisions. Keep this review separate from interrupted requests. Require separate approval for any paid reconsideration.

Run the [operator checks](../../skills/verify-people-snapshot/SKILL.md). Before activation test the real CLI with a fake provider, 64 workers and 170,000 synthetic items. Require 340 calls for a clean acquisition, no per-file reads, no sends during outages, identical inputs after restart, no repeated billing and exactly one disposition per item. Verify no Photo Filter reads in later levels. Test crashes before and after publication, dispatch and filing. Report throughput against an equally tagged baseline.
