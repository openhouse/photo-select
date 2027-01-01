---
id: photo-select-rfc-0030
title: Keep paired selection running after a cache miss
kind: research-inquiry
status: draft
stage: implemented
rfc: "0030"
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-30
canonical_path: docs/rfcs/0030-paired-cache-recovery.md
summary: Preserve verified votes, stop new sends on the affected reader and use a bounded sequence of ordinary readings to prove cache reuse again.
relations:
  - {type: related_to, target: photo-select-rfc-0024, href: 0024-luna-meta.md, context: Preserve independent readers and the union of their keeps.}
  - {type: related_to, target: photo-select-rfc-0026, href: 0026-paired-finder.md, context: Preserve physical filing and level closure.}
---

# RFC 0030 · Keep paired selection running after a cache miss

**Implemented · December 30, 2026**

For a new automatic v2 pair, include `--cache-recovery auto` when reviewing the plan. An existing compatible run needs a drained `pair upgrade --cache-recovery auto --dry-run` with the original plan digest, workspace, stopped tip, workers and reviewed release. Check the limits and exposure in the preview, then replace `--dry-run` with `--accept-preview DIGEST`. The reviewed policy persists on resume. Use `pair resume --cache-recovery manual` for a conservative pause on a miss. The allowance remains in the journal.

See the [window state machine](../../src/pair/cacheRecovery.js) and [offline incident replay](../../tests/pairCacheRecovery.test.js).

A curator can give a photograph a sound reading even when the provider charges for the entire sourcebook again. Save the reading. Before sending another wave of photographs, make the provider demonstrate that it can reuse the sourcebook.

## What happened

On December 29, 2026, a Level 2 Luna request for group 189 returned a complete ballot and reported zero reuse. All 196 Luna ballots submitted by the time the queue drained were valid. Meta had finished 216. Photo Select filed 196 groups, recorded a cache pause with no wake time and exited. Twenty groups already had Meta’s vote.

After a manual restart, Luna read group 197 with 0% cache reads and 100% seed coverage. Group 198 reported 100% reuse. Both groups could be filed using the saved Meta votes. The evidence shows that a fresh cache window worked on this occasion. It does not establish why the old one missed.

The [dispatcher](../../src/pair/dispatch.js) already separates ballot validation from cache accounting. A miss closes the [cache window](../../src/core/pairedPlan.js). The [scheduler](../../src/pair/queues.js) can wake from a service cooldown, but a cache pause has no equivalent return path. Raising the worker ceiling cannot reopen that window.

## Decision

Give a full, automatic [paired v2 run](0024-luna-meta.md) a way to replace a failed cache window without restarting the job. Preserve the 95% threshold. Only the affected reader must prove reuse again. Keep the same account, model, effort, transport, sourcebook, photo groups, people tags, curators and editorial rules.

The option is `--cache-recovery auto`. Without it, a measured miss still closes that reader’s window until manual intervention. Record the policy in the reviewed plan. It requires existing cold-price authorization. Neither `--allow-cold`, `--level-recovery auto` nor a retry grant enables it by implication. Single-model runs, pilots, studies, adopted votes and deliberately cold readers retain their existing behavior. In the current pair, Luna uses the cache check. Meta’s cold-price path does not acquire a 95% requirement.

This changes only the response to a measured cache miss in RFC 0027. It preserves service backoff, the limits on running ahead in RFC 0028 and the ballot, billing and [Finder filing](0026-paired-finder.md) rules in RFC 0029.

## Recovery protocol

| Phase | What the scheduler does | Evidence required to advance |
| --- | --- | --- |
| Drain | Immediately stop new sends for that reader. Let outstanding calls finish and save every response. Return unsent work to its original queue with its reservation intact. | No active, preparing or sending work remains on the affected reader. |
| Wait | Publish a wake time. Continue local recovery and eligible work on the other reader within the existing lead, resource and spending limits. | The timer and any longer provider deadline have elapsed. Ownership, inputs, funding and cancellation checks still pass. |
| Seed | Open a fresh window with one permit. Send the next eligible unread group, preferring a group whose peer vote is already saved. | A verified, metered reading with `seedRatio >= 0.95`. A zero read ratio can be legitimate here. |
| Probe | Send one different unread group under the same cache key. Keep every other permit closed. | A verified, metered reading with `cacheRatio >= 0.95`. |
| Resume | Start at one permit and let verified answers restore concurrency under the existing [reader health policy](../../src/core/pairRecovery.js). | A seed alone never increases concurrency. Another miss closes the new window immediately. |

