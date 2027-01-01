---
name: run-model-study
description: Reproduce Photo Select cost and recall charts, check unequal samples and cache effects, or plan a separately authorized provider comparison on frozen photographs.
---

# Compare photographic selections

Start offline. Read the [expanded comparison](../../wiki/model-comparison.md) and [specification](../../docs/specs/expanded-model-study.md). From the repository root choose a fresh output directory.

```sh
npm run evals:study
npm run study:expanded -- --out ./expanded-results
```

Open `expanded-results/index.html`. Use the 44-setting view to locate candidates. Switch to the shared 500 for price comparisons or to the original 160 to compare every setting on the same images. Confirm 304 and 105 reference keeps respectively. The separate 24-setting [historical replay](../../evals/model-study/README.md) retains independent repeats and partial coverage.

- Read `matched.csv` beside `next-340.csv`. The pilot influenced model choice. Exclude the self-comparison. Separate additional keeps from recovered references.
- For a missing decision, use whole complete groups across every contender. Keep valid partial decisions in `full-510.csv`. Report the lower and upper endpoints and whether frontier membership changes. Never infer a vote or count a sign of successful delivery as a valid answer.
- For apparent savings, compare pooled prices with `opus-cache-reads.csv`. Verify actual meters and charge every attempt, including failed validation. Read `new-requests.csv` for incremental spend. A budget reservation and an account balance are different quantities.
- Check `overlap.csv` for gains in both directions. Use `frontier.csv` to see whether one omitted group changes the conclusion. Keep speaker errors separate from decision coverage. Review disagreements and shared misses blind before asserting human preference.

## A new setting

Read the [operator guide](../../docs/specs/anthropic-study.md) and [RFC](../../docs/rfcs/0018-anthropic-provider.md). The published aggregates support replay only. Verify the exact private frame order, prepared inputs, frozen roster and tags, reference, provider, effort, route, price revision and limits. Use a private study root outside the selection tree. Record distinct authority for counts, inference, destination, retention, budget and repairs. A new setting starts with its own evidence.

On restart collect known jobs by ID. If file upload succeeds but job creation is uncertain, preserve the reservation. Verify the file against the intended bodies and check for an accepted job before any continuation. Never resubmit ambiguous work. An HTTP status alone cannot release a reservation.

Preserve earlier editions. Recompute the intersection, agreement and prices from verified receipts. Check original and added groups separately. Publish only reviewed anonymous aggregates. Keep private rosters, filenames, pictures, prompts, responses and credentials outside Git. Run `npm run hillclimb` before handoff.

## Screen frontier challengers

Follow the [four-provider guide](../../docs/specs/frontier-study.md). Check the key names with `study credentials`. Keep secrets local. Public import is report-only. Require the private edition bindings, cohort agreement and an independently approved operator, destination, retention, content and cumulative cap before a remote count or inference. Stop on held profiles, changed prices, insufficient reuse or uncertain delivery. Never submit an alternate effort as Max.

Read `matched160` first. Freeze eligibility with `study promote`, then plan only promoted rows using the returned ID. Report `extension340` and `matched500` separately. Keep dialogue exceptions in coverage. A synthetic provider pass establishes protocol behavior, never photographic recall.

For an independently authorized full comparison, use `--all-matched` on the verified 500-photo cohort without promotion. When `--isolate-holds` is approved, preserve metered invalid replies as holds, audit decisions separately and keep incomplete rows off the frontier.

For Google, check the plan’s scheduling mode. Verify both keys in the initial pair, the measured text denominator and actual cached tokens before scaling. Preserve a zero-read hold. Reuse counts on an approved replacement plan only with `study count --reuse-counts PRIOR_COUNTED_ID` for byte-identical pending inputs. Follow the [cache checks](../../docs/specs/frontier-study.md#google-batch-cache-checks).

## Compare multiple rounds

Read [RFC 0020](../../docs/rfcs/0020-multiround-selection.md) and the [study contract](../../docs/specs/multiround-study.md). Start with the [three evidence questions](../../wiki/multiround.md). For a local replay in a fresh directory run

```sh
out="$(mktemp -d)" &&
python3 -B evals/cascade_study.py > "$out/schedules.csv" &&
npm run evals:model-study &&
printf '%s\n' "$out"
```

With NumPy available, run `python3 -B evals/cascade_study.py --resample` for the seeded cost check. Expect 6,162 schedules. Find `J-max` followed by `J-max|E-xhigh` with a staged finish. Check 307 simulated overruns against 2,779 with the pair throughout large rounds. Distinguish standalone cost, actual spending and unsettled reservations.

To review a new proposal, verify the frozen editor reference, equal-size random control, fresh grouping seed and first-round exclusions. A later selector cannot reopen those exclusions. Preserve the old edition. Run `npm run hillclimb` before handoff. The fresh pilot is proposed only. Do not substitute a production command or treat the budget illustration as authorization.
