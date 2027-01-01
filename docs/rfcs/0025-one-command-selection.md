---
id: photo-select-rfc-0025
title: Start or resume paired selection from one command
kind: research-inquiry
status: draft
stage: implemented
rfc: "0025"
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-25
canonical_path: docs/rfcs/0025-one-command-selection.md
relations: [{type: uses_method, target: photo-select-paired-command, href: ../specs/paired-command.md, context: Verify startup and resume.}, {type: related_to, target: photo-select-rfc-0024, href: 0024-luna-meta.md, context: Preserve existing approvals.}]
---

# RFC 0025 · Start or resume a paired selection from the usual command

Implemented in the Photo Select CLI · 25 December 2026

Read the [command and defaults](../specs/paired-command.md).

## One directory, one command

A photographer should be able to return to a project with the same command,
read the two conversations and know how far the current level has progressed.
The project owns its progress, roster, costs and approval history. A terminal
tab is just a way to see and control it.

```sh
./photo-select-here.sh --dir "$PHOTOS" \
  --model gpt-6-luna --reasoning-effort max \
  --second-model muse-ember-1.1 --second-reasoning-effort xhigh \
  --selection union --workers 64 --schedule auto --budget-usd 1500 \
  --curators "$CURATORS" --context "$CONTEXT" --verbose
```

## Compatibility

- Keep ordinary single-model commands, explicit provider flags and the
  existing study and pair subcommands. Route the second-model options before
  any single-provider work. Fail on stray, duplicate or incompatible options.
- Support the validated Luna Max Flex and Meta Xhigh direct profile, union
  selection and a shared worker pool. Use the existing RFC 0024 scheduler,
  transport, verification, ledger and publication code. Preserve the runtime
  digest of approved projects. Never quietly substitute another profile.
- With --verbose in Terminal, stream each newly committed discussion with
  model, effort, extra curators, decisions, progress, ETA and cost estimates
  when available. Keep machine output usable under redirection.

## Resolve before acting

1. Resolve the canonical source directory. Compute a private, deterministic
   location outside the photo tree and version control. An existing project
   can be located explicitly with --workspace. Remember only a validated
   binding. Check the plan digest, source, ownership and journal on reuse.
   Block a second writer. A missing or conflicting binding, stale config,
   previous single-model work or uncertain paid request requires attention.
2. Compare the command with the saved plan including ordered curators,
   context bytes, people settings, scheduler, concurrency and total cap.
   Reuse the original limits, reservations and recorded approvals. Never
   reset funds on restart, approve a replacement, or invent a review.
3. For a fresh directory, freeze people tags privately through Photo Filter
   unless explicitly disabled or provided as a snapshot. Prepare a v2 plan
   with private policy and bounded pilot. Use takeover, pilot, editorial
   review, approval and launch in that order. Ask before sending private
   inputs or incurring pilot and production costs. Show a concrete next step
   if a human decision is missing. A fresh project cannot inherit another
   project's editorial waiver or spending authority.
4. Resume accepted work through the same runner. Leave completed, held or
   active work alone. Keep lower-level commands for investigation and
   recovery. No automatic paid transport retry.
5. --preflight reports the route and checks existing bindings locally. It
   must never claim a directory, fetch people, send provider data, update
   progress or start another process.

## Evidence required

Exercise single-model compatibility and pair dispatch through the real
launcher. Test fresh discovery, interrupted planning, active ownership,
conflicting inputs, changed budgets, missing decisions, persisted consent,
TTY readback and second invocation. Use synthetic photos and stubbed
transports. Verify the real project only through read-only checks. Never
commit personal paths, contact details, credentials or private records.

See [RFC 0024](0024-luna-meta.md) for the paired selection and recovery rules.
