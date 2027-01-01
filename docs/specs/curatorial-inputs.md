---
id: photo-select-curatorial-inputs
title: Preservation of the curatorial experience
kind: method
status: maintained
visibility: public-safe
sensitivity: low
last_reviewed: 2027-01-01
canonical_path: docs/specs/curatorial-inputs.md
relations: [{type: uses_source, target: source.pair-labels, href: "https://github.com/openhouse/photo-select/blob/feature/open-weights/src/core/pairLabels.js", context: "Recover the edition for both readers."}, {type: uses_source, target: source.pair-equivalence, href: "https://github.com/openhouse/photo-select/blob/feature/open-weights/tests/pairRequestEquivalence.test.js", context: "Compare the exact requests on each route."}, {type: related_to, target: photo-select-hardware-preparation, href: "hardware-aware-preparation.md", context: "Verify the same material after a performance change."}]
---

# Preservation of the curatorial experience

The photographer convenes the curators, assembles the material and establishes the conditions of deliberation. The curators exercise their judgment. Photo Select manages scheduling, cost and recovery.

## Editorial authority

Ask the photographer before changing anything a model can see. Show the exact difference on a representative group before adopting a new baseline. Preserve the preceding edition and its evidence.

The protected inputs include prompt wording and placement, the complete context, the base and additional curators, people tags, filenames and other metadata, group membership, image order, crop, orientation, resolution, compression, detail, model, reasoning effort and response constraints. A performance change must preserve these inputs.

## Original filenames

For new paired groups, supply the exact basename in the list and immediately before its photograph. Leave directory paths local. The curators decide whether to mention a filename or attach significance to it. Each structured decision must identify its photograph exactly once. An original that happens to be called `P01.jpg` is still an original.

The approved change removes the entire extra filename paragraph, with no substitute. It preserves the existing template and output validation. The first assignment fixes the edition for both readers, including a deferred reader, repair or restart.

| Stored evidence | Replay |
| --- | --- |
| A saved short-label map | Restore that group's labels, timestamps and local mapping. |
| An older original-name request without an edition marker | Reproduce its original prompt and response format. |
| `canonicalFilenames: true` and `filenameEdition: 2` | Supply original names without additional guidance. |
| Conflicting readers, unknown edition or mismatched request digest | Hold before dispatch. |

New plans, newly admitted photographs and new groups formed from `_keep` use edition 2. Earlier manifests remain binding. A terminal transcript records what the model said. A resolved filename in the decision list cannot establish what the model saw.

## Evidence before release

Run `npm run evals:preparation` and the [paired wire tests](../../tests/pairWire.test.js) offline. Compare the method, route and serialized request against each provider's approved fixture. For edition 2, only the reviewed paragraph may be removed from the corresponding earlier full-name fixture. The older fixtures must still replay byte for byte. Check a short final group, a guest curator, the shared context, a restart, provider lag and late intake. Different service envelopes are expected. The ordered curatorial material must agree.

Keep synthetic examples in the repository. Keep real requests, names, source material and billing records private. Record an approved edition change in the plan or upgrade receipt and the versioned request metadata. A change in scheduling alone grants no permission to rewrite an assignment.

## Existing paired project

For the reviewed profile predecessor, drain the writer and verify the stopped tip. Use `pair upgrade --plain-filenames` with the original plan, workspace, worker count, new release, stopped tip and `--dry-run`. Check the preview against the ledger, then replace the dry run with `--accept-preview DIGEST`. Resume with the existing launch and limits. Verify a new completed request against its saved edition and verify the filed photographs against the archive.
