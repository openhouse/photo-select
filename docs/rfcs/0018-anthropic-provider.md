---
id: photo-select-rfc-0018
title: Compare Claude and other models inside Photo Select
kind: research-inquiry
status: draft
stage: study-evidence
implementation: Native routes and study CLI implemented. Bounded Batch results recorded. Recursive production promotion remains open.
rfc: 0018
visibility: public-safe
sensitivity: low
last_reviewed: 2026-12-23
canonical_path: docs/rfcs/0018-anthropic-provider.md
summary: Add native Anthropic Messages and Message Batches and replay frozen ten-photo groups across providers with comparable costs, decisions and blind review.
decision_owner: Jamie Burkart
review_areas: [photographic judgment, study design, cache behavior, spending limits, source custody, recovery]
relations: [{type: uses_method, target: photo-select-model-comparison, href: ../../wiki/model-comparison.md, context: Check the expanded study.}, {type: related_to, target: photo-select-rfc-0017, href: 0017-openai-model-portability.md, context: Share scheduling policy while preserving provider-specific accounting.}, {type: related_to, target: photo-select-rfc-0014, href: 0014-xiaomi-batch.md, context: Recover asynchronous results by request identity.}, {type: related_to, target: photo-select-rfc-0013, href: 0013-hosted-open-weights.md, context: Preserve the hosted curation contract.}]
---

# RFC 0018 · Compare Claude and other models inside Photo Select

The [offline study kit](../../evals/model-study/README.md) already reproduces the historical comparison and accepts verified local results. Use its Python commands today. See the [operator guide](../specs/anthropic-study.md) for the implemented commands, required operator flags and live validation boundary.

The [December 23 comparison](../../wiki/model-comparison.md) adds measured Batch evidence from private orchestration using the study adapters. It also separates ten complete filename decisions from the quality of a simulated discussion. Analytical review of a dialogue hold never authorizes a move. The [expanded specification](../specs/expanded-model-study.md) defines the shared denominator, sensitivity check and offline replay.

## Decision requested

Add `--provider anthropic` with native Messages and Message Batches. Give Photo Select a `study` command that can import previous results, replay the same photographs across providers, measure cache reuse and cost, and produce the comparison chart and a blind review packet. The photographer should be able to change one setting and see exactly which photographs came back differently.

Start by reproducing the existing 160-photo comparison offline. Then test Claude against the same reference. Keep the study separate from recursive selection. Approving this design authorizes no uploads, spending, changes to a running selection or publication of private material.

## The photographic question

Two settings can recover the same number of reference photographs and disagree about which ones to keep. A setting that keeps everything gets perfect recall. Alongside the price and recall, show the pictures each setting alone would save, the extra pictures a person would review, and what the discussion noticed.

Today the launcher selects photographs. Separate scripts assembled the comparison and reconciled provider receipts. Adding a Claude endpoint alone would leave the most consequential choices in those scripts. Bring the choice of sample, reference, comparison and evidence into Photo Select.

## Operator workflow

These examples describe the workflow. The guide includes the additional account, operator and retention flags for remote work. `photo-select` is the package executable. The existing `./photo-select-here.sh` launcher must accept the same arguments, preserve caller-relative paths and skip its implicit `--dir` for study commands.

```bash
# Offline. Import earlier work and reproduce its chart before adding a model.
photo-select study import --from "$MATCHED_EXPORT" --study "$PRIVATE_STUDY"
photo-select study report --study "$PRIVATE_STUDY" --view matched160

# Offline. Inspect the first four settings and the complete matrix.
photo-select study plan --study "$PRIVATE_STUDY" --preset claude-first --budget-usd "$LIMIT"
photo-select study plan --study "$PRIVATE_STUDY" --preset claude-all --budget-usd "$LIMIT"
```

