# Luna Max and Meta Xhigh · proposed acceptance contract

[RFC 0024](../rfcs/0024-luna-meta.md) · [Review guide](../../skills/verify-luna-meta/SKILL.md) · [Offline examples](../../evals/test_luna_meta_study.py)

Only the replay and synthetic examples run today. Each requirement below needs a future implementation test.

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

Exercise the actual CLI with fake providers, reversed replies, short tails, missing tags, conflicting filenames, duplicate deliveries, timeouts, cache misses, exhausted caps and process death around each write. Verify no duplicate sends, original mutations or partial descent. Compare against the offline examples and rerun single-model regressions. Require a separate decision on [blinded editorial evidence](multiround-study.md) and confirmation on untouched groups for the actual schedule before enabling production use.
