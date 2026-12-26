---
name: verify-openai-batch
description: Check a local Photo Select openai-batch model upgrade, estimate shared-context cost, and reconcile interrupted rolling Flex or queued Responses jobs.
---

# Verify a local OpenAI Batch run

Start from the selected checkout. Run the exact launcher with `--print-checkout`
and confirm which source tree handles this invocation. Preserve the actual
directory, context, model, effort, ordered names, workers and heap option.

1. Read [RFC 0016](../../docs/rfcs/0016-openai-model-upgrade.md) and the
   [specification](../../docs/specs/openai-model-upgrade.md). Verify the current
   model card, service eligibility and prices before adding a profile. A model's
   presence in an account cannot establish its tier or image capabilities.
2. Append `--preflight` to the local command. Inspect the final JSON line. Check
   the image count, first-level requests, prefix size, useful output and actual
   transport plan. Quote prefix-only costs separately from images, ordinary
   text, reasoning, replies, retries and subsequent levels. Never launch paid
   curation as a side effect of verification.
3. For an upgrade, first demonstrate a failing behavior on synthetic input.
   Run `npm run evals:openai-upgrade`, then `npm run hillclimb`. Use the local
   checkout through the same script. The separate prompt-cache pilot scripts
   can incur real costs.
4. If interrupted, verify the active process and inspect the level’s private
   `.batch` directory. Match the frozen order, claims, job IDs, results and
   ledger. A known job can be retrieved with unchanged inputs. Leave an
   uncertain create or partial move held for reconciliation. Never delete a
   claim to force progress or retry on a more expensive tier.
5. For a cache hold, inspect each result's `response.body.usage` and match it
   by custom ID. Compare the rendered prefix and request settings locally.
   Check `cache_result` and `cache_diagnostic` in `jobs.ndjson`. The label
   `rewrite` means billed write and failed reuse. Preserve the level's
   `rewrite-v1-*` records along with the original claims, including any
   `.check` binding. Never remove one to reset the allowance.
6. A validated warm read followed by an equal short-lived write may keep both
   decisions. A next requested group goes alone. Never buy a dummy request.
   Require a verified read on that recheck before advancing. A hard miss,
   conflicting claim or missing evidence needs reconciliation. Rehearse the
   two-row ending, interrupted recheck, stale read, partial move and repeated
   miss offline. Run `npm run evals:people-index` when checking tag behavior.
7. Report simulated coverage, real billing and human editorial review separately.
   Keep names, images, briefs, keys and request bodies out of public evidence.

For an explicitly chosen local Sol trial, include `--sol-paired-probe` in
preflight. Report `seedAndPairWrites` as a prefix-only risk estimate. Check
both `paired_probe` rows and distinct response IDs in one job. A single
miss holds the next job. Preserve both original claims across recovery.
Use `npm run evals:openai-upgrade` to check paired failure, partial replay,
stale evidence, individual usage and the default singleton path offline.

## Rolling Flex

Read [RFC 0021](../../docs/rfcs/0021-rolling-flex.md). Keep a single writer.
Check Flex ticket start and end times against the filed decisions. A completed
ledger row records concurrency at completion. Reconstruct peak overlap from
timestamps. Count reused receipts separately. Preserve the frozen order,
claims, tickets and results together. Before switching an older run, reconcile
any outstanding requests against the source photos. A hold requires inspection.
Never delete a pending claim or restart an active process to test throughput.

To resume a stopped rolling run, repeat the original selection command.
Preserve the level's `.batch/prior-hold-v1.json` if present. This private
list belongs to that saved queue. Count earlier holds, interrupted groups and
remaining photos separately. Confirm the held groups have no new submissions.
A pause with exit 75 identifies outstanding holds or an active writer in the
message. Check receipts before doing anything with those groups. Repeating
archive preparation cannot resolve a missing provider outcome.


Resize the terminal during a mock run. Check that the bars collapse to one
line, expand when there is room, and stop drawing on idle or redirected output.
During rolling Flex use Ctrl+C once, then wait for the prompt. A second Ctrl+C
forces exit and may leave uncertain work. In an offline rehearsal, interrupt a
seed, a probe and a reader separately. For interruptions with no recorded outcome, require an intact group and its exact request. Check fresh cache verification
and zero resubmissions of held photos after each restart.

For a reviewed Flex recovery, join actual request IDs, ticketed responses,
verified filenames, roster, effort, prior holds and archive identities. Poll
existing Batch jobs first. Separate new spending from read-only retrieval.
Do not repeat an uncertain submission without scoped authorization.

Use `node scripts/settle-flex.mjs PACKET SHA256` after the original writer
has drained. Pin the independently reviewed packet digest. Compare the count
with the held set before repeating with `--apply`. This command makes no API
calls. Keep the same packet for an interruption during filing. Verify the
completion record, then resume with the same launch command. Stop on drift,
an incomplete review or a new hold. Never edit the prior hold to bypass it.

### Diagnose throughput before changing workers

Run `npm run performance:flex -- "/path/to/selection/_level-001" --minutes 60`. Compare the same settings over a longer window. Read `completedIntervals.peakOverlap` and `medianGapSeconds` alongside the completion samples. The diagnostic sees only completed tickets. An apparent gap may include outstanding work. Use the live queue and metadata stage to distinguish preparation from provider pacing.

Compare `placementProxy` against filing evidence before later moves. Compare verified, unknown and failed reader counts separately. Old tickets can show a positive cached token count without enough evidence to verify prefix reuse. Resolve gaps before tuning. Leave the active job in control.


### A later Flex reader fails

1. Confirm the original Terminal tab, running process, writer lock, frozen
   queue and people snapshot. Distinguish the last filed batch from concurrent
   failures by joining claim digest, request and ledger. Use
   `npm run evals:flex-recovery` for an offline rehearsal.
2. Count sealed claims separately. For a pending primary reader, match one plain
   520 without a ticket or a complete, cache-verified saved response. A 520
   leaves billing unknown. Look for a saved result before considering a paid
   replacement. Obtain specific authority and preserve its spending limit,
   original input digest, exclusive attempt, receipt and raw response.
3. Compare every reviewed vote with the response and the exact ordered group.
   For a [single time correction](../../docs/specs/openai-model-upgrade.md#reader-isolation-and-later-settlements),
   record both spellings and inspect the unique camera suffix. Retain the
   raw dialogue. Leave any uncertain mapping unresolved.
4. Build the version 2 packet locally using the synthetic fixture in
   [the settlement tests](../../tests/rollingFlex.test.js). Bind the level,
   order digest, prior digest or null and each complete group. Keep the
   request digest, raw evidence and any correction or replacement receipt
   private. Check the independently pinned digest with the dry run above.
   Apply once under the lock. For an interrupted review use the same digest.
5. Verify each move and original archive hash. Confirm outstanding holds,
   preserved prior seals and absence of another writer. Resume the original
   command in its tab. Verify the first fresh saved decisions, moves,
   people edition and cache proof. Report any unresolved groups before
   descent. Three consecutive held readers stop admission.