Use the [existing meter](../../src/core/pairWire.js) at full precision. Seed coverage counts cached reads and cache creation. Probe and ordinary reader coverage count only reads. The denominator for Luna is the expected reusable prefix. Never round a failing value up to 95%.

Treat all misses from one draining window as one incident. Store their separate charges. A late success from that window can complete its ballot, but cannot reopen the window or qualify as a new probe. Count a miss once even though both response recording and permit release observe it.

If the last needed vote arrives during a drain or seed, finish the level normally once all existing checks pass. Never manufacture a probe, resend a valid vote or hold a finished level solely to demonstrate reuse. With one unread group left, use it once as the seed. If only held or delayed work remains, report the actual hold or next eligible time. A new level establishes its own cache evidence.

## Bound the cost of recovery

Start with **three automatic attempts to reopen a window per reader per level**. Wait 30 seconds, 2 minutes and 10 minutes respectively after draining. A successful probe does not replenish the level’s allowance. A fourth incident, or failure of the third attempt, leaves that reader on an explicit cache hold if it still has work.

Each attempt permits at most one seed and one probe, in order. Debit the attempt when its first send intent becomes durable. This permits at most six ordinary first readings in recovery mode per reader per level. It grants zero extra readings of completed groups. Calls already in flight can incur additional cold charges beyond those six sends.

- Before either send, check the full uncached upper bound against the reader and project limits in both requests and micro-USD. Honor the normal paired claim and any required repair reserve. Reuse an existing reservation exactly once. Carry all outstanding and uncertain charges forward.
- Never use a retry, repair, replacement, duplicate or synthetic request as the cache test. A failed reading follows the existing recovery policy and consumes its own applicable allowance. It cannot establish cache health. If no first reading can safely test reuse, leave the remaining work visible for review.
- A measurement below threshold ends the current attempt. Count it once, at seed intent. Save a valid ballot even when the measurement fails. For a timeout or throttle, retain the service policy, retry deadlines and accounting for uncertain sends. Require fresh cache proof after service recovery. The later deadline wins.
- Missing or inconsistent usage, a changed source, duplicate response, ownership conflict, billing restriction, insufficient funds or a user pause retains its existing stop behavior. No automatic switch to another model, service tier or unrestricted cold pricing.

## Make the decision survive a restart

The single writer records the policy version, level, reader, cache-key digest, window generation, failed attempt IDs, phase, remaining allowance, wake time and seed/probe bindings in the [journal](../../src/pair/journal.js). Keep names, prompts and raw provider output out of scheduler events.

1. Save the reply first. Bind the measured miss and closed generation to the attempt outcome before another send can enter. Reconstruct a missing transition from durable evidence before reopening any queue.
2. Include recovery phase and generation in the normal reserved send intent. Derive usage from those unique intents. A crash between intent and receipt must not restore an allowance or trigger an automatic duplicate.
3. On resume, reconcile local replies, commitments and deadlines first. Preserve the hold and counters across restarts, worker changes and key rotation within a level. A restart cannot carry forward a live permit. If a recovery seed was sent and its probe cannot be proven, reconcile that work and require a new bounded attempt before reopening. Never infer success from elapsed time.
4. While automatic recovery is eligible, give the scheduler a finite wake time even when both queues are idle. Respect cancellation while sleeping. Keep a healthy peer moving up to its normal lead limit, then wait without polling or claiming more pairs. Do not seal while a required vote is missing.

## Implementation boundaries

