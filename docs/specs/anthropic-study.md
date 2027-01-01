# Compare a new model on a fixed set of photographs

This is the operator guide for [RFC 0018](../rfcs/0018-anthropic-provider.md). The December 23 study used native Batch adapters with private orchestration. Its [expanded evidence](../../wiki/model-comparison.md) covers model selection, observed cache reads and prices for those requests. It does not validate every CLI route or authorize production use. The [offline replay](expanded-model-study.md) needs no API credentials. The private archive and provider credentials stay outside this checkout.

## Reproduce the benchmark offline

Run from the checkout with Node 20 and Python 3.9 or later. Choose a **new** private directory outside Git, the image sources and any selection. Its parent must exist. The launcher preserves caller-relative study paths.

```sh
study="$HOME/photo-study-$(date +%Y%m%d-%H%M%S)"
./photo-select-here.sh study import --study "$study" --from evals/model-study
./photo-select-here.sh study report --study "$study" --view matched160
./photo-select-here.sh study plan --study "$study" --preset claude-first --budget-usd 20
```

Open the reported index.html. Expect 160 distinct frames, 24 complete settings, 105 original Astra max keeps, seven frontier settings and 276 complete pairs. The numeric edition is report-only. A plan with a hold can still show its request count. The smaller independent repeat has its own intersection in Independent repeats.csv. Its missing matched groups stay open.

## Supply private inputs

Choose one of the following for a new root.

* For a matched replay, use `--from "$MATCHED_EXPORT" --packets "$PACKET_MAP"`. The export has Matched decisions.csv and Recall versus cost.csv. The importer checks New usage.csv when present. Use the [packet map](../../evals/model-study/README.md) from the historical analysis, or place packets.json in the export. Each group ID maps to its original request file relative to the map, including the two Batch envelopes. The importer verifies the exact submitted bytes, source order, historical charges and roster from the embedded prompt. The earlier camera originals and historical free-text minutes are unavailable in the numeric kit. No fresh lookup or resizing can substitute for missing requests.
* Import a frozen edition with `--from "$OTHER_STUDY"` to copy the versioned cohort and archived comparison. To continue an existing run use its original root. A copy carries no current spending approvals, receipts or active jobs.
* For new material use `study freeze --study "$study" --dir "$PHOTOS" --context "$TEXT" --curators "$NAMES" --batch-size 10 --seed 42 --people "$PEOPLE"`. The seed orders the immediate files by a digest before grouping. An explicit `--groups "$JSON"` replaces the seed with an array of ordered filename arrays. The optional people file maps filenames to arrays of strings. Without it a fresh study has no tags. A name must occur on two different frames to join a group. The first approved photographic setting is the fresh reference. Choose a separate initial matrix for it if necessary.

## Plan one destination at a time

Use a stable account label, a base USD cap and a cumulative inference request cap. The provider key must belong to that workspace. The account label is an operator attestation. The CLI does not discover your account, verify its balance or grant upload permission.

```sh
./photo-select-here.sh study plan --study "$study" --account "$ACCOUNT" \
  --preset claude-first --budget-usd "$LIMIT" --request-limit 64 --workers 4
```

The first preset covers Haiku and Sonnet at medium and max. The full preset `claude-all` has twenty settings. A completed first pass leaves 256 new matched requests. Inspect the original four before expanding. The `cache-probe` preset sends only generated text, targeting 543,032 tokens. It plans three separate four-request sequences for every Claude profile and route. Review Cache probes.csv and Cache trials.csv separately. The initial calibration and full request counts can differ.

Use `--matrix FILE` in place of a preset. One example is below.

```json
{"version":1,"settings":[{"provider":"anthropic","model":"claude-sonnet-5-6","transport":"batch","efforts":["medium","max"],"replicates":1}]}
```

