# Luna Max and Meta Xhigh · paired selection contract

[RFC 0024](../rfcs/0024-luna-meta.md) · [Review guide](../../skills/verify-luna-meta/SKILL.md) · [Offline examples](../../evals/test_luna_meta_study.py)

**Installed v1.** See the separate [installed v2 handoff and scheduling requirements](luna-meta-v2.md). This contract applies to plans created without a policy file. Offline acceptance covers the local CLI, real request builders and injected provider replies. Live transport acceptance, workload economics and blind editorial validation remain open. No existing selection opts in by upgrading.

## Operating the command

Use Node 20 or later, the installed checkout and absolute paths. The wrapper preserves your working directory for arguments and loads the checkout’s environment. Read `pair --help` for flags. Only a paid command needs credentials. Audit and preview make no outbound requests.

```sh
./photo-select-here.sh pair audit --dir "$SOURCE" --level 1
```

An audit checks for a closed Luna handoff. A candidate needs full verification at plan time. A hold on reuse can coexist with the option of a fresh replay once the source closes. Select one basis.

| Intended comparison | Plan flags | What carries over |
| --- | --- | --- |
| All photographs, exact Luna receipts | `--level 1 --basis adopt-luna` | Complete compatible groups only. Optionally use `--luna-proof /absolute/path/level-001/luna.json`. |
| All photographs, two new readings | `--level 1 --basis fresh` | The complete verified archive, including earlier asides. A plain folder also works. |
| Only survivors of the first level | `--level 2 --basis fresh` | Verified first-level keeps. The preview reports earlier exclusions. |

Use the project root as `--dir` for all three. A running selection owns the source. An ordinary recursive job can immediately enter the next level. For a planned handoff arrange a graceful stop, let outstanding work drain, then resume the same single-model command with `--no-recurse` while the first level still has work. Check its final drain and any holds. Do not launch a second writer. A legacy queue with mixed efforts, incomplete order, settlements, a different request schema or different prompt bytes cannot substitute for matched Max replies.

The following template performs local planning only. Supply a new private workspace outside the source and Git. Set the two account labels to identify the intended accounts. Use the approved ceilings for the full run. Omitting ceilings or labels produces a preview-only workspace. Choose a new workspace to bind different terms.

```sh
./photo-select-here.sh pair plan --dir "$SOURCE" --workspace "$PAIR" \
  --level 1 --basis fresh --context "$CONTEXT" --curators "$CURATORS" \
  --luna-account "$OPENAI_LABEL" --meta-account "$META_LABEL" \
  --budget-usd "$BASE_USD_LIMIT" --request-limit "$REQUEST_LIMIT" \
  --luna-workers 4 --meta-workers 2 --rounds 12
```

The default limits are four simultaneous Luna requests and two Meta requests, with at most twelve levels. Use `--no-recurse` for one level or `--target-level-size N` for the incoming-size rule. Optional `--luna-budget-usd`, `--meta-budget-usd`, `--luna-request-limit` and `--meta-request-limit` constrain each reader within the total. Without those flags the same total ceiling also bounds each reader. All reserved requests count, including one possible repair per reader. At the pinned rates, one fresh group initially reserves four slots and $0.518102. The bound uses the largest reviewed input and output, even for short tails. Actual valid usage frees unused reserves. This is a base cost limit at pinned rates, excluding taxes and external charges.

The standard prompt and pinned people snapshot apply. Supply `--people-file` for an existing private snapshot on plain inputs and `--people-policy` for its original label policy. Explicit `--no-people` is available only without a conflicting pin. An untagged photograph differs from a missing lookup. Use `--seed` to choose another deterministic order for a fresh plan.

### Paid operation

Before approving, review the private plan, intended account labels, roster, first-level totals, stopping conditions, data transfers and [editorial criterion](../rfcs/0020-multiround-selection.md). Set `OPENAI_API_KEY` and `META_API_KEY` privately. The first invocation binds credential fingerprints. Read-only commands never prove billing availability. Use this template only after the photographer approves the exact plan. The acceptance flags cover private context, photos, tags, curators, provider retention, cold charges and one malformed-answer repair. The explicit editorial flag records the operator’s confirmation. Automated tests cannot supply it.

```sh
./photo-select-here.sh pair run --workspace "$PAIR" --approve "$PLAN_DIGEST" \
  --accept-private-inputs --accept-retention --allow-cold --allow-repair \
  --confirm-editorial-review
```

Inspect `pair status --workspace "$PAIR"` locally. To continue use `pair resume` with the same workspace, digest and acceptance flags. A single `--replace ATTEMPT` on resume explicitly permits another potentially billable request for the exact held attempt, within all caps. Omit that flag to keep outstanding work held. A budget or round limit cannot be enlarged on resume. Resolve a hold before authorizing a new purchase. Never clear the journal or recreate a plan to force replay.

Private files include `plan.json`, the append-only `events.ndjson`, `tip.json` and per-level `order.json`, `replies/`, `votes/`, `luna.json` and `seal.json`. The last file partitions IDs into keep and aside arrays. Join IDs to the plan inventory for original paths. Votes carry receipt hashes to the corresponding replies, including both discussions. This implementation uses manifests and reads original images in place. It creates no duplicate photo folders.

Status distinguishes the current level from cumulative spend. A missing local reply keeps its full reservation. A stale started marker can survive a crash. Resume verifies local evidence under lock. An HTTP failure, duplicate identity, malformed second answer, invalid vote or unknown charge is never an aside. Stop admission on billing errors or a failed Flex cache check. Meta direct permits explicit cold pricing. Long Flex prefixes require at least 95% write or read coverage for the seed and 95% read coverage thereafter. Short ineligible inputs need cold approval too.