- In `dispatch.js`, close admission synchronously on the first measured miss. Associate both the saved outcome and the release of its permit with one window generation. Never clear a closed `CacheWindow` in place.
- In `queues.js`, let `nextCheck()` consider the earliest eligible recovery time across readers. For each reader take the latest applicable deadline. Have `fill()` admit only the bound seed or probe during recovery. A service timer alone cannot clear the cache pause. Pass the next wake through `publish()` and keep `recoverTail()` from declaring the level idle while a timed recovery is pending.
- Recheck the key and window lifetime before the probe. If the key changes, the window expires or the clock moves backwards, discard the proof and use the next remaining attempt. A change to the approved inputs still requires reconciliation.
- Carry the option through the paired shortcut, plan validation, upgrade preview, run, resume and status. Reject incompatible plans before dispatch. Show a dry-run estimate of the maximum cost for the next seed and probe using the approved prices.

## What the photographer sees

Keep the normal discussion, additional curators, decisions and progress visible. Show one line per transition and expose the same state through `pair status`. For this incident, the proposed readout would look like this.

```text
Level 2 · Luna · group 189 saved · cache reuse 0% · draining 7 outstanding calls
Level 2 · Luna · recovery 1 of 3 · next check 15:08:39 ET · Meta can continue
Level 2 · Luna · group 197 saved · seed coverage 100% · checking reuse
Level 2 · Luna · group 198 saved · reuse 100% · resuming gradually
```

Show confirmed cost, pending reservations and the next send’s worst-case exposure separately. Report workers permitted, active and sending. Withhold an ETA until paired filing has a usable rate. At exhaustion, name the affected reader, last measured ratio, remaining groups and exact reason for review. Restarting the same command cannot silently clear a spent recovery allowance.

## Acceptance tests

Use synthetic groups, a fake clock, recorded usage shapes and stubbed transports. The regression fixture must exercise the scheduler, journal replay and physical filing together.

| Scenario | Required result |
| --- | --- |
| 196 Luna votes, 216 Meta votes, one miss at group 189 | Preserve all 412 votes. Read groups 197 and 198 only on Luna. After a passing seed and probe, 198 groups are filed and 18 still have only Meta’s vote. |
| 2,000 shared slots, simultaneous misses and a late success | One drain and one timer. No new affected sends before the single seed. The peer obeys its lead limit. Old results never reopen admission. |
| Seed reads 0% and creates 100%. Probe reads 94.99% or exactly 95% | The seed passes. Only the 95% probe opens normal work in these two cases. An approved cold Meta reading is unaffected. |
| Three failed cycles, a restart between each, or a restart during a probe | Never exceed three attempts or six recovery sends. No duplicate charge reservation. An unproven send stays accounted for. |
| Same key expires, key changes, a throttle overlaps, or both readers wait | No stale proof. Retain the longer service deadline. Wake once when eligible. Control-C drains safely. |
| Last group, one unread group, insufficient budget or incomplete meter | No unnecessary probe, no unfunded send, no false completion. Verified paired decisions reach Finder exactly once. |
| Option omitted, pilot or single-model job | Existing cache, retry and stop behavior remains unchanged. Reject an explicit request for automatic cache recovery on an unsupported plan. |

## Rollout and rollback

Keep recovery opt-in. Test the original cache-stop behavior alongside recovery. Replay the incident offline before any paid trial. Compare correctly filed photos per hour, minutes waiting for a person, measured reuse, actual cost per filed group and duplicate sends. Any duplicated verified reading, incorrect filing or limit breach blocks rollout.

Existing jobs require a stopped, drained writer and a reviewed `pair upgrade` preview binding the current level, journal tip, predecessor receipt, release, policy, working folder and unchanged limits. Accept only that exact preview. A cache hold that exhausted its allowance requires a separate explicit decision. Roll back through a compatible reader that understands the new records and returns to manual cache holds. Preserve every receipt, charge and vote.

**Why this design?** A process restart repeats archive checks and interrupts both readers. Ignoring the miss could expose an entire worker pool to uncached prices. A bounded check on ordinary work lets a brief disruption resolve itself while making sustained failure visible.
