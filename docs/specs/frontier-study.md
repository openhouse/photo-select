# Compare new providers on the frozen Photo Select study

[Design](../rfcs/0019-frontier-providers.md) · [Matched evidence](../../wiki/model-comparison.md) · [Existing approvals and recovery](anthropic-study.md)

Use Node 20 and Python 3.9+ from the repository root. These commands are study routes only. [Paired triage](luna-meta.md) has its own Meta adapter, approvals and journal. Study planning never opens a selection queue. The following commands stay local.

```sh
nvm use
./photo-select-here.sh study credentials
npm run evals:study
study="$HOME/photo-study-$(date +%Y%m%d-%H%M%S)"
./photo-select-here.sh study import --study "$study" --from evals/model-study/expanded
./photo-select-here.sh study report --study "$study"
./photo-select-here.sh study plan --study "$study" --matrix evals/model-study/matrices/meta.json \
  --budget-usd 1 --request-limit 48
```

The public import reproduces the historical charts and sensitivity table. Expect 44 settings with 105 reference keeps on 160 photos, ten with 304 on 500, and 199 reference keeps on the 340-photo extension. A public-only plan is blocked. The example cap illustrates syntax and grants no spending authority.

## Set up only the providers you intend to test

Use a dedicated project with billing limits. Add each key once in the repository’s ignored `.env`, preserving existing entries. Use the exact variable names below. Start the launcher from the repo root. An exported variable can take precedence. `study credentials` prints presence only. It cannot check a balance, validity, model entitlement or region.

