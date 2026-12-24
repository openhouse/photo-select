# Selection snapshot acceptance criteria

Draft for [RFC 0022](../rfcs/0022-selection-people-snapshot.md). Applies to every provider using people metadata. The [CLI](../../src/index.js) now uses a [selection snapshot](../../src/selectionPeople.js). Direct library callers outside that scope retain [per-level prefetch](../../src/peoplePrefetch.js). Production acceptance remains open.

## PS1 · Before dispatch

Freeze the ordered manifest of eligible originals and archive hashes. For transport only, validate basenames, trim and normalize to NFC before comparing echoes. Detect collisions using Photo Filter’s lowercase key without the final extension. Preserve exact original filenames for prompts, receipts and filing. Resolve each distinct lookup key once. Preserve the mapping to image IDs. Hold filename collisions for upstream correction. Keep the existing explicit `--disable-photo-filter` choice separate and record it. An outage cannot select it.

| Observation | Action |
| --- | --- |
| First page | POST `/api/photos/by-filenames/persons` in pages of at most 500. Use `verify` or explicit `--refresh-people-index` for a new edition. |
| Later pages | Use `snapshot` and first `expectedCorpusSha256`. Require v1 schema, a 64-character lowercase hex digest and identical generation. Reject missing, extra, reordered, duplicate or malformed rows. |
| Exact or unique alias | Require matching filename, nonblank resolution and an array of nonblank strings. Sanitize placeholders and deduplicate per image. Preserve status, resolved name and original evidence. Record verified empty or tagged. |
| Missing, ambiguous, invalid or unsupported endpoint | Hold before spending. Surface all affected rows in one private report. Resolve against corrected exports. A label policy cannot resolve a missing photo. Never infer an empty match. |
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

## PS4 · Changes to names

- [RFC 0023](../rfcs/0023-people-review.md) applies to the selection CLI. Store a private, immutable preparation receipt per distinct group input. Include the edition, level, filenames in order, base and final roster, prompt digest, model and effort. Repeat preparation must leave no extra receipt. A provider journal establishes transmission separately.
- The project marker and private current edition must agree. A disabled selection also requires exclusive access. Reject a missing private edition, policy drift, a mode switch, changed archive identities and a forced refresh on a fixed selection. Hold earlier kept items missing from the manifest. Never repair these by guessing.
- Preserve each original tag. Allow reviewed, exact string exclusions and one-step aliases in an owner-only JSON file. Reject aliases that chain, conflict with exclusions or target a placeholder. Count one person at most once per photograph under either identity policy.
- Compare evidence and effective labels separately. Reconstruct the original roster before trusting a proposed change. Record directly affected groups and possible effects in later levels, even where a roster stays unchanged. Count photographs lacking preparation evidence separately. Leave the original pin and all dispositions unchanged. Review cannot send model requests.
- Offline proof uses [CLI fixtures](../../tests/selectionCli.test.js), [policy cases](../../tests/peoplePolicy.test.js), [snapshot checks](../../tests/peopleSnapshot.test.js) and the [pipeline rehearsal](../../evals/people-pipeline.mjs). Synthetic filing checks establish orchestration behavior. Real source parity, filesystem performance and provider latency require separate acceptance.

## PS5 · Recovery and cross-repository acceptance

Record a disabled selection privately and in the project. Losing a project marker cannot change its lookup mode. Recover an enabled marker only from matching evidence on an ordinary restart. Reject force when an existing or pending edition survives. If only group receipts remain, hold for recovery before fetching names.

The [HTTP test](../../evals/people-http.mjs) must cover 501 distinct photos, two album copies of the last asset, NFC transport, an empty list, a reviewed withdrawal and an offline restart. Both editions use pages of 500 and one. The new edition sees the withdrawal. The old edition stays verifiable after stopping the server. The album exports stay byte-identical.
