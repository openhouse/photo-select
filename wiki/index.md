---
id: photo-select-wiki
title: Photo Select Knowledge Wiki
kind: index
status: maintained
visibility: public-safe
sensitivity: low
last_reviewed: 2027-01-01
canonical_path: wiki/index.md
summary: Read proposals, methods and their bounded evidence without importing private curation records.
relations: [{type: uses_method, target: photo-select-curatorial-inputs, href: "../docs/specs/curatorial-inputs.md", context: "Protect the approved curatorial inputs."}, {type: uses_method, target: photo-select-image-preparation, href: "hardware-aware-preparation.md", context: "Read local image metrics."}, {type: uses_method, target: photo-select-pair-progress, href: "sustained-throughput.md", context: "Locate the current bottleneck."}, {type: related_to, target: photo-select-rfc-0029, href: ../docs/rfcs/0029-paired-level-recovery.md, context: Trace recovery when the last group stalls.}, {type: uses_method, target: photo-select-pair-reading, href: pair-reading.md, context: Compare three votes from one group.}, {type: related_to, target: photo-select-rfc-0028, href: ../docs/rfcs/0028-paired-capacity.md, context: Review recovery when Flex has no capacity.}, {type: related_to, target: photo-select-rfc-0027, href: ../docs/rfcs/0027-paired-throughput.md, context: Review recovery during a paired selection.}, {type: uses_method, target: photo-select-pair-recovery, href: pair-recovery.md, context: Distinguish a saved decision from a missing vote.}, {type: uses_method, target: photo-select-pair-finder, href: pair-finder.md, context: Trace a photograph through working folders.}, {type: uses_method, target: photo-select-pair-scheduling, href: pair-scheduling.md, context: Compare scheduling policies.}, {type: uses_method, target: photo-select-people-snapshot, href: people-snapshot.md, context: Trace an export to the group roster.}, {type: uses_method, target: photo-select-multiround, href: multiround.md, context: Separate first-round evidence from later projections.}, {type: uses_method, target: photo-select-model-comparison, href: model-comparison.md, context: Compare matched photograph decisions and costs.}, {type: related_to, target: photo-select-rfc-0018, href: ../docs/rfcs/0018-anthropic-provider.md, context: Review the study and Claude proposal.}, {type: uses_method, target: photo-select-openai-batch, href: openai-batch.md, context: Check the local OpenAI Batch route.}, {type: uses_method, target: photo-select-hosted-open-weights, href: hosted-open-weights.md, context: Hosted-provider method.}, {type: uses_method, target: photo-select-xiaomi-batch, href: xiaomi-batch.md, context: Proposed asynchronous curation method.}, {type: uses_method, target: photo-select-apfs-clone-verification, href: apfs-clone-verification.md, context: Verify independent copies and storage sharing.}]
---

# Photo Select Knowledge Wiki

[Preservation of the curatorial experience](../docs/specs/curatorial-inputs.md) defines who can change what a reader receives.

[Where is the time going before a request?](hardware-aware-preparation.md) separates JPEG work from service time.

[Where does the next group wait?](sustained-throughput.md) follows the work from image preparation through both votes to Finder.

[What happens when only held groups remain?](../docs/rfcs/0029-paired-level-recovery.md) explains how a verified cut can advance with earlier charges still reserved.

[Who joined the discussion?](people-snapshot.md) follows one person from a photo tag to a group roster through a restart, then traces how a later correction could change that roster.

Start with [Which photographs did a model bring back?](model-comparison.md) for the 500-photo study and the 44-setting pilot. Use the [study guide](../docs/specs/anthropic-study.md) and [RFC 0018](../docs/rfcs/0018-anthropic-provider.md) when planning another comparison.

For Luna Max and Meta Xhigh, [check whether an existing level can be reused](multiround.md#can-meta-join-an-existing-luna-run). Read the [v1 contract](../docs/specs/luna-meta.md) or [follow Meta catching up](pair-scheduling.md) under v2. Live paired acceptance and editorial review remain open.

[How many workers are sending photographs?](pair-scheduling.md#how-many-workers-are-sending-photographs) explains the in-flight counts for a shared pool of up to 2,000.

[Which reader should go next?](pair-scheduling.md#which-reader-should-go-next) explains why a funded group can move ahead of a new pair. [RFC 0028](../docs/rfcs/0028-paired-capacity.md) covers a temporary Flex rejection and a reader running far ahead.

[Where does a group wait?](pair-scheduling.md#where-does-a-group-wait) traces a timeout through the provider queue, the shared retry allowance and the Finder move. See [RFC 0027](../docs/rfcs/0027-paired-throughput.md).

[Does this group need another reading?](pair-recovery.md) follows a damaged discussion, a missing decision and a billing hold through a restart.

[Can you tell who kept a photograph?](pair-reading.md) lets you compare three pictures before reading the votes, then return to the full group.

[Which photographs will the next round see?](pair-finder.md) follows a split vote, a late arrival and the handoff from `_keep` to the next cut. It shows where to find the entire first cut as those files move again.

Follow [What survives the next cut?](multiround.md) from the 34 Meta additions to the [proposed blind trial](../docs/rfcs/0020-multiround-selection.md).

For the proposed model change workflow, see [RFC 0017](../docs/rfcs/0017-openai-model-portability.md) and its [offline checks](../docs/specs/openai-model-portability.md).

For GPT-6.3 Astra, read the [local Batch checks](openai-batch.md) and [RFC 0016](../docs/rfcs/0016-openai-model-upgrade.md).

For a held group, follow [rolling Flex recovery](openai-batch.md#rolling-flex) from the original request through review and filing.

Start with [hosted open weights](hosted-open-weights.md) and
[RFC 0013](../docs/rfcs/0013-hosted-open-weights.md). Existing related work includes
[private context](../docs/rfcs/0011-private-knowledge-context.md),
[live GitHub exploration](../docs/rfcs/0012-live-knowledge-exploration.md), and
[source-preserving palettes](../docs/curatorial-packets.md).

For discounted asynchronous MiMo processing, read
[RFC 0014 — Xiaomi Batch](../docs/rfcs/0014-xiaomi-batch.md) and its
[durable Batch method](xiaomi-batch.md). Both are proposals; the existing Xiaomi
provider remains synchronous.

For the cost of arranging files in Finder, read [RFC 0015](../docs/rfcs/0015-apfs-clone-materialization.md)
and the [APFS verification method](apfs-clone-verification.md). They cover the
path from an album export through a selection and an independent edit. The
[measured application run](../evals/reports/apfs-materialization.json) follows three
synthetic renditions through Finder and two selection levels. For older selections, follow the [historical repair method](apfs-clone-verification.md#historical-copies-and-macos-provenance) through exchange, verification and release. Use [readiness for another archive](apfs-clone-verification.md#readiness-for-another-archive) to reconcile completed work and select the next batch.

The [authored registry](graph.json) uses stable IDs and typed links. Semantic
edges express relationships; evidence edges attach dated sources. Prose links
are reading navigation. The evaluator checks registered paths and target/href
agreement; it does not crawl sources or claim exhaustive graph coverage.

This small local adaptation follows the pinned public
[schema](https://github.com/openhouse/jamieburk.art/blob/cf9415b4a93f336dbd0fa50ab6edf5442d113a96/docs/knowledge-bank/schema.md).
It adds an explicit `layer` on edges and external source `url` locators.
`graph.json` is authored, not an upstream generated graph. The eval report is a
derived verification artifact. RFC decision stage and wiki lifecycle status differ.
Private sources and operational records remain in their original custody.
