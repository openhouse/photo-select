---
name: verify-people-snapshot
description: Audit Photo Select people enrichment, roster effects and restart safety using offline evidence.
---

# Verify selection metadata

Read [RFC 0022](../../docs/rfcs/0022-selection-people-snapshot.md) and [PS1–PS3](../../docs/specs/selection-people-snapshot.md). Use a disposable checkout, Node 20 and synthetic files.

1. From the root run `node --test evals/people-snapshot.mjs` and `npm run evals:people-index -- --maxWorkers=2 --minWorkers=1`. Compare `evals/people-page.json` with Photo Filter. Confirm the alias, verified empty and repeated name survive the round trip.
2. With both trusted PR checkouts and their dependencies installed, run `node evals/check-people-interoperability.mjs ../photo-filter` from Photo Select. Expect 340 pages, one synthetic source read and one cache commit. The adapter supplies NFC lookup names and replaces the HTTP transport.
3. Report the proposed reference model separately from production tests. Run the real outage, restart and scale drills in PS3 before claiming deployment. The standalone simulation cannot certify disk or billing safety.
4. For an authorized read-only audit, match each saved input to its receipt, group, ordered photos and roster. Compare with the pinned export version if available. A current snapshot alone cannot prove historical tag accuracy. Count unavailable, unresolved and verified empty separately.
5. Count photos missing tags and all group members potentially affected. Keep missing replies in a separate ledger. Reconcile overlaps by image and request identity before considering any replay.
6. Report metadata mode, completed groups, active calls, filing lag and cached tokens separately. A high worker setting proves no throughput. Never print people or paths, change a live queue, disable lookups or send paid work during this check.

## Run the branch checks

Run `npm run evals:people-runtime` and `npm run evals:people-pipeline`. Check the outage, fresh selection and separate later-round process independently. Expect zero sends during outage, 340 pages for 170,000 synthetic photos, 17,000 ten-photo preparations, 64 peak simulated workers, one filing per item and zero lookups for the 20-photo subset. The scale run supplies simulated archive, transport, photo and filing services. Keep a real deployment check separate.

## Compare later corrections

Use [RFC 0023](../../docs/rfcs/0023-people-review.md). First verify the intended Photo Filter source edition. Follow its reviewed UUID refresh procedure when appropriate. Do this at a quiet checkpoint for a complete count of recorded preparations.

```sh
npm run people:review -- "/path/to/selection"
npm run performance:flex -- "/path/to/selection/_level-001" --minutes 60
```

For a policy comparison append the original policy path and then the proposed path to the first command. Use `-` for an absent original. Keep policy files owner-only and the same identity normalization setting as the original. Inspect the report privately. Separate evidence-only changes, changed labels, changed rosters, downstream groups and unobserved photographs. Do not publish filenames, labels or report locations.

Check the Flex diagnostic for counting gaps, suspected duplicates, filing conflicts, token reuse and pricing coverage. A sample of occupancy taken at completions can miss peaks. Respect the existing worker limit until repeated measurements establish which stage is waiting. No diagnostic authorizes resubmission.

## Test the actual handoff

Run `npm run evals:people-http -- /path/to/photo-filter` with trusted checkouts and dependencies. The test starts a temporary server on loopback and supplies a synthetic Photos reader. Expect 501 assets, two albums, one withdrawal, four pages across both editions and zero lookups on restart. Use `npm run evals:people-runtime` to rehearse marker loss. When the private edition is missing, preserve the remaining receipts and recover the original backup.
