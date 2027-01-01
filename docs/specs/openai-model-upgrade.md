# Local OpenAI Batch model upgrades

[RFC 0016](../rfcs/0016-openai-model-upgrade.md) governs this path. The executable
specification is `npm run evals:openai-upgrade`. All fixtures are synthetic.

## Observable behavior

| Case | Required result |
| --- | --- |
| Absolute launcher from another directory | Select the .nvmrc version, preserve heap, directory and exact arguments, run this checkout. |
| Local preflight | Print an aggregate JSON plan. Read the brief and directory entries only. Skip people lookup, archive, moves and API calls. |
| Long context, nine names, xhigh, 20 workers | Keep the complete rendered instructions and image inputs. Reserve 4,096 tokens per high-detail image, account for schema and dynamic text, enforce model limits even with larger environment overrides. |
| GPT-6.3 Astra, 6.2 Astra or 6.2 Sol | Use the Batch API for Responses. Disable automatic create retries and endpoint fallback. Keep a 24h window per job. |
| Luna with `--reasoning-effort max` | Pass `max` unchanged to Responses and record it on the ticket. Use the xhigh token reserve and minimum under the 128,000-token output cap. Never fall back to an endpoint that drops Max. Other models retain their existing effort choices. |
| Reviewed Flex model, compatible cohort | Keep Flex and verify the returned tier. The earlier 5.6 Terra key stays stable. |
| Unknown GPT-6 or later, missing file, invalid effort or unusable budget | Fail before submission. Never truncate or pick another model. |
| Stable prefix | Explicit 30m breakpoint after rendered context. Bind the queued key to model, prefix, schema, verbosity and effort. Keep variable content after the breakpoint. |
| Seed, probe and readers | Allow a write or read on the seed. Verify at least `ceil(0.95 × local prefix tokens)` in billed reads on the probe and readers. Check integral, nonnegative counts against input. Stop on missing proof. The one documented rewrite exception preserves valid work and requires a single recheck before readers. |
| Pause and restart | Preserve randomized image groups. Rejoin the known remote job or reuse local results for the matching request digest. Hold changed inputs, ambiguous creates and partial moves. Reuse does not add paid completion events. |
| Cancelled or expired job | Stop polling on a terminal status. Keep the job ID and any partial output reference for manual reconciliation. |
| Output | Match by custom ID even in reversed outputs. Require complete filename coverage before moving the group. Retain JSONL, usage and tickets privately. |

The preview measures candidate files directly in the named directory before any
exclusions or recursive levels. It uses the first group and base panel. Each real
request is checked after the final panel and image metadata are known. The local
o200k_base count is an estimate. Service tokenization, queue limits, cache lifetime,
availability, output volume and final cost require live evidence.

## Queued cache recovery

### Optional paired Sol check

The default rules below still apply outside this experiment. With
`--sol-paired-probe` on local `openai-batch` and `gpt-6.2-sol`, preflight
shows the prefix cost of a seed and two writes. Reject the option for other
models and routes. The option changes scheduling only.

| Case | Expected result |
| --- | --- |
| Fresh same-level seed and two eligible groups | Bind both requests to the same comparison ID. Keep their original images and separate decisions. Submit one two-row job. |
| Fewer than two groups, request or byte limit, old or undated evidence, recovered work | Check a single requested group. Preserve the ordinary singleton rewrite and recheck rules. |
| Either paired read below 95%, including an equal rewrite | Record both observed usages. Hold before sending more. No paid recheck of this pair. |
| Missing or repeated response ID, invalid decision, changed or partial recovery | Preserve outputs and hold. Rejoin a known complete pair by both request digests. Never retry an uncertain create. |
| Both reads verified | Limit later jobs to two real groups. Keep the 30-minute setting and ordinary per-row checks. |


Use the individual Responses body's `usage.input_tokens_details`. A Batch total,
an envelope count or a diagnostics label cannot stand in for a billed read.
Require safe integer counters within the reported input. When supplied, the
write breakdown must agree with the total and the 30-minute policy. Check
every filename before using a receipt to proceed. Never change the prefix,
people metadata, model, lifetime or service to rescue a miss.

