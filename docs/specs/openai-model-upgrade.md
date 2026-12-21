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
| Reviewed Flex model, compatible cohort | Keep Flex and verify the returned tier. The earlier 5.6 Terra key stays stable. |
| Unknown GPT-6 or later, missing file, invalid effort or unusable budget | Fail before submission. Never truncate or pick another model. |
| Stable prefix | Explicit 30m breakpoint after rendered context. Bind the queued key to model, prefix, schema, verbosity and effort. Keep variable content after the breakpoint. |
| Seed, probe and readers | Allow a write or read on the seed. Verify at least `ceil(0.95 × local prefix tokens)` in billed reads on the probe and readers. Check integral, nonnegative counts against input. Stop on missing proof. |
| Pause and restart | Preserve randomized image groups. Rejoin the known remote job or reuse local results for the matching request digest. Hold changed inputs, ambiguous creates and partial moves. Reuse does not add paid completion events. |
| Cancelled or expired job | Stop polling on a terminal status. Keep the job ID and any partial output reference for manual reconciliation. |
| Output | Match by custom ID even in reversed outputs. Require complete filename coverage before moving the group. Retain JSONL, usage and tickets privately. |

The preview measures candidate files directly in the named directory before any
exclusions or recursive levels. It uses the first group and base panel. Each real
request is checked after the final panel and image metadata are known. The local
o200k_base count is an estimate. Service tokenization, queue limits, cache lifetime,
availability, output volume and final cost require live evidence.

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
