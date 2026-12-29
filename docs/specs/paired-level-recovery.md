---
id: photo-select-paired-level-recovery
title: Test automatic recovery at the end of a paired level
kind: method
status: draft
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-29
canonical_path: docs/specs/paired-level-recovery.md
relations: [{type: related_to, target: photo-select-rfc-0029, href: ../rfcs/0029-paired-level-recovery.md, context: Read the proposal before reviewing a migration.}, {type: uses_method, target: photo-select-paired-recovery, href: paired-recovery.md, context: Preserve reader authority and cumulative retry limits.}, {type: uses_method, target: photo-select-paired-finder, href: paired-finder.md, context: Verify archive coverage and file placement.}, {type: uses_source, target: source.pair-level-recovery-tests, href: "https://github.com/openhouse/photo-select/blob/feature/open-weights/tests/pairLevelRecovery.test.js", context: Exercise the proposed contract offline.}, {type: uses_source, target: source.luna-meta-rules, href: "https://github.com/openhouse/photo-select/blob/feature/open-weights/src/core/pairedPlan.js", context: Check ballot joins and budget admission.}, {type: uses_source, target: source.luna-meta-v2-queues, href: "https://github.com/openhouse/photo-select/blob/feature/open-weights/src/pair/queues.js", context: Trace waiting and eligible work.}, {type: uses_source, target: source.luna-meta-runner, href: "https://github.com/openhouse/photo-select/blob/feature/open-weights/src/pair/runner.js", context: Compare the current level gate.}, {type: uses_source, target: source.luna-meta-journal, href: "https://github.com/openhouse/photo-select/blob/feature/open-weights/src/pair/journal.js", context: Follow attempt reservations.}, {type: uses_source, target: source.luna-meta-v2-ownership, href: "https://github.com/openhouse/photo-select/blob/feature/open-weights/src/pair/ownership.js", context: Check billing evidence.}, {type: uses_source, target: source.luna-meta-skill, href: "https://github.com/openhouse/photo-select/blob/feature/open-weights/skills/verify-luna-meta/SKILL.md", context: Review rollout checks.}]
---

# Test automatic recovery at the end of a paired level

[RFC 0029](../rfcs/0029-paired-level-recovery.md) proposes an opt-in mode. Today the [existing recovery rules](paired-recovery.md) and settlement gates remain in force. The executable examples model a decision after evidence checks. They confer no permission to send, settle, release or move files.

## Decide what can run

Take the writer lock and replay journal, frozen plan, receipts and any approved upgrade before assigning work. At startup, receipt, timer expiry and drain, recompute eligibility. Track a reason, next eligible time, attempt number, reservation and designated successor per group and reader. Run other eligible work first. A timer survives restart. Sleep until the earliest wake without spinning. If no safe progress is possible, checkpoint specific holds and exit visibly. A hold is never a vote.

| Evidence | Permitted transition |
| --- | --- |
| Valid stored decision | Replay before any new call. Deduplicate by attempt and digest. |
| Retryable upstream failure, missing reply or eligible malformed output | Require explicit lifetime authority for that class, including possible duplicate charges. Respect provider cooldown, retry quota, repair quota and all budgets. Bind the replacement to its predecessor before dispatch. |
| Account or funding restriction, unexplained refusal, exhausted quota | Pause affected sends. Resume only on verified clearance and remaining authority. Never hide a refusal behind a timer. |
| Unknown dispatch after crash | Reconcile first. Never resend on restart alone. Recheck late receipts under lock immediately before sending. After dispatch preserve both attempts and charge exposure. Hold conflicting successful branches. |
| Bad provenance, genuine foreign identity, incomplete archive or ambiguous match | Preserve evidence and report the exact failed check. Require review. |

The auto mode grants no paid calls by itself. Honor the pinned cumulative `--retry-limit` across readers and levels. One routine replacement per group and reader at most. A prior parse repair or replacement disqualifies another automatic send. Preserve the 30-second minimum for interrupted intents and longer provider delays. Preserve provider, account, transfer terms, roster, ordered inputs, peer receipt and prompt version. The one new retry class is a first legacy label discrepancy that passes all single-attempt and inventory checks below. A repeat can corroborate it. A previously spent grant cannot be reused.

## Recover one label

New plans bind an ordered alias map to group, level, role, policy, request and roster hashes before submission. Validate unique keys, schema, enum, exact alias set and request binding before translating back to original identities. A reordered response is valid. Position alone proves nothing. Never guess an alias, change an old request or rewrite dialogue.

For a legacy group require two separate completed metered attempts in a direct authorized replacement chain. Verify envelopes, account, reader, ordered image hashes, prompt, people, crew, level and raw reply digests. Require strict JSON with unique keys, valid decisions and exactly one unexpected label displacing one expected name on each otherwise complete ballot. Both must have the same discrepancy, slot and vote. Only these transformations qualify.

- Restore a single missing `_<11 decimal digits>_o` token, with every other character unchanged, including any trailing disambiguator.
- Restore up to three substituted digits confined to the six fractional digits of the capture timestamp. Require identical date, second and camera filename.

Reject an exact inventory hit for the unexpected name. Check the whole admitted inventory, including additions, for every possible reverse match. Require exactly one group target and only one distinct verified byte digest across inventory candidates. Identical files outside the group keep separate IDs and votes. Recheck before sealing. Any conflict invalidates the preview. Never rely on proximity or nine votes by elimination.

Persist append-only proof of both attempts, policy version, before/after label, mapping, inventory digest and designated successor. Revalidate the entire successor and its proof on replay. Preserve the original ballots. The designated successor controls all rows regardless of arrival order. No per-row mixing. Keep private labels and receipts off the public graph.

## Prove the boundary

- One durable reservation per attempt. Count metered charges, unresolved maximums and unsent commitments once per reader and in total. Count replacement and repair requests across levels and restarts. Reject unknown rates, overflows or insufficient room for the next authorized dispatch at cold prices.
- Only terminal superseded attempts with a verified successor, no live sender and a bounded reservation may remain unpriced. Emit a versioned level receipt listing their IDs, bounds and ledger digest. Do not populate a settled cost from an estimate. Keep the old receipt format readable and reject downgrade of an open ledger.
- Append settlement once using the [ownership evidence](../../src/pair/ownership.js). Update the reported actual price. Preserve historical receipts and the original debit for live admission. Stop on mismatched evidence or an overrun. No new authorization. Block final account closure until reconciled.
- Prove the paired union, backups, exact destination membership and zero loose sources under lock. Reopen intake for additions before seal. Journal the seal and child identity idempotently. A crash after sealing resumes the same child. Back up that child's inputs before dispatch. Preserve target, round and recursion policies.

## Release checks

Run `npm run evals:level-recovery` for synthetic examples and `npm run evals:paired-recovery` for installed behavior. Before rollout exercise the real parser, journal, timer, CLI and disposable Finder tree with fake providers. Kill at reservation, send, receipt, rename, seal and child creation. Require the same bins and cumulative exposure after replay, zero unauthorized sends and no duplicate child or file. Include late additions, 1,199 outstanding bounded attempts, exhausted caps and settlement after rollover. Preview migrations under lock and record the approved policy digest. No live trials are part of this proposal.
