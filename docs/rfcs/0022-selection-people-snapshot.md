---
id: photo-select-rfc-0022
kind: research-inquiry
status: draft
stage: proposed
visibility: public-safe
sensitivity: low
canonical_path: docs/rfcs/0022-selection-people-snapshot.md
relations: [{type: uses_method, target: photo-select-people-snapshot, href: ../../wiki/people-snapshot.md, context: Verify the selection before dispatch.}]
---
# RFC 0022 — Preserve people tags throughout a selection

**Proposed · 24 December 2026** · [Photo Filter RFC 0010](https://github.com/openhouse/photo-filter/blob/56a89cbe6b8f15da331ba1a1bfd5b1e4db30290e/rfcs/0010-durable-people-index.md)

## Why

A name on a second photograph can add a voice to the discussion of all
ten. Today a failed lookup can become an empty list. The per-file fallback
can also leave workers waiting after the bulk service recovers.

## Decision

Keep the usual command. With people lookups enabled, verify the entire
selection before the first paid request. Replace [per-level fallback](0010-content-addressed-people-prefetch.md)
with a private snapshot that survives restarts and later rounds.

Request up to 500 filenames at a time. Verify the first page and pin
each remaining page to its corpus digest. Check every row. Require an
exact match or a unique alias to conclude that a photograph has no usable
names. Surface missing, ambiguous or invalid records together for review.

During an outage, wait and reconnect automatically. Discard mixed or
incomplete generations. Publish the complete snapshot atomically and
bind it to the archive manifest. A restart with matching evidence needs
no Photo Filter connection. Refresh creates a new edition.

## Deliberation and recovery

Keep individual tags with their photographs. Add a simulated curator
when a name occurs on two distinct photos in the group. Freeze the
roster for that group. Preserve the prompt, context, model, effort and
selection rules.

Bound the queue of prepared groups. Show metadata waits, ready groups,
active requests and filed decisions separately. Keep provider cache
accounting separate from metadata reuse.

For older runs, compare saved requests with available evidence. Flag
the whole group when tags differ. Preserve earlier decisions and hold
uncertain requests. Review alone never authorizes another paid pass.

## Rollout and proof

Rehearse outages, restarts and 170,000 synthetic photos. Require zero
paid calls before validation, zero later lookups and no duplicate
submissions. Enable only after parity checks. On rollback, pause any
selection whose snapshot the older reader cannot verify.

[Acceptance criteria](../specs/selection-people-snapshot.md) · [Operator guide](../../skills/verify-people-snapshot/SKILL.md) · [Evidence](../../wiki/people-snapshot.md)
