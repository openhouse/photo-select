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
