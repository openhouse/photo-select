---
id: photo-select-rfc-0021
title: Keep a verified Flex queue moving
kind: research-inquiry
status: draft
stage: implemented
implementation: Offline checks only. Production acceptance pending.
rfc: "0021"
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-23
canonical_path: docs/rfcs/0021-rolling-flex.md
summary: Return verified photo groups independently and refill available workers while the prefix stays warm.
decision_owner: Jamie Burkart
relations: [{type: uses_method, target: photo-select-openai-batch, href: ../../wiki/openai-batch.md, context: Check cache and recovery evidence.}]
---

# RFC 0021 · Keep a verified Flex queue moving

## Problem

A busy first wave can break into small groups as workers finish at different
times. A timer closed each group even while the previous one was running.
Groups repeated the seed and probe or fell back to queued Batch. A slow
reader delayed filing for every member of its group.

## Decision

Run one rolling queue per eligible level. Keep the existing command. Allow
each verified result to return independently. Use actual requested work to
establish the prefix. After the probe, admit another reader whenever the
adaptive limit permits. Retain the concurrency ceiling and per-key pacing.
Keep prompt bytes, curator rules, image groups, effort and schema unchanged.
Use an in-memory count for interim ETAs and a disk scan at level completion.

Each new request has an exclusive local claim. Replay a matching result
without sending or counting it twice. Only fresh service evidence can open
the window. A primary reader with an isolated plain HTTP 520 or verified but invalid
decisions leaves its entire group on hold. Stop admission on three
consecutive reader holds or immediately for other uncertain deliveries.
Follow the [reader isolation and later settlement rules](../specs/openai-model-upgrade.md#reader-isolation-and-later-settlements).
On a subsequent launch, isolate only complete interrupted seed, probe or reader groups with
verified request records. Keep every claim and start fresh cache checks for new work. A later failure
does not undo independently accepted decisions. Rollback requires draining
active calls and checking outstanding claims before changing versions.

During selection, resizing the terminal changes only the progress display.
The first Ctrl+C closes admission and waits for active replies to be filed.
A forced exit may leave another group without a known outcome.

## Acceptance

Read the [specification](../specs/openai-model-upgrade.md#rolling-flex) and
[operator steps](../../skills/verify-openai-batch/SKILL.md#rolling-flex).
Compare matched groups at identical settings. Report filed photos per hour,
request overlap, elapsed time from completion to filing, prefix read share,
cost per photo and invalid or duplicate decisions. Include failed groups.
A timing replay only tests scheduling under fixed service times. Check
billing, availability and editorial quality separately in a supervised pilot.
