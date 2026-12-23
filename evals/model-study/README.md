# Photo Select model study

**December 22, 2026 · 160 matched photographs · 24 settings · 105 reference keeps**

Start here when a provider releases a model. You can reproduce the numbers from a checkout with Python 3.9+ and its standard library. No API key, photographs, correspondence, account or npm install is needed for the analysis. The [Anthropic provider and integrated study command](../../docs/rfcs/0018-anthropic-provider.md) are implemented locally. See the [study CLI guide](../../docs/specs/anthropic-study.md) for offline reproduction and the separate remote approval steps.

## Reproduce this edition

From the repository root, choose a fresh output directory. The tools refuse to overwrite an existing report or template.

```sh
python3 -B -m unittest discover -s evals -p 'test_model_study.py'
python3 -B evals/model_study.py --out ./study-results
```

Open `study-results/index.html` locally. Focus a table row to locate overlapping points. The output includes the price chart, shaded recall table, individual decision grid, costs, partial coverage and pairwise comparisons. The equivalent npm commands are `npm run evals:model-study` and `npm run study:report -- --out ./study-results`.

![Cost per 40 photographs and recall across the matched sample](frontier.svg)

| Chart row | Setting | Recovered / 105 | Additional keeps | Base USD / 40 |
| ---: | --- | ---: | ---: | ---: |
| 1 | Luna 6 xhigh | 77 | 17 | 0.072069 |
| 2 | Luna 6 none | 81 | 19 | 0.079917 |
| 6 | MiMo Flash 2.6 default | 87 | 28 | 0.088229 |
| 13 | Terra 6.1 max | 90 | 8 | 0.951538 |
| 15 | Sol 6.2 max | 91 | 4 | 1.695662 |
| 20 | Astra 6.3 low | 96 | 6 | 7.086400 |
| 22 | Astra 6.3 medium | 97 | 7 | 8.396846 |
| 23 | Astra 6.3 max, same-pass reference | 105 | 0 | 8.434817 |

The first seven rows above form the historical Pareto frontier. A setting drops off when another has at least as many hits at no greater cost, with at least one strict improvement. Compare unrounded costs. Exclude the reference from ranking. The full [baseline](baseline.csv) includes the other settings.

**What this misses.** Luna max and MiMo Flash each recovered 87 reference photographs. Each found 11 the other missed. Together they would send 128 pictures to a person, including 98 reference keeps and 30 additional frames. Look at the additional frames and the shared misses before choosing a screening rule. The reference expresses one selection. A keep-all control would score 100% recall.

## What is preserved

| File | Evidence |
| --- | --- |
| [groups.csv](groups.csv) | Twenty-four ten-photo groups in submitted order, matched flag and digest of the original prepared input. |
| [pilot.csv](pilot.csv) | Four groups across 24 settings plus four repeat requests on the original two groups. |
| [stage.csv](stage.csv) | Twenty new groups across seven settings plus four independent Astra max repeats. Seven capacity failures and one billed invalid reply remain visible. |
| [extension.csv](extension.csv) | Seventeen additional settings on the twelve shared Stage I groups, 204 requests. One MiMo Pro response on S20 had an audited recovery from `minutes[22].decisions`. The importer rejects such exceptions for new models. |
| [Cache observations](../openai-cache-observations.json) | Separate generated-text experiment. See [RFC 0017](../../docs/rfcs/0017-openai-model-portability.md) for trial design, unanswered questions and the 95% read threshold. |

The 448 attempts contain 440 usable groups, including the recovered one. Each decision string uses `K` for keep and `A` for aside. Position follows the ordered `frames` column of its group. An empty string is missing. Join on sample plus frame. The pilot and Stage I both have frame numbers 21–30. Joining by bare number loses ten identities.

The first 20 photos paired adjacent images across ten parts of the archive. The second 20 used another pair in each part. Stage I shuffled the remaining eligible first-pass JPEGs without replacement, excluding pilot filenames and duplicate content. The matched sample combines P1–P4 with S3, S5, S6, S7, S8, S9, S12, S13, S14, S15, S17 and S20. These are the twelve Stage I groups with shared usable coverage. Selection by completion and reuse of the pilot limit generalization.

### Read the reports

- `matched.csv` includes complete settings only. `pilot.csv` and `later.csv` in the output split that comparison into 40 and 120. A score is shared keeps divided by reference keeps, pooling counts before division. Precision divides by candidate keeps. Agreement includes shared rejections. A blank ratio has no denominator.
- `decisions.csv` uses scoped frame IDs. `pairs.csv` covers all 276 original pairs with agreement, unique recoveries, union precision, union recall, review volume and combined price. `coverage.csv` separates missing groups and charges across all available work from the cost of matched work.
- `subsets.csv` reports the original 20, available Stage I and the primary comparison, with group lists. The independent Astra max repeat on S1, S5, S7 and S9 recovered 26 of 28 reference keeps, with 27 keeps and 37 of 40 decisions in agreement. The two original pilot repeats used xhigh. Never put a 40-frame repeat on the 160-frame frontier.
- The previously chosen Sol high OR Luna medium rule recovered 82 of 90 reference keeps on 14 complete Stage I groups. For all 200 frames, the seven unresolved reference outcomes allow 112–119 hits out of 127. `bounds.txt` shows the range without imputing votes. A lower confidence bound over 90% remains unestablished. Freeze a fresh holdout before making a confirmatory claim. Resample whole groups together across models for paired uncertainty.

