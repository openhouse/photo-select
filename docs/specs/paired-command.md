---
id: photo-select-paired-command
title: Start or resume two readers
kind: method
status: draft
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-29
canonical_path: docs/specs/paired-command.md
relations: [{type: uses_method, target: photo-select-paired-level-recovery, href: paired-level-recovery.md, context: Check automatic recovery before a fresh Finder plan.}, {type: uses_method, target: photo-select-paired-recovery, href: paired-recovery.md, context: Check the run-wide retry allowance.}, {type: uses_method, target: photo-select-paired-finder, href: paired-finder.md, context: Check the two physical stopping conditions.}, {type: related_to, target: photo-select-rfc-0025, href: ../rfcs/0025-one-command-selection.md, context: Check the CLI contract.}, {type: uses_method, target: photo-select-pair-scheduling, href: ../../wiki/pair-scheduling.md, context: Follow the two queues.}]
---

# Start or resume two readers

From the Photo Select checkout, run `nvm use`. Set `PHOTOS` to the original
directory, `CONTEXT` to a local file and `CURATORS` to the names in order,
separated by commas. Omit the entire `--curators` option to use Ingeborg
Gerdes, Alexandra Munroe, Deborah Treisman and Warren Sack. An existing
custom roster still needs to match exactly. Choose a total base USD ceiling
for this project.

```sh
PHOTO_SELECT_MAX_OLD_SPACE_MB=32768 caffeinate -i ./photo-select-here.sh \
  --dir "$PHOTOS" --curators "$CURATORS" --context "$CONTEXT" \
  --model gpt-6-luna --reasoning-effort max \
  --second-model muse-ember-1.1 --second-reasoning-effort xhigh \
  --selection union --workers 64 --schedule auto --budget-usd 1500 \
  --verbose --preflight
```

**Preview first.** Preflight checks the route and any saved binding. It
doesn't inventory a fresh collection, create a plan, query Photo Filter,
test credentials, or send model requests. Remove `--preflight` to act.
The shell uses the caller's directory if you omit `--dir`. Paths with spaces
should stay quoted. Reuse the original source directory at every level.

## Optional automatic recovery

For a fresh paired Finder run, add `--level-recovery auto` to the command
above, including the preflight. Check `workingRoot` before starting. It
defaults to a new sibling directory named after the source with
` — Photo Select` appended. The original directory remains intact.
The shortcut repeats mixed cuts for up to 30 levels under the same caps.

A saved project retains its recovery policy. Adding the option to an
older command cannot upgrade the project. See the [stopped upgrade
procedure](../../skills/verify-luna-meta/SKILL.md#existing-job) for the
supported worker generation. The option itself grants no extra readings.

## What happens on the next invocation

| State | What to expect |
| --- | --- |
| fresh | Freeze names through a local Photo Filter, prepare the inputs and write a private plan. |
| planned | Review the plan and confirm exclusive ownership. |
| pilot | Confirm the bounded pilot before any new transfer. |
| review | Read the pilot, check its cost and supply independent editorial evidence. |
| approved | Confirm the full launch under the existing limits. |
| active | A writer holds the workspace. A second invocation leaves it alone. |
| resume | Continue the authorized run with the existing journal and charges. |
| HOLD | Inspect the reason and use the [recovery procedure](luna-meta-v2.md). |
| complete | No further requests. |

Use a private interactive terminal for new decisions. Leave a prompt blank
to pause. Noninteractive callers pause at a missing decision. A previously
approved launch can resume without another prompt. Use Control-C once and
let the active readers finish saving before restarting.

## Defaults for a fresh project

* Store `OPENAI_API_KEY` and `META_API_KEY` privately. The pair uses Luna Max
  on Flex and Muse Ember 1.1 Xhigh on Meta direct. The optional
  `--provider openai-batch` spelling selects the same Luna route in pair mode.
* Photo Filter defaults to localhost port 3000. An explicit `--people-file`
  uses a verified snapshot. Only `--no-people` disables tags. A missing or
  mismatched lookup holds planning. A restart uses the frozen edition.
* Groups contain up to ten photos. One keep is sufficient to advance.
  Both decisions must verify before a level can close. Set 1–2,000 shared
  workers. The scheduler accepts `auto` (default), `fixed` or `lend`.
  Auto lends unused slots until comparative evidence supports adaptation.
* The pilot uses up to three groups, 12 requests and the smaller of $2 or
  the total ceiling. The full project includes the pilot, one possible
  parse repair per request, up to 140,000 requests, and the chosen cost
  ceiling. The runner holds if it cannot reserve enough for the pilot.
  It requires a GiB of free space, targets a level of ten photos and
  stops after at most 30 levels. A single group runs one level.
* The review prompt accepts a private JSON **file path**. Alternatively
  rerun with `--review FILE`. Use the printed `reviewDigest`, SHA-256 of the
  evidence in `evidenceSha256`, true attestations `blind`, `independent`,
  `untouched`, and measured `reviewed`, `baseline`, `random`, `paired`,
  `extraUsd`. Review at most 50 items. The pair must recover at least one
  more than both controls with at most $5 extra cost. See the
  [review contract](luna-meta-v2.md). The shortcut cannot issue a waiver.

The full run [checks saved decisions locally](paired-recovery.md) before
sending more work. If explicitly approved, add `--retry-limit N` for at
most N additional routine requests across both readers and all levels.
The allowance starts at zero. Use `--preflight` to compare
`requestedRetryLimit` with any saved `retries` before proceeding. Confirm
the allowance at full launch or on the first resume that requests one.
A recorded limit survives restart even if you omit the option.
Both attempts can incur charges. A valid vote with a
dialogue warning can advance. An unresolved vote always blocks closure.
An unpriced attempt also blocks ordinary closure. With [automatic level
recovery](paired-level-recovery.md), a verified replacement can complete
the vote with the entire prior charge still reserved. Compare the pending
count with the provider statement before closing the account.

For [physical cuts in Finder](paired-finder.md), use the working directory
procedure. Its end condition is a complete level with all keeps or all
asides, even when the previous mixed cut contained ten or fewer images.
Continue using the same workspace when you resume.

## Read while it runs

With `--verbose` a private Terminal shows new verified turns and decisions,
the model and effort, additional curators, the fraction of photos with both
decisions, estimated base cost and a queue ETA. The display labels thin or
stale estimates unavailable. Redirected stdout keeps the machine result.
Progress events use stderr. Keep readback and private files out of Git.

## Where it resumes

The user-only directory `~/.local/share/photo-select/pairs-v2/<source digest>/`
contains a locator bound to the plan. Fresh work lives under `pair/` there.
For a v2 job created elsewhere, add `--workspace "$PAIR"` once to point
to its existing workspace. Preflight alone never saves the locator.
Existing plans retain their own limits and checks, including any explicitly
recorded owner decision. The command cannot target a specific replacement or
take over a prior single-model project. Use the [handoff guide](luna-meta-v2.md)
for a migration. Use `./photo-select-here.sh pair status --workspace "$PAIR"`
to inspect a hold.

Single-model commands stay unchanged. Keep the original provider and
model arguments and omit the second reader, selection, paired schedule,
workspace and review options. See [RFC 0025](../rfcs/0025-one-command-selection.md).