## Acceptance requirements

## 1. Plan locally

- Route `pair plan|run|status|resume` explicitly through the CLI and launcher. Require a private workspace outside the input tree. Reject overlapping paths, aliases, concurrent writers and active source runs. Limit v1 to plain triage. Reject tool-assisted, field-note generation and bulk retry modes. Leave ordinary provider dispatch and study isolation intact.
- Preview locally without credentials or provider calls. Report input, reusable, new and held counts by group and photo, independent request counts and conservative costs by provider, total, assumptions and stop conditions. Separate sunk spend from new spend.
- Pin the archive inventory, stable source IDs and byte hashes, level, mode, group order, prepared byte hashes, context edition, prompt, people edition, per-photo tags, exact roster, model, effort, transport, output limits, price versions and consent scope. Bind approval to this digest and a policy containing the shuffle algorithm and seed, base roster, identity rules, destinations, recursion, target, round limit and request and spending caps. Each later plan must derive from the previous seal and approved policy or pause for new approval. Reject drift at resume and before dispatch.
- For fresh work, shuffle deterministically once per level. Partition into tens with one possible short tail. Reject ambiguous filename mappings. Different source IDs with identical bytes stay distinct. Run `finalizeCurators` once per group using the normal two-distinct-photo and placeholder rules. Keep changes to names for the next approved edition.

## 2. Adopt a closed level

- Require a verified read-only level archive, exact coverage including filed asides, original ordered groups and private per-group evidence. A remaining queue, filenames, current folder or keep directory alone cannot prove coverage.
- Validate every Luna receipt against that group's full contract including Max effort, actual Flex route, prompt and image bytes, frozen roster, response, minutes and decisions. Reuse only complete matching groups. Reassemble Meta inputs from the original group. Reject incompatible efforts, regrouped rescues, duplicate membership, unresolved charges and incomplete evidence. Fail closed before spending on an unprovable plan.
- A fresh replay needs separate approval and a new workspace. Pairing from sealed survivors at a later level must disclose the excluded asides. Never relabel it as a full first pass.

## 3. Dispatch and reconcile

- Keep OpenAI's Flex cache gates even for small queues. Promote the reviewed Meta direct transport through a dedicated paired adapter with capability, context, schema and rate checks. Match logical prompts and images across wire formats. Save separate request hashes. Withhold peer results, prior judgments and reference votes.
- Require account, transfer and retention approval for each destination including private context and tags. Keep credentials, text, photos, names and receipts out of Git and routine status output. Use independent concurrency limits and cache accounting. Explicitly approve cold pricing where needed.
- Under one writer lock, atomically reserve worst-case outstanding costs and request counts for all new roles against per-provider and combined caps before dispatch. Include any permitted parse repair. Persist intent first. Count unresolved reservations across restarts. Pause on insufficient headroom, unknown prices, billing failure or cache-policy breach. No automatic paid transport retry or provider substitution.
- Retain the existing [provenance and output rules](../../AGENTS.md), including filename and model hashes. Journal replies independently by plan, level, group, role and attempt. Validate the existing JSON contract and roster, one reasoned vote per expected filename and no extras. A parse failure alone permits the required single preauthorized repair for that role. Record `retry_recovered` on success. Emit the required `repair_suggestion` on a second parse failure. Hold any unverified outcome. Drain on interrupt. Reconcile uncertain dispatches from saved evidence or obtain explicit replacement approval.

## 4. Join, file and advance

- Only join two valid receipts. Either keep advances, two asides exclude. Record both, Luna only, Meta only or neither by source ID in a separate sidecar linking both receipts. Preserve the original minutes and reasons unchanged. An incomplete group files nothing.
- Commit the joint journal before exposing outputs. Resume missing steps idempotently after every crash boundary. Verify conflicts and materialized files against archive hashes. Prefer immutable manifests. Optional working copies use verified clones or copies, never hard links. Never move originals or overwrite a single-model tree.
- Seal only with disjoint outputs whose union equals every input ID exactly once and no outstanding work. Feed sealed counts to [evaluateLevelOutcome](../../src/core/evaluateLevelOutcome.js). Stop on empty input, no recursion, all aside, or incoming count at or below the target. Continue mixed levels. Stop on all keeps unless above an explicit target. Bound repeated levels by approved round and spending limits. Report a limit as a pause.
- Derive the next level once from joint keeps only. Both roles judge fresh groups. No implicit switch to Sol or Astra. Cancellation leaves the prior sealed level readable.

## Release evidence

Run `npm run evals:pair` for the [paired workflow](../../tests/pairWorkflow.test.js), [input](../../tests/pairInputs.test.js), [wire](../../tests/pairWire.test.js), [handoff](../../tests/pairAdopt.test.js), [journal](../../tests/pairJournal.test.js) and [group](../../tests/pairedPlan.test.js) tests plus the saved comparison. Use `npm run hillclimb` for the wider suite.

Exercise the actual CLI with fake providers, reversed replies, short tails, missing tags, conflicting filenames, duplicate deliveries, timeouts, cache misses, exhausted caps and process death around each write. Verify no duplicate sends, original mutations or partial descent. Compare against the offline examples and rerun single-model regressions. Require a separate decision on [blinded editorial evidence](multiround-study.md) and confirmation on untouched groups for the actual schedule before enabling production use.
