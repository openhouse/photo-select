---
id: photo-select-rfc-0026
title: Run each paired cut from its own Finder folder
kind: research-inquiry
status: draft
stage: implemented
rfc: "0026"
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-25
canonical_path: docs/rfcs/0026-paired-finder.md
relations: [{type: uses_method, target: photo-select-paired-finder, href: ../specs/paired-finder.md, context: Verify the Finder handoff.}]
---

# RFC 0026 · Run each paired cut from its own Finder folder

25 December 2026 · Photo Select · Revision 2 · [Operating specification](../specs/paired-finder.md)

## What the photographer needs to see

Open a project halfway through its first cut. Which photographs still need a decision? Which ones did the readers set aside? Can I recover the whole first cut after the second one has begun?

Revision 1 added a local viewer that copies completed pairs. That answers only the middle question during a run. Give the paired selector a physical working directory and let its contents change as the readers work. Preserve the viewer as a separate tool for earlier plans.

## Decision

Use one private working root beside the original project. Preserve the pinned source, earlier single-reader folders and the private workspace. A new root allows an existing project to enter this workflow without disturbing an older selection. Reconstruct completed work from verified paired decisions. Charge nothing for staging, moving or catching up on those decisions.

Each active directory holds four things.

| Location | Meaning |
| --- | --- |
| Photographs directly in this directory | Still waiting, in flight, held or awaiting filing |
| `_level-NNN/` | An independent archive of every photograph admitted to this level, including later arrivals |
| `_keep/` | Each photograph kept by one or both readers, once |
| `_aside/` | Each photograph set aside by both readers, once |

Archive the incoming photographs before reviewing them. Use independent file identities so that moving or editing one copy cannot change the archive. Preserve the disk reserve. Refuse linked files, unsafe directories, changed bytes and conflicting destinations. Never overwrite someone’s edit.

Keep groups of ten with a smaller last group when necessary. Preserve shared group order, settings, evidence, curators, people-tag rules and budgets across readers. A faster reader may lead. Until both verified decisions cover the same group, leave its photographs in place. Record the joint decision before moving each working file. If the process stops mid-move, reconcile the durable votes and physical locations on restart without a paid retry. One writer owns the moves.

## Late photographs

During a level, add photographs directly to its active directory. Discover new files again before closing the level. Preserve each addition in the same numbered archive. Keep the original requests and group membership intact. Append distinct groups for new photographs. A filename collision or an edit of an earlier photograph requires inspection. When a project has fixed transfer authority, keep additions local pending approval for those exact inputs. Neither adding a photograph nor restarting resets a budget or releases a hold.

## Descend or finish

Before descent, reconcile the archive, the verified votes, the actual files and the remaining direct photographs. A hold, missing vote, unexpected move, unresolved charge or incomplete archive prevents a successful close. An empty queue alone cannot close a level.

- If **every** photograph went to `_keep`, finish with that folder intact.
- If **every** photograph went to `_aside`, finish with an empty keep selection.
- Otherwise, descend into the actual `_keep` folder, preserve its incoming photographs in the next numbered archive and regroup under the same settings. A mixed cut continues regardless of the number of remaining photographs or prior levels. Service and spending limits can still pause the job.

For example, if seven of ten photographs advance and three go aside, all ten remain in `_level-001`. Start the second cut on the seven in `_keep` even though they fit in one group. Once that cut finishes, its seven photographs can always be found together in `_keep/_level-002`.

```text
Show — paired/
  _level-001/       all ten
  _aside/           three
  _keep/            active second cut, only undecided files directly here
    _level-002/     all seven
    _aside/
    _keep/
```

## Rollout and checks

1. Exercise interrupted staging, disagreement, late additions, partial moves, altered files, small mixed cuts and both terminal outcomes on synthetic files. Check that archived copies have distinct identities. Verify restart with the original accounting and no duplicate request.
2. For an existing selection, check the owner, workspace, release, stopped journal and financial limits. Drain the old writer gracefully before switching releases. Bind the new path to that project. Retain prior receipts and all outstanding liabilities.
3. In the same terminal tab verify the resumed writer, its settings, progress and holds. Compare the physical locations to verified decisions. During recovery, leave conflicts in place and stop new dispatch until their integrity can be checked.
4. Retain the old viewer output separately for inspection. The viewer can be stopped independently. Once the working directory is active, pausing or upgrading the job must preserve that directory and its binding.

See [the two-round example](../../wiki/pair-finder.md) and [operator checks](../../skills/verify-paired-finder/SKILL.md).