| Receipt sequence | Expected work |
| --- | --- |
| Warm seed read, equal 30-minute rewrite, end of queue | Return both valid results. Record the probe as `verified:false`, `cache_result:rewrite`. No extra job. |
| Same sequence, more requested work | Attempt the next distinct group alone as `recheck`. Its read must cover at least 95% before releasing any readers. |
| Cold seed then rewrite, unequal write, partial read below threshold, missing lifetime breakdown on rewrite, changed settings or two writes in succession | Hold before the next submission. Never resubmit a finished photo group. |
| Recheck acknowledgment lost | Keep the exact claim and reject any replacement group. If only polling failed, rejoin by known job ID. |
| Reader miss in a multi-row job | Record usage for all returned valid rows in that job. Stop later partitions. |
| Long input above 272,000 estimated tokens | After a successful singleton check, admit up to two readers, then up to four per job. Apply byte and request limits to the final wire bytes. A receipt aged 30 minutes triggers a new singleton check. |

A rewrite requires a fully read seed with zero writes, distinct response IDs,
the same returned model and tier, start times less than 30 minutes apart,
zero probe reads, and exactly as many confirmed 30-minute write tokens as the
seed read. A reported diagnostic mismatch disqualifies recovery. Bind the
allowance to the level, cache key, exact paid request and receipt. Preserve it
through restarts. Recheck success permits a fresh probe on restart, never
unverified parallel work. A recheck can cost another write. This protection
bounds requests in flight and provides no absolute spending guarantee.

## Hill climb

1. Run the focused eval with no keys required. Mutate a probe to a single cached
   token, interrupt polling and lose a create acknowledgement. Each must prevent
   duplicate or uncontrolled submissions.
2. Run `npm run hillclimb`. Record any regressions, hosted checks and limitations.
3. Keep paid acceptance separate. On a separately approved small set, compare
   matched image groups with identical prompts, panel, surrogates and metadata.
   Inspect receipts for completed requests and actual cache reuse. Do not claim
   measured savings from synthetic receipts.
4. For editorial review, hide model labels, include quiet scenes and visually
   similar alternatives, and have reviewers distinguish visible details from
   context, identify unsupported claims and assess useful disagreement. Revise
   criteria on calibration cases. Score held-out groups separately. Do not require
   identical selections. No editorial result has been measured for this release.

## Rolling Flex

[RFC 0021](../rfcs/0021-rolling-flex.md) applies to ordinary local runs with a reviewed Flex model, cacheable context, at least three workers and at least three initial groups. Within that level even single replacements stay on Flex. Notebook runs, explicit review retries, capped planning, study and queued providers retain their separate routes.

- Serialize a seed and probe. Scope reuse to level, model, prefix key, schema, verbosity, effort and cache options. Recheck after 30 minutes without fresh evidence. Verify the same 95% minimum on every read.
- Grow within the worker ceiling. Respect reported token and request headroom. On failed proof or a transport failure outside the reader exceptions below, hold new work and preserve independently verified siblings. Disable SDK retries. Give malformed JSON one separately claimed repair.
- Freeze the randomized order. Require exact request and result digests for replay. Hold split groups, changed inputs, unresolved older tickets, uncertain submissions and duplicate result IDs. A recovered receipt cannot warm the queue.
- Run `npm run evals:openai-upgrade` offline. Block one reader and require both file movement and new admissions before releasing it.
- On restart acquire the level writer lock. Read the saved order and any exact
  prior-hold-v1.json from the level's .batch directory. The original Flex
  binding still includes the digest of that file. Keep the original queue.
- An interrupted seed, probe or reader with a matching claim, exact request body and full
  ordered group, without a ticket, status or ledger outcome, can remain in
  place while other groups resume. Never retry it automatically. Interrupted repairs
  and unverifiable interruptions still stop the run. Require fresh cache
  proof for new calls and keep the existing archive checks for every admission.