| Matrix in [matrices](../../evals/model-study/matrices) | Variable | Setup and evidence |
| --- | --- | --- |
| meta.json | META_API_KEY | [Create a Model API key](https://dev.meta.ai/docs/quickstart) and [configure billing](https://dev.meta.ai/help/billing/set-up-billing). Photo Select uses its own key name. Check [Ember pricing](https://dev.meta.ai/docs/pricing-rate-limits). |
| google.json | GEMINI_API_KEY | Choose a [Google AI Studio project](https://aistudio.google.com/api-keys), link [paid billing](https://aistudio.google.com/docs/billing) and check [Batch](https://aistudio.google.com/docs/batch-api) quota. Verify [Helium](https://aistudio.google.com/docs/models/gemini-helium) and [Neon](https://aistudio.google.com/docs/models/gemini-4-neon) availability. |
| deepseek.json | DEEPSEEK_API_KEY | [Obtain a key](https://api-docs.deepseek.com/) and fund the [API balance](https://platform.deepseek.com/). Verify [version and peak hours](https://api-docs.deepseek.com/quick_start/pricing/) immediately before approving. |
| mistral.json | MISTRAL_API_KEY | Defer funding. [Activate billing](https://docs.mistral.ai/getting-started/quickstarts/admin/create-organization) and [create a Studio key](https://docs.mistral.ai/getting-started/quickstarts/studio/activate-and-generate-api-key) when Max is confirmed. Both preview rows stay on hold. |

Release the Mistral hold in the reviewed profile only with first-party evidence of hosted Max for each exact model, ten-image support and a passing receipt test. A default response or an open-weight benchmark alone cannot identify the hosted effort. Keep those rows out of the measured chart.

## Private matched replay

Use a new private root outside Git. The archive custodian supplies a local edition file to `study import --from evals/model-study/expanded --packets "$EDITION" --study "$study"`. Use absolute paths. Pin the existing `pilot`, `completion` and `expansion` studies by their manifest cohort IDs. Supply the first two ledger file SHA-256 values and the original 51-group decisions CSV digest. Keep the file and every generated private report outside Git.

```json
{
  "pilot": {"root": "/private/first/study", "cohort": "<id>", "ledger": "<digest>"},
  "completion": {"root": "/private/remaining/study", "cohort": "<same id>", "ledger": "<digest>"},
  "expansion": {"root": "/private/extension/study", "cohort": "<id>"},
  "decisions": {"path": "/private/results/decisions.csv", "sha256": "<digest>"}
}
```

The historical title exception is confined to the archived Warren Sack replies. Pilot decisions and charged totals must agree with the frozen tables. Group 27 remains in historical sensitivity only. A fresh freeze cannot replace the missing inputs. Bindings attest which private archive to use. Obtain them from the custodian independently of untrusted inputs.

## New experiments

1. Choose one provider matrix. Use `study plan` with the verified root, an account label and the approved cumulative USD and request limits. A pilot plans 48 Meta, 96 Google, 32 DeepSeek or 32 held Mistral requests. One complete setting makes 16 calls. The direct routes estimate input locally and reserve the entire cold envelope. Google counts remotely, including the actual images and context.
2. Follow the [count, run and resume protocol](anthropic-study.md#remote-operations-require-separate-decisions) only after explicit destination, contents, region, retention and spending approvals. Keep one ledger across the project. Google requires Batch retention acceptance and uses resumable JSONL file uploads. Use the approved paid project. A provider may retain uploaded files or outputs. Record its terms before dispatch.
3. On direct routes and single-worker Google runs, the first measured full input is a conservative proxy for the reusable prefix. Start one seed and one reader. For parallel Google jobs, see below. Pause if a reader recovers less than 95% of that input. Inspect the actual meter before authorizing cold pricing on a new plan. A smaller common prefix can trigger this hold. Recover by stored job ID with `resume --collect-only`. Uncertain submissions keep their reservation. No automatic paid retries.
4. Run `study report --study "$study" --view matched160`. After the intended pilot is complete, `study promote --study "$study"` records a shortlist before extension. It selects complete new settings at most one hit below the best non-reference score available for the price. Save the returned ID. Use `study plan` with `--promotion "$ID"` and a matrix containing only the qualifying rows and efforts, preserving provider, route, cap and replicate. Each requires 34 more calls. Count and approve again. The first 16 are reused.
5. Report `--view extension340` and `--view matched500` separately. Each private report includes per-group coverage and sensitivity to dropping each group. Read historical dialogue holds even where decisions were verified. Use `study review --study "$study" --blind --view matched500` before revealing labels. Record the editor’s assessments in private storage.

Rates are a December 23, 2026 snapshot. Prices are estimates using actual meter fields. DeepSeek reserves peak, uses the service timestamp to price a response, and holds uncertain peak-window charges beyond the reviewed calendar. Review the alias and holiday schedule before further runs. Recheck tariffs, quota and provider behavior for any new edition. The shipped tests use simulated provider responses. No live provider is certified by them.

## Google Batch cache checks

[Helium](https://aistudio.google.com/docs/models/gemini-helium) supports [implicit caching](https://aistudio.google.com/docs/caching). A long common prefix gives Google an opportunity to reuse input. Only metered reads count toward savings.

- With a common prefix and at least two workers, a new Google plan records `googleBatch: paired-v1`. Send two different pending groups in one Batch job. Keep the original system instruction, image order and keyed requests. Reserve both full cold costs before dispatch.
- An optional `study plan --split-google-prefix` isolates the verified common text in the first system part. Concatenating the parts must reproduce every original instruction byte. This format changes the request digest and requires new, separately authorized remote counts. Its effect on live reuse is unverified.
- Reconcile rows by key. Either row may arrive first. Require one reader in the pair and all but at most one reader in each subsequent job of up to four. Each reader must recover at least 95% of measured text tokens. Include images in the denominator if the modality breakdown is missing or fails to reconcile. Price all tokens including images and thinking.
- A failed check pauses further work. Collect accepted jobs first. Preserve all charges, reservations and quarantines. Explicit `--allow-cold` requires separate approval and a fresh plan. Prior plans keep their original scheduling.
- For a replacement Google plan, append `--reuse-counts PRIOR_COUNTED_ID` to the usual approved `study count` command. The same ledger, account, destination, cohort, settings, trial IDs and exact prepared requests must agree for every pending group. No additional token counts are sent. A mismatch stops the operation. The new counted plan still requires inference approval.

## Full comparison and held replies

Use `study plan --all-matched` only for a separately authorized full comparison on the verified 50 groups. It excludes already attempted trials and is incompatible with promotion. Keep the default pilot and promotion procedure for sequential studies.

`--isolate-holds` on a verified frontier plan lets other groups proceed after a metered, identified end-of-turn response fails validation. The failed response remains held and charged. Its votes stay out of the standard report. Uncertain delivery, missing prices and incomplete responses still block dispatch. Neither flag authorizes cold pricing, retries or a larger budget.