```bash
# Remote operations. Each requires separate, explicit authority for its payload.
photo-select study count --study "$PRIVATE_STUDY" --plan "$PLAN" --approve-count "$COUNT_DIGEST"
photo-select study run --study "$PRIVATE_STUDY" --plan "$COUNTED_PLAN" --approve "$RUN_DIGEST"
photo-select study resume --study "$PRIVATE_STUDY" --run "$RUN_ID" --collect-only

# Offline. Rebuild from receipts, including holds and partial results.
photo-select study review --study "$PRIVATE_STUDY" --blind
photo-select study report --study "$PRIVATE_STUDY" --view matched160
```

Import accepts a private directory with a versioned manifest or the legacy matched export plus its linked pilot and Stage I inputs. For a fresh study, `study freeze` takes the ordinary directory, context, curators and batch size, a seed or explicit ordered group manifest, and a disjoint private output root. It records a new cohort. It never re-samples an imported cohort.

A plan prints its immutable ID, proposed payload classes, destinations, settings, omissions, request counts, output limits, cost scenarios, remaining authority and next permitted operation. Counting writes a successor plan. A digest binds an approval to reviewed bytes and limits. Possession of the digest alone supplies no authorization. Running requires the operator's recorded approval for that destination and plan. Resume defaults to collection only. Explicit continuation of the same approved plan can use its remaining allowance.

After the study gates pass, ordinary selection can use the same adapter. This example previews a **new** selection locally.

```bash
./photo-select-here.sh --dir "$PHOTO_DIR" --context "$CONTEXT" --curators "$CURATORS" \
  --provider anthropic --transport batch --model claude-sonnet-5-6 \
  --reasoning-effort medium --batch-size 10 --workers 4 --budget-usd "$LIMIT" --preflight
```

Require an explicit `batch` or `direct` route. Ten means photographs per deliberation. A transport batch can carry several deliberations. Workers bound outstanding work and never multiply the spending limit. Preserve existing provider names, OpenAI budget flags, defaults and resume identities. Reject incompatible routes, unknown efforts, live research, GitHub modes and conflicting budget flags before any work.

## Freeze once and replay

1. **Preserve the sample.** The matched edition is pilot groups 1–4 followed by Stage I groups 3, 5, 6, 7, 8, 9, 12, 13, 14, 15, 17 and 20 in that order. Use `(sample, source_group)` for groups and `(sample, frame)` for legacy photograph joins. Both samples use frame numbers 21–30. A frame-only join collapses ten entries. Bind each pair to its verified image digest and position. Verify 16 groups of ten and 160 distinct frames. Recover within-group order from the original requests. CSV row order alone is insufficient.
2. **Preserve what the model saw.** Bind the full sourcebook B bytes, rendered instructions, template and schema revisions, context boundaries, ordered filename whitelist, original and submitted image hashes, exact submitted image bytes, dimensions, orientation and people records. Keep the nine requested curators in order and the original group-specific additions. On a fresh freeze, apply [finalizeCurators](../../src/core/finalizeCurators.js) once per group, excluding placeholders and requiring tags on at least two different photographs. Never refresh people lookups between settings. Every voice is a fictional lens.
3. **Verify old evidence.** Read `Matched decisions.csv` and `Recall versus cost.csv`, verify their frame joins and recompute results against saved decisions, usage, prices and input hashes where available. Mark legacy exceptions, recovered fields and missing receipts. Allow a report-only import if the inputs cannot be verified. Block paid matched replay until every input can be reconstructed and the legacy scores and costs match. Never infer missing people labels or quietly substitute freshly resized images.
4. **Separate identities.** A cohort digest covers all common inputs. A setting binds provider, exact model, transport, effort, thinking mode, output allowance, schema adapter, cache policy and price revision. A trial adds group, phase and replicate. An attempt adds a unique dispatch ID and wire digest. Keep original and returned model IDs. Change the cohort if content changes. Reuse verified completed trials across presets. Replication always has a distinct ID.
5. **Keep responses independent.** No earlier minutes, votes, scores, reference decisions, other groups' additions or evolving notebook enter a matched request. Each model receives the same substantive prompt and ordered pictures. Record unavoidable provider differences. A lost instruction, missing image, unsupported format or shortened context blocks comparison.