- On reaching only held photos, pause with exit 75 before descent. A second
  writer exits 75 without admitting work. A hold does not count as a decision.

- During rolling Flex, the first Ctrl+C stops admissions and lets active work
  save before exit 130. A second Ctrl+C forces exit. Preserve genuine errors.
- Terminal progress must fit the current dimensions. Collapse to a single
  summary when all workers cannot fit. Resize without changing concurrency.
  Keep redirected output free of progress frames and write each log once.

### Reconcile held work before resuming

A stopped rolling Flex level with a bound prior hold may accept one reviewed,
digest-pinned recovery packet. Use `scripts/settle-flex.mjs` offline. Every
interrupted claim must still match its complete frozen group and wire input.
The packet must cover the union of prior and interrupted names exactly once.
Keep original effort and response IDs, preserve full minutes and decisions
in the private review, and project only the selected decisions into filing.
A conflict requires an explicit resolution outside the filing operation.

Verify every registered archive and working image, refuse a competing writer,
and write the review before the first move. Replaying a partially filed
packet uses the original move receipts. Publish the completion record last.
Preserve the original requests, claims, hold and queue binding. Only the
exact settled claims can be excluded from later checks. A new interruption
remains a separate hold. Before descending, verify the record and its move
receipts even if the next level has already moved the keepers.

### Reader isolation and later settlements

For ordinary rolling Flex runs, hold an entire primary reader group in place
after a plain HTTP 520 or a saved, verified response with invalid filename
coverage. Preserve the exclusive claim. Never issue a paid retry for either
case. Let independent groups finish. Three consecutive reader holds stop
admission. An accepted reader resets that count. Stop immediately on failed
seed or probe, billing, cache, storage or identity checks. A JSON parse
failure retains its separate, single repair rule.

On restart, require an intact ordered group, its claim and exact wire digest.
Match exactly one Flex reader ledger event. A plain 520 needs no ticket or
status, no response ID and no billing signal. A completed response needs
matching ticket, status, response ID, model, group, tier, usage and prefix
read proof. Conflicts block submission. Exclude verified holds until resolved
and block descent while any remain. Preserve the no-outcome rule above.

After any initial migration closes, allow independently reviewed version 2
packets for whole recorded groups. A level without a migration uses a null
prior digest. Each group binds the wire digest and ordered names. Check the
saved provider body or an explicitly authorized 520 replacement with its
original claim binding, attempt receipt and raw response. Compare minutes,
votes and reasons with the raw evidence. The offline tool cannot buy a reply.

A reviewer may correct one time-of-day transcription only in a recovered
ten-photo reply. Require nine exact names in request order, a valid shared
date, identical fractional seconds and one unique, case-sensitive camera
suffix. Record both names. Never infer an identity across groups or change
the raw reply. An unresolved collision remains held.

Write a private digest-named review before filing and a matching seal after
all moves. Resume an unfinished review only with that exact packet. Recheck
the seal, frozen order, claim digests and move receipts before allowing new
submissions or descent. Retain every earlier settlement. Run
`npm run evals:flex-recovery` offline with synthetic groups, including a
partial move, a second settlement and a changed receipt.

### Rolling Flex performance evidence

Consume the immutable provider order with a cursor. Verify the final short group and preserve any retry tail. Each claimed group must be disjoint until an explicit retry. Avoid moving all remaining entries on every dequeue.

For correctly matched completion tickets, intersect half-open submission intervals with the selected window. Report peak overlap, covered seconds, total clipped request time divided by window length, and gaps between covered spans. No observed intervals yields null. Pending calls may span apparent gaps. Keep completion samples separate from this measure.

Persist the required cache threshold on rolling tickets. Apply the provider verification rule to reader usage and report missing thresholds as unknown. Report current direct placement in keep and aside as a proxy. Duplicates, unpriced calls, missing placements and insufficient cache evidence preclude a recommendation to raise concurrency.
