# Comparing model settings on an expanded photograph sample

**Edition of December 23, 2026.** Preserve the [original benchmark](../../evals/model-study/README.md) and reproduce the [expanded comparison](../../wiki/model-comparison.md) offline. A photographer should be able to tell which settings saw the same frames, how much each cost and how many additional photographs each sends to a human.

## Evidence and acceptance

1. Keep the original 24-setting replay unchanged. Verify it against the 44-setting pilot on 160 photos. The twenty additional settings are the four Claude families at five effort levels each. Each setting has a model, effort, transport and fixed reference. Preserve costs before rounding.
2. Align the ten expanded settings by frozen group. The original archive sample had 54 groups. One missing receipt and two groups with filename conflicts left 51 eligible groups. All ten settings must have ten decisions in a group for the primary comparison. The shared 50 groups contain 500 photographs and 304 Astra Max keeps. The first 160 and the next 340 stay available separately.
3. Count a verified decision once. A dialogue hold remains visible even if an independent check matches all ten decisions to the original names. A single missing Sonnet Low answer concerns one reference keep. For the 510-photo sensitivity check retain the other nine answers, count all charges and compute both endpoints against 311 keeps. Never treat an unknown as an observed rejection or relax the live validator.
4. Recall is recovered reference keeps divided by reference keeps. Extra keeps equal selected minus recovered. Normalize observed base USD to 40 photographs. Rank the matched candidates by unrounded cost and recovered count. A candidate dominates another when both measures are at least as good and one is strictly better. Exclude same-pass Astra Max and all smaller samples. Show N in every occupied matrix cell of the mixed view.
5. Separate the 175 new requests and their 1,749 verified decisions from prior spending. Reconcile the five new settings against the study total, including the partial response. Show measured cache use and a separate comparison restricted to groups where all three Opus settings had cache reads. Test frontier membership after leaving each shared group out in turn. Group sensitivity does not measure human preference.
6. Reject changed fixtures, duplicate keys, impossible counts, absent costs and mismatched references. The public inputs contain anonymous counts, historical base prices and cache indicators. No photos, text, filenames, tags, credentials, provider identifiers or raw receipts belong in the fixtures or report. No network or provider imports in the replay.

## Reproduction

From the repository root with Python 3.9+ and an unused output path, run

```sh
python3 -B -m unittest discover -s evals -p 'test_*study.py'
python3 -B evals/expanded_study.py --out ./expanded-results
```

Open `expanded-results/index.html` and compare the three views. The script writes the numeric tables alongside the report and refuses to overwrite existing output. Run `npm run evals:study` for provider and recovery checks and `npm run hillclimb` for repository regression. The [study skill](../../skills/run-model-study/SKILL.md) covers subsequent comparisons. A new release needs fresh matched evidence before it can join the expanded frontier.