A study may write only to its private root. Check resolved paths and symlinks. Never run archive setup, clone, sort, move, recurse, update production field notes, or read or write a production queue. Keep the study archive local with owner-only access. No keys, names, photos, contact details or source excerpts in public fixtures, remote IDs, telemetry or error messages.

## Which trials to run

Pin the existing Astra 6.3 `max` pass as reference. It kept 105 of 160. The import has 24 settings including that pass. Preserve the historical OpenAI Batch, Flex and MiMo direct routes and charges. Replaying a historical route requires its own reviewed capabilities. For example, a current default route must never relabel an older Batch result.

| Proposed Claude API ID | First comparison | Full comparison |
| --- | --- | --- |
| `claude-haiku-5-5` | medium, max | low, medium, high, xhigh, max |
| `claude-sonnet-5-6` | medium, max | low, medium, high, xhigh, max |
| `claude-opus-5-6` | deferred | low, medium, high, xhigh, max |
| `claude-fable-5-2` | deferred | low, medium, high, xhigh, max |

`claude-first` uses Message Batches for 4 × 16 = 64 scored requests. `claude-all` covers 20 × 16 = 320, or 3,200 decisions. After a complete first comparison only 256 more are needed. Full coverage yields 44 settings including the reference, before independent repeats. Counts exclude token checks, repairs, optional cache trials and separate direct comparisons. List unavailable settings with reasons and leave them blank.

Support explicit user matrices as well as presets. Expand only declared model, effort, route and replicate combinations. Mark duplicate trials before pricing.

Use `study plan --matrix "$MATRIX"` to supply a versioned JSON file instead of a preset. For example, the following adds two Sonnet settings. The study supplies the frozen groups and reference. The planner resolves all defaults into the signed-off plan.

```json
{
  "version": 1,
  "settings": [
    {
      "provider": "anthropic",
      "transport": "batch",
      "model": "claude-sonnet-5-6",
      "efforts": ["medium", "max"],
      "replicates": 1
    }
  ]
}
```

A second Astra max pass measures repeatability on the same frames. Report any smaller existing repeat on its own intersection and identify the exact missing groups before proposing more work.

