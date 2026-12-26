# Switching OpenAI models in Photo Select

[RFC 0017](../rfcs/0017-openai-model-portability.md) has an opt-in pilot for local `openai-batch`. The [previous behavior](openai-model-upgrade.md) remains the default until live acceptance.

## Executable baseline

Run `npm run evals:openai-portability` with Node 20. It uses an isolated directory and synthetic input.

- Launch from another directory. Change only the exact model ID across the four profiles. Compare preflight for 30 files, ten per group, nine panelists, xhigh and 64 requested workers. Reject an unknown GPT-6 ID. Inspect the directory for side effects.
- Build Responses bodies with stubbed image loading. Keep one added curator seen twice, ordered filenames, brief, instructions, schema and effort. Check explicit 30-minute boundaries and separate keys.
- Replay [follow-up counts](../../evals/openai-cache-observations.json) against the production read predicate. Reconstruct the full write on zero reads and use synthetic input headroom. Exercise both sides of the 95% threshold. Count a pair only when both receipts qualify. Pending observations have no denominator.

These checks exercise local planning and serialization. They cannot establish current service eligibility, live reuse, spend or photographic quality.

## Pilot and rollout requirements

The pilot supports GPT-6.3 Astra and GPT-6.2 Sol on Batch, and GPT-6.1 Terra and GPT-6 Luna on Flex, including short queues. Each route uses the same planner. Other profiles stay outside the pilot until their prices are verified. Refresh the dated rates within 90 days. This review interval is a local pilot choice.

The base USD limit spans levels in one selection root. The reserve uses the maximum supported input at the long write rate plus maximum output. This deliberately exceeds the typical bill. It excludes taxes, regional and account-specific premiums. The first-level estimate assumes the first group's size and maximum output throughout. It excludes repairs. Recovery uses the recorded charges, including unresolved reservations, before any new admission.

Run `npm run evals:openai-portability` for the two-route simulated provider cases and `npm run evals:openai-upgrade` for interrupted launcher recovery. Live editorial quality, capacity and realized costs remain open.

| Scenario | Expected observation |
| --- | --- |
| Preflight | Same pure planner as dispatch. No API, lookup, upload or moves. Print provisional limits and all eligible routes for the chosen command, including short final groups. Use aggregate fields only. |
| Actual request | Recompute after people lookup. Keep the explicit panel in order and append eligible names from two or more distinct photos. No placeholders. Pin request bytes, panel and profile version for recovery. |
| Unknown, expired or incompatible profile | Hold before submission. Explain the missing capability. Never infer a route from a model name, downgrade effort, remove context or change service on error. |
| Different prefixes or fewer than three eligible groups | Partition by identical prefix and request settings. Use an explicitly permitted, costed small-group path without parallel cache assumptions or hold. |
| Token or cost boundary | Include schema, high-detail images, context, variable text and output. Respect both input and combined limits. If the minimum useful answer cannot fit, hold. Price uncached input, read, write and output separately at the applicable tier and length. |
| Concurrent submissions | Atomically reserve the highest permitted charge for every outstanding request, including maximum output and a full write. Count reasoning within output once. Block one unit over the cap. Reconcile actual usage before releasing reservations. Keep uncertain charges reserved through restart. |
| Cache proof | A seed may read or write. Require billed reads ≥ ceil(0.95 × prefix tokens) on each later row. Validate integer counters, lifetime, identity and returned tier. Treat diagnostics as supporting evidence only. |
| Reader limit | One seed, one probe, two readers, then four. Take the minimum of workers, profile limit, pending groups and affordable requests. Count rows across jobs. Recheck alone when proof reaches 30 minutes. |
| Rewrite or split job | Preserve validated rows, account for every charge and suspend new work on any failed proof. Apply only the [bounded recheck](openai-model-upgrade.md#queued-cache-recovery) once per level and key. A cold write followed by a rewrite holds. |
| Invalid decision | Require JSON, one decision per input filename and the closing question. Permit at most one budgeted format repair on the frozen group. A cache miss never triggers a format repair. |
| Restart | Reattach known jobs and reuse validated results once. Hold ambiguous creates, conflicting digests and partial moves. Version a changed request format and retain existing claims. Save results and notes atomically before moves. |

Rehearse every proposed case on both routes with simulated receipts, including out-of-order rows, interruptions and 429s. Compare plans without submitting. Validate each live route separately under explicit limits using the [operator procedure](../../skills/verify-openai-model-change/SKILL.md).