The optional maxOutputTokens field fixes an output allowance. A replicate has its own identity. Each plan uses one provider. Supported alternative providers are openai with the reviewed Batch or Flex profile for each model, and xiaomi with direct MiMo 2.6 Flash or Pro at default effort. Historical Terra Batch is preserved in the archive. The current Terra profile uses Flex. Unsupported combinations remain omitted. OpenAI uses the [Responses count route](https://developers.openai.com/api/reference/resources/responses/subresources/input_tokens/methods/count). Xiaomi uses a conservative local estimate and [direct USD rates](https://mimo.mi.com/docs/en-US/price/pay-as-you-go). Cache prefix estimates outside Claude use the text-length heuristic. Recheck each provider's context, geography, retention, pricing and account access before adding a live trial.

## Remote operations require separate decisions

Remote counting can disclose the entire prompt, private tags and photographs. Verify permission for the named recipient, account, geography, retention and purpose. Set only the corresponding environment variable ANTHROPIC_API_KEY, OPENAI_API_KEY or MIMO_API_KEY. Keep credentials out of arguments. Record an operator label and the reviewed ID at each step.

```sh
./photo-select-here.sh study count --study "$study" --plan "$PLAN" \
  --operator "$OPERATOR" --account "$ACCOUNT" --approve-count "$PLAN"
```

Read the returned estimate, remaining budget, request count and new plan ID. Counting never submits for inference. Only after an independent approval use the counted ID. Include the retention flag only after reviewing Batch terms.

```sh
./photo-select-here.sh study run --study "$study" --plan "$COUNTED" \
  --operator "$OPERATOR" --account "$ACCOUNT" --approve "$COUNTED" --allow-batch-retention
./photo-select-here.sh study resume --study "$study" --run "$COUNTED" --collect-only
```

A run ID is the counted ID. A receipt marked accepted can need another collection after bounded polling. Polling uses the stored ID and never creates replacement work. Stop further dispatch with an interrupt, then collect or request cancellation with resume --cancel. Remote cancellation can leave charges. Use resume --continue with the original account, operator, approval and retention flags only when explicitly continuing an unstopped plan. An optional --allow-repair on continuation permits one identical repair for malformed JSON with a recorded charge. Authorization changes require an explicit --revise-limits on a new counted plan. All attempts and outstanding reservations count against the new cumulative ceilings. Never edit the ledger to clear a hold.

The default stages a seed, a single reader and waves of up to two then four readers. A rewrite, doubtful meter or read below 95% holds that series. To accept cold prices explicitly, plan remaining trials with --allow-cold and review the new count and approval. The envelope reserves the maximum permitted charge for each dispatch. Illustrative scenarios have no spending authority. Uncertain sends, unknown charges and missing, duplicate or foreign results require manual reconciliation against the service. Disable new Claude dispatch with PHOTO_SELECT_DISABLE_ANTHROPIC=1 while preserving study collection.

## Read the work

Run `study review --study "$study" --blind` with authorized packets. Run report again to link the chart to the latest sheets. Within each sheet the frames retain provider order. The review index hides identities. Record selections and notes, lock and save the initial reading, then inspect paired reasons and save ratings before revealing identities. The downloaded JSON belongs in private custody. The local interface protects the reading order. Anyone with access to the files can inspect the embedded key. The historical edition exposes choices only where minutes are absent. The chart shows recall and price, and a setting that keeps everything still produces 55 extras. Historical USD and observed new usage remain distinct. Time is aggregate attempt time, which can include collection delay.

## Ordinary selection

Use the [preflight example](../rfcs/0018-anthropic-provider.md#operator-workflow) on disposable copies. Add --operator, --account, --request-limit and any retention, repair or cold policy **before** obtaining the digest. Remove --preflight and supply both --approve-count and --approve with that reviewed digest only after authorizing both actions. The selection digest binds the directory and configuration. The hosted journal freezes each group and its tags. Selection can move files and maintain a notebook. Claude selection serializes journaled dispatch. Use the study runner for parallel comparisons. Resume the same selection with the same settings and approvals. Study and selection ledgers are independent. No live promotion has been demonstrated.

## Regression and review

Run `npm run evals:study` for the focused checks and `npm run hillclimb` for the repository suite. The review exceeds the large-change threshold. Use the repository's `--mechanical` review flag and keep auto-merge disabled. Any material model, price, schema or cache change needs a new reviewed profile and regression run.