Review [model IDs and limits](https://platform.claude.com/docs/en/models/overview), [effort](https://platform.claude.com/docs/en/build-with-claude/effort) and [adaptive thinking](https://platform.claude.com/docs/en/build-with-claude/thinking/adaptive) again before admission. These four published profiles list a 1M-token context window and 128K maximum output. Verify account access separately. Set `output_config.effort` explicitly. Use adaptive thinking where selectable and respect always-on profiles. Effort names indicate settings within a model and carry no promise of equal compute across models.

## Engineering contract

- **One study runner.** Dispatch `study` in [the CLI](../../src/index.js) before ordinary directory preparation. Keep sampling, request identity, pricing and scoring pure under `src/core/`. Use the [provider registry](../../src/providers/index.js) to adapt existing providers and a new `src/providers/anthropic.js`. Each offers prepare, estimate, submit, recover, collect and normalize operations. Give the study runner prepared groups directly. Keep production recursion in [the orchestrator](../../src/orchestrator.js).
- **One scheduling policy.** Extract the reusable reservation, proof and ramp rules from [RFC 0017](0017-openai-model-portability.md) behind provider-specific usage adapters. Test existing OpenAI behavior before moving it. Keep [OpenAI profiles](../../src/core/openaiProfiles.js), wire fields and journals intact. A new versioned cache namespace prevents cross-provider reuse. Prompts remain data-only templates.
- **One photographic contract.** Reuse [message construction](../../src/chatClient.js) and [image preparation](../../src/imagePreprocessor.js). Take exact frozen inputs on replay. Serialize the stable instructions and context first, then changing details and [base64 image blocks](https://platform.claude.com/docs/en/build-with-claude/vision) in order. Preserve the required names, filename whitelist and allowed keys in system and user instructions. Treat source text as evidence. No implicit tools, link fetching or third-party file hosting.
- **One local validator.** Request [structured output](https://platform.claude.com/docs/en/build-with-claude/structured-outputs) through `output_config.format`. Use a stable wire schema without per-group filename enums that would invalidate caching. Enforce every omitted constraint locally. Only accept a successful response with `end_turn` and a single unambiguous JSON answer from text blocks. Ignore thinking and redacted blocks. Reject extra keys, bad speakers, duplicates, omissions, invented filenames, missing reasons or decisions outside `keep` and `aside`. Validate `minutes` as speaker/text entries ending in a forward-looking question.
- **Separate production behavior.** When requested, preserve `field_notes_diff` and the conditional second pass returning `field_notes_md` with the same group, context and roster. Commit the validated response and notebook atomically before ordinary moves. On a JSON parse failure require one documented repair with identical inputs under the [repository contract](../../AGENTS.md). Hold if repair lacks authority or funds. Record `retry_recovered` or fail loudly with a repair suggestion. For no-retry studies, preserve the failed original as missing. A later authorized repair remains distinguishable in the report. Refusal or truncation never means `aside`.

### Privacy and transport

Read `ANTHROPIC_API_KEY` from the environment only for authorized operations. Use only `https://api.anthropic.com` with the reviewed version header and no automatic SDK retries or endpoint redirects. Reject credential-like prompt material. Send no private content during import, freeze, preflight, planning or reporting. [Remote token counting](https://platform.claude.com/docs/en/build-with-claude/token-counting) can disclose the full payload. Show the scope before sending it. Approval for another provider never carries over.

Count the prepared requests for each model, including images and schema overhead. Record the count as an estimate. Check serialized bytes, per-image limits, context headroom, output limit and account constraints. Hold on uncertain fit. A smaller context, image or group would be a different experiment.

Use `POST /v1/messages` for direct requests. Preserve service errors and response IDs on both routes. For [Message Batches](https://platform.claude.com/docs/en/api/messages/batches/create), post `requests` containing opaque unique `custom_id` values and native Messages `params` to `/v1/messages/batches`. Split at group boundaries before either 100,000 requests or 256 MB of serialized body. A single oversize group is held. Validate the HTTPS origin and batch path of every result download before attaching credentials. Reconcile streamed JSONL by ID even when the provider returns rows out of order.

[Batch processing](https://platform.claude.com/docs/en/build-with-claude/batch-processing) can expire unfinished work after 24 hours and stores inputs and results for up to 29 days from creation. Show the retention terms, account, inference geography and collection deadline in the plan. Reject Batch if the source permissions conflict. Never silently fall back to direct, a different geography or a different model.

### Cache reliability and spending

Choose one explicit [cache breakpoint](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) on the last identical prefix block. Start with `{"type":"ephemeral","ttl":"1h"}` on that block. Keep group identifiers, filename lists, roster additions and images downstream. Partition measurements by workspace, model, transport, effort, thinking configuration, schema, prefix and lifetime. Record actual writes, partial reads, full reads, delays and cache misses. Batch scheduling gives no guarantee of reuse.

1. For a compatible series of at least three groups, send one real group alone. Collect its receipt, measure the prefix and validate it against the provider-specific estimate. Send the next real group alone after the first has completed. Each counts toward the study.
2. Require billed reads covering at least 95% of the verified prefix before increasing outstanding work to two and then four after a clean wave. A missing or implausible meter, rewrite or miss stops new submissions for that series. Keep valid decisions and collect outstanding results. Resumption at cold prices needs an explicit approved policy and adequate remaining funds. Small series require full cold coverage.
3. Offer a separate `cache-probe` preset using generated text only. Match the historical 543,032-token target under each tokenizer and report actual counts. For each of three fresh prefixes per model and route, measure a seed, one later reader and two readers together. Compare direct and Batch separately. Record per-request coverage and whether both readers passed. Never mix these costs or synthetic findings into photographic scores.
4. Use one locked, durable ledger for all settings sharing an authorization. A wider preset inherits spend and reservations under that authorization. Check both request and USD limits before every send, including probes, repairs and repeats. Reserve the maximum permitted output plus the worst allowed input charge including cold cache writes, counting uncertainty, price tiers and geography. Use validated upper bounds or reserve the model envelope. If no safe bound exists, hold. Existing spend plus outstanding reservations plus the next reservation must fit. Restart never refills an allowance.

For each receipt, let `U` be ordinary `input_tokens`, `R` be `cache_read_input_tokens`, and `W5` and `W60` be the two write counts. The sum of `W5` and `W60` must agree with `cache_creation_input_tokens`. Count total input as `U + R + W5 + W60`. Let `O` be all billed output tokens. Persist original meters, dated tariff and exact integer or decimal arithmetic. Settle once per attempt. Unknown charges keep their reservations.

```text
base USD = route_factor × geography_factor ×
           (U × input_rate + R × read_rate + W5 × short_write_rate
            + W60 × hour_write_rate + O × output_rate) / 1,000,000
```

Use [Anthropic pricing](https://platform.claude.com/docs/en/about-claude/pricing) checked December 22, 2026. Apply the Batch factor of 0.5 exactly once to standard rates. Haiku 5.5 moves to the higher tier above 100,000 total input tokens per request, including reads and writes. Recheck rates and any additional charge before live use.

| Model | Standard USD per million, input / output / 1h write / read | 1 write | 4 writes | 16 writes |
| --- | --- | ---: | ---: | ---: |
| Haiku 5.5, long prompt | 0.50 / 2.50 / 1 / 0.05 | $0.68 | $1.45 | $4.55 |
| Sonnet 5.6 | 2 / 10 / 4 / 0.10 | $2.31 | $5.49 | $18.20 |
| Opus 5.6 | 4 / 20 / 8 / 0.20 | $4.62 | $10.97 | $36.39 |
| Fable 5.2 | 8 / 40 / 16 / 0.20 | $8.42 | $21.30 | $72.79 |

These are **illustrative Batch costs for one setting over 160 photographs**. The arithmetic fixture assumes 16 requests, a 543,138-token prefix, 20,993 uncached tokens and 6,000 output tokens per request, no geographic premium, and full reads on the remaining requests. Counts come from a planning example. Actual Claude counts, output by effort and billed reuse remain unmeasured. These scenarios cannot serve as authorization limits.

### Recovery

Persist a private single-writer journal modeled on [hosted receipts](../../src/hostedRun.js). Atomically reserve funds and record intent before sending. Record provider IDs immediately. Store a checksummed response before parsing, then record validation, charge and scoring independently. A provider-completed job can still lack a local result. Poll and retrieve known IDs on restart, including ended jobs missing local rows. Rebuild the report from durable records without another paid call.

Hold ambiguous sends, duplicate or unknown IDs, absent rows and usage discrepancies for reconciliation. Bound polling with backoff and honor rate-limit headers. Preserve successful siblings of errored, expired or canceled rows. Stop and cancellation prevent new submissions. Continue collecting authorized work and settle any charges. A changed plan cannot take ownership of unresolved work or bypass the ledger.

## What the photographer receives

`study report` rebuilds an offline HTML scatterplot, a graduated recall matrix, a pairwise agreement table, a printable chart, a Markdown summary and the three compatible CSVs `Matched decisions.csv`, `Recall versus cost.csv` and `New usage.csv`. Include the reference edition, sample and settings manifest, timestamp, price basis, excluded rows and provenance. Reports work without remote assets.

- **One point per complete setting.** X is the metered base USD attributable to all attempts for the matched groups, divided by four for cost per 40 photographs. Y is recall against the fixed Astra keeps. Show dollars per 160, cost per valid decision, new spending versus reused historical costs, elapsed time, route and cache coverage. Keep estimates, unpriced trials and partial cohorts off the main frontier. Show missing reasons in the matrix, distinct from zero.
- **Show the arithmetic.** For reference keeps `A` and candidate keeps `C`, report the intersection over 105, misses `A − C`, extras `C − A`, precision as intersection over candidate keeps, and agreement as equal binary decisions over 160. An empty denominator is undefined. Report pairwise agreement for every setting, directional recall, shared misses, unique recoveries and the combined review load of two settings. Never count an unscored frame as rejected.
- **Draw the Pareto frontier.** A setting is dominated when another costs no more and recovers at least as many reference keeps, with one strict improvement. Retain ties and use unrounded values. Draw the original Astra pass as a distinct same-pass marker outside the ranking. An independent complete repeat can compete. Report the pilot and the later twelve groups separately, including each denominator. For uncertainty, resample the same whole groups across settings within each cohort, record the seed and show paired differences. Sixteen groups cannot establish performance across the archive.
- **Open the disagreements.** From a point, inspect paired contact sheets with the original ten frames in order. Blind provider, effort, cost and reference status. Randomize the reading order reproducibly. Let reviewers record their own keeps before seeing paired minutes and reasons. Lock judgments before reveal. Include both directions of disagreement and a sample of agreements. Flag quiet pictures, near twins, peripheral figures and details meaningful in the correspondence. Record close looking, source fidelity, distinct voices, invented identities or events, and exceptional pictures a model discarded. Leave unreviewed cases open.

## Acceptance and release

| Gate | Evidence required |
| --- | --- |
| Offline import | Reproduce 24 × 160 decisions, the 105 reference keeps, original costs to recorded precision, all frontier memberships and the shaded matrix. A fixture with overlapping frame numbers 21–30 must yield 160 identities, never 150. Reject a swapped frame, changed image, stale roster, wrong source group and altered context. Validate a report-only import without granting replay. |
| Provider contract | Golden fixtures for both transports and every effort. Ten pictures arrive in order. Unsupported combinations fail before network access. Validate shuffled results, malformed JSON, a repaired reply, refusals, truncation, wrong filenames and notebook isolation. |
| Budget and cache | Test 100,000 versus 100,001 total input tokens, five-minute and hourly writes, partial reads, 94.9% versus 95%, parallel reservations, incomplete meters, cold restart and the table above. A missed cache read preserves the vote. No overspend or silent route change. |
| Fault recovery | Interrupt before send, after remote acceptance, after download and before scoring. Resume from receipts, reconcile reordered partial jobs and prove no blind resubmission or duplicate charge. No production files or private data in logs. |
| Interpretation | A keep-all control gets 105/105 and 55 extras. Equal recalls can hide different misses. A missing group stays off the frontier. A human can find the exact frame behind a disagreement without learning which model chose it. |

Ship in order. First deliver import and reporting with synthetic fixtures and an authorized local replay. Next add the adapter, mock transports and fault tests. Run the existing OpenAI and hosted-provider regression suites. Only after separate approval, test generated text and a capped live photographic comparison. Complete the first four settings before expanding. Promote ordinary recursive use after controlled file-handling and resume tests on disposable copies. Disable new Anthropic dispatch on regression while retaining receipt collection, existing providers and offline reports.

A separate analysis script would be quicker to start but would duplicate the upload, budget and recovery decisions. An OpenAI-compatible proxy would introduce another recipient and obscure native caching and stop reasons. Native transports plus a shared study runner keep those differences inspectable while letting the photographer reuse the same work.
