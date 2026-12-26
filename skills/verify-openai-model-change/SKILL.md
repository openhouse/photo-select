---
name: verify-openai-model-change
description: Compare two Photo Select OpenAI profiles offline when only --model should change. Distinguish current behavior from RFC 0017 acceptance criteria.
---

# Verify a model change

Use a fresh selection for a capped pilot. Keep `--openai-budget-usd` or `PHOTO_SELECT_OPENAI_BUDGET_USD` fixed across the comparison. With `--preflight`, inspect `sharedPlan` for the route, role, per-request reserve and first-level scenarios. Without a cap, `sharedPlan` is a preview only. Never use a new cap to take over an existing selection.

Preserve `_level-001/.batch/shared-v1.json` and every level’s claims and results. On a hold, inspect the pending entries and any lock alongside the saved receipts. Never delete them to free budget. Resume with the original model and cap. New submissions require reconciliation of unresolved work.

1. Read [RFC 0017](../../docs/rfcs/0017-openai-model-portability.md) and its [acceptance cases](../../docs/specs/openai-model-portability.md). Check the exact checkout with `--print-checkout`. Leave any active run alone.
2. Keep the original invocation private. Compare two copies with `--preflight` appended, changing only `--model`. Confirm the same directory, context, heap, curator order, effort, grouping and requested workers. Check zero submissions. Preflight skips people lookup. Compare actual metadata only on separately authorized inputs.
3. Review dated model, route, cache and pricing documentation. Record the planned route and short-group behavior. Flag missing estimates, unsupported settings and pricing gaps explicitly. A prefix estimate alone cannot bound a run.
4. Run `npm run evals:openai-portability`, `npm run evals:openai-upgrade` and `npm run hillclimb` in a disposable checkout without credentials. Record failures and untested proposal cases separately.
5. For existing private receipts, match each response to its requested group and check billed reads, writes, valid decisions and costs. Report denominators per row and per whole job. Exclude pending work and retain its reservations. For a hold, follow [queued job recovery](../verify-openai-batch/SKILL.md).
6. Stop before live testing unless authorized for the specific data, routes, cost and retry limits. For an approved comparison, keep groups identical, blind the editorial review and record the agreed pass criteria before starting. Report valid decisions, cache misses, spend, elapsed time and unresolved holds separately. Publish only safe aggregates.