### Cost and cache evidence

Base USD uses the per-attempt meters and historical prices in [the scorer](../model_study.py). Total input includes reads and writes. Subtract both once to recover ordinary input. Multiply each category by its own price per million and divide the sum by a million. Output includes billed reasoning. Use decimal arithmetic. Luna xhigh’s reconstructed total differs from the old rounded export by $0.000000005. The regression check allows that difference. The matched price per 40 is the sum over all 16 matched groups divided by four. Prices describe those requests. A new model requires a dated rate check, cache and route verification, and a fresh spending limit.

OpenAI Batch and Flex and Xiaomi direct have different cache policies. Record read and write tokens for each group. Do not count the seed as proof of reuse. The [Sol probe](../../wiki/openai-batch.md#sol-paired-probe) changes scheduling and is opt-in. Interpret the generated-text trial separately from photograph recall. A cache hit changes the economics of an individual request. It cannot demonstrate better pictures.

## Add a released model

1. Record exact provider and model ID, route, effort, version, price source and date, geography, output allowance, cache policy, code revision, replicate, retries and any deviations in the new study notes. Supported settings differ by provider. Preserve older trials. Start a new cohort for a changed brief, group order, image encoding, frozen people labels or curator panel.
2. Verify support for full context plus ten images, structured output, effort and billing with the provider’s current documentation. Use [the OpenAI checks](../../skills/verify-openai-model-change/SKILL.md) or [hosted-provider contract](../../docs/rfcs/0013-hosted-open-weights.md) as applicable. Historical settings include experimental combinations that the production CLI can reject. Keep them readable. Never force a fallback to make a row complete.
3. Generate a blank file for one model, effort, route and distinct trial ID. Use exact identifiers in place of these illustrative values.

```sh
python3 -B evals/model_study.py --template candidate.csv --setting future-model high batch trial-1
python3 -B evals/model_study.py --add candidate.csv --out ./study-with-candidate
```

The blank file should report 0/16 complete. Supply one audited row per group. Repeat `--add` for other files. Pending or partial settings remain visible in coverage and outside the main frontier. A second trial of an existing setting needs a new trial ID. Never append a result to the historical files to make it fit.

### Private input check and result conversion

A checkout can recompute every recorded comparison. A new matched inference also requires authorized access to the original 16 input packets. They contain the complete sourcebook, ordered photographs, people metadata and the fictional panel. Their bytes stay in private custody. The manifest contains opaque group digests only. Never put packets, keys, names, file paths, raw replies or the packet map into a PR.

Make a local JSON object mapping all 16 group IDs to their frozen request files. P1 and P2 are the original with-people Batch envelopes. P3 and P4 are the added pilot bodies. S numbers are original Stage I bodies. Relative paths resolve beside the map. The verifier hashes the compact UTF-8 JSON serialization of each `input` array in original property order and checks 160 distinct filenames.

```sh
python3 -B evals/import_study.py "$PRIVATE_PACKET_MAP"
```

Collect new decisions only under separate authority for the exact inputs, destination, cost cap and retries. The offline commands send nothing. Never use an ordinary recursive selection on the original library to reproduce this study. Use the same rendered material for every setting. Attach the verified input digest at dispatch and join each completion by its durable request ID. Verify returned model, effort, completeness, billed usage, stop status and speaker contract in the private adapter. A matching digest in a CSV alone cannot prove what a provider received.

For automated conversion, supply a private JSON object with `model`, `effort`, `route`, `trial` and a `results` array. Each element contains `group`, `input_sha256`, `status`, `decisions` and the numeric columns below. Decisions use the ordinary `filename` and `decision` keys. The converter validates exact filename coverage and restores input order. Keep failed or unknown groups explicit.

```sh
python3 -B evals/import_study.py "$PRIVATE_PACKET_MAP" --replies "$PRIVATE_RESULTS" --out new-setting.csv
python3 -B evals/model_study.py --add new-setting.csv --out ./study-next
```

- Use `ok` for ten validated decisions. Use `invalid` for a billed unusable answer with empty decisions and full usage. Use `capacity` for a known unbilled capacity rejection, or `pending` for unresolved work. Leave usage blank for the last two. Pending costs are unknown. Reconcile them before publishing a final expenditure.
- Supply nonnegative integer `input_tokens` including cached tokens, `cache_read`, `cache_write` and `output_tokens`. Normalize provider meters first. Anthropic ordinary input omits reads and writes, so add both to form total input. Preserve any split write lifetimes in the private ledger.
- Supply `base_usd` as a nonnegative decimal for the group, including attributable failed attempts and repairs. Aggregate meters for those attempts too. Retain invoices and exact pricing logic privately. The scorer checks metering consistency. It only recomputes tariffs for the historical fixture.
- Before unblinding, review original contact sheets including shared rejections. Record quiet images, peripheral figures, near twins, details grounded in the correspondence, invented facts and distinct contributions in the minutes. Keep human judgments separate. Publish only reviewed numeric evidence and a dated methods note.

## Where to resume

The next live validation uses the native Anthropic adapter and study runner in [RFC 0018](../../docs/rfcs/0018-anthropic-provider.md). The first proposed comparison is Haiku and Sonnet at medium and max on these 16 groups. No Claude outcomes are recorded. Subsequent providers can use the same import contract. Preserve the 24-setting snapshot and run the regression tests whenever adding a result.
