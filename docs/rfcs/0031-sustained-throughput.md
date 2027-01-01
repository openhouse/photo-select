---
id: photo-select-rfc-0031
title: Sustain photographic selection throughput
kind: research-inquiry
status: draft
stage: implemented
rfc: "0031"
visibility: public-safe
sensitivity: low
last_reviewed: 2027-01-01
canonical_path: docs/rfcs/0031-sustained-throughput.md
decision_owner: Jamie Burkart
summary: Adapt local image preparation, isolate recoverable service failures and maintain a bounded queue of prepared photographic groups.
relations:
  - {type: related_to, target: photo-select-rfc-0021, href: 0021-rolling-flex.md, context: Sustain concurrent Flex requests.}
  - {type: related_to, target: photo-select-rfc-0024, href: 0024-luna-meta.md, context: Preserve independent paired readers.}
  - {type: related_to, target: photo-select-rfc-0025, href: 0025-one-command-selection.md, context: Preserve the ordinary photographic command.}
  - {type: related_to, target: photo-select-rfc-0026, href: 0026-paired-finder.md, context: Preserve physical filing and level closure.}
  - {type: related_to, target: photo-select-rfc-0030, href: 0030-paired-cache-recovery.md, context: Preserve cache protection and recovery.}
---

# RFC 0031 · Sustain photographic selection throughput

**Implemented as an opt-in · January 1, 2027**

## Implementation record

The [operating contract](../specs/sustained-throughput.md) is authoritative for the shipped flags and limits. See the [operator map](../../wiki/sustained-throughput.md) for the two paths through the queue. The design and numerical goals below remain a research proposal for default adoption. The output illustration is an example. The actual terminal adds two lines. The journal holds the timing distributions.

Run `npm run evals:sustained` before handoff. The recorder compares six synthetic sends against the frozen pre-upgrade release for 40 settings. A second run at each setting discards local work, reopens the journal and checks one permitted repair alongside the six original reads. These 520 comparisons exercise both provider serializers. The baseline is checked in as compressed synthetic data. No generated ballot, private request or credential from the production job belongs in the repository.

The [offline model](../../evals/paired-throughput.mjs) runs 1,440 deterministic trials. See [results and limits](../specs/sustained-throughput.md#read-the-sensitivity-study) before interpreting rates. Native asynchronous preparation remains in use. No separate worker threads or change to image processing has been justified. Full adoption depends on comparable production windows.

## 1. Purpose

A photographer supplies photographs, convenes the curators and
establishes the conditions of deliberation.

Photo Select manages the computational and economic conditions
under which that deliberation takes place.

Given an approved selection plan and a worker ceiling, Photo Select
should continuously discover and sustain the highest safe rate of
correctly completed photographic decisions.

The photographer should remain free to use the computer, change
the available worker capacity and resume an interrupted selection
without losing completed work.

## 2. Observations

During a production observation on January 1, 2027, the paired
selection was operating with a ceiling of 2,000 shared workers.

| Measurement | Observation |
| --- | ---: |
| Photographs entering Level 2 | 128,759 |
| Photographic groups | 12,876 |
| Photographs filed at observation | 89,360 |
| Groups completed during the preceding hour | 476 |
| Photographs completed per hour | 4,760 |
| Luna median response time | 456 seconds |
| Luna transport failures during that hour | 11 |
| Luna requests in flight at observation | 120 |
| Configured worker ceiling | 2,000 |
| Local preparation concurrency | 4 |

Observed scheduler conditions during the preceding hour were:

| Condition | Minutes |
| --- | ---: |
| Local preparation slots occupied | 28.5 |
| Service admission paused | 17.8 |
| Running at the current concurrency limit | 13.7 |

These observations identify opportunities for investigation.
They do not establish the causal contribution of each constraint.

In particular, occupied preparation slots do not establish which
part of preparation consumes the most time.

The evidence also does not establish whether individual transport
failures originate at the provider, on the network or locally.

## 3. Decision requested

Implement three coordinated improvements.

1. Adapt local image preparation concurrency to available resources.
2. Isolate recoverable failures and reduce unnecessary service-wide
   interruptions.
3. Maintain a small, continuously replenished queue of prepared
   photographic groups.

Each improvement must be independently configurable, measurable
and reversible.

The primary success metric is correctly filed photographs per
wall-clock hour.

## 4. Editorial invariants

Performance optimization must preserve:

- Original photographs and numbered level archives.
- Existing photographic group membership and sequence.
- Exact filenames and approved historical filename bindings.
- Image preparation settings and content hashes.
- Historical context and prompt contents.
- Base curators and additional curators selected from people tags.
- Frozen identities and people metadata for each group.
- Provider, model and reasoning effort.
- Independent provider readings.
- Existing keep and aside rules.
- Discussion, decisions and reasons in terminal output.
- Existing billing, authorization and retry limits.
- Existing level completion and descent rules.

No optimization may silently change a photographic decision,
shorten an approved context, omit a curator, reduce image quality,
regroup photographs or substitute a model.

> For identical approved inputs, every experimental configuration
> must produce byte-for-byte identical model request payloads for
> each provider. Any discrepancy blocks rollout.

Section 15.1 defines the comparison for every configuration and
worker ceiling. This requirement applies to the request Photo Select
sends. A model can return different answers to identical requests.

## 5. Architecture

Separate local preparation, provider admission, response processing
and physical filing.

```mermaid
flowchart TD
    A[Approved photographic groups]
    B[Adaptive preparation scheduler]
    C[Verify and prepare photographs]
    D[Bounded prepared group queue]
    E[Luna admission controller]
    F[Meta admission controller]
    G[Luna requests]
    H[Meta requests]
    I[Validate and preserve responses]
    J[Reconcile paired decisions]
    K[File photographs]
    L[Keep]
    M[Aside]
    N[Resource and throughput measurements]
    O[Recovery scheduler]

    A --> B
    B --> C
    C --> D
    D --> E
    D --> F
    E --> G
    F --> H
    G --> I
    H --> I
    I --> J
    J --> K
    K --> L
    K --> M

    C --> N
    D --> N
    G --> N
    H --> N
    K --> N

    N --> B
    N --> E
    N --> F

    G --> O
    H --> O
    O --> E
    O --> F
```

The existing journal remains the durable authority for claims,
requests, responses, decisions, financial obligations and filing.

Prepared request buffers are disposable local state.

## 6. Adaptive image preparation

### 6.1 Current behavior

Local photographic preparation currently has a fixed concurrency
of four groups.

Two relevant controls exist:

- `src/pair/groupCheck.js` limits local preparation.
- `src/pair/queues.js` limits active work awaiting transport.

Both controls must participate in the new preparation policy.
Changing only one may leave the other as the effective ceiling.

### 6.2 Proposed behavior

Introduce a local preparation controller that operates independently
of provider concurrency.

The initial proposed settings are:

| Parameter | Initial value |
| --- | ---: |
| Minimum preparation concurrency | 1 |
| Starting preparation concurrency | 4 |
| Maximum preparation concurrency | 32 |
| Measurement window | 60 seconds |
| Minimum measurable improvement | 5% |
| Stable windows before expansion | 2 |
| Contraction on resource pressure | 50% |

These are experimental defaults subject to evaluation.

The controller measures:

- Image reading duration.
- Content verification duration.
- JPEG preparation duration.
- Prompt and request construction duration.
- Final dispatch verification duration.
- Prepared groups per second.
- Provider time waiting for preparation.
- CPU utilization and system load.
- Process resident memory.
- JavaScript heap utilization.
- Event-loop delay.
- Storage availability and observed read latency.

Increase preparation concurrency when:

- Eligible work remains.
- Provider capacity is available.
- Prepared work is insufficient to meet demand.
- The host has adequate resources.
- Prior increases improved measured preparation throughput.

Decrease preparation concurrency when:

- Memory or CPU pressure increases.
- Event-loop responsiveness deteriorates.
- Storage latency increases substantially.
- A higher concurrency produces no sustained improvement.
- The prepared queue remains full.
- The photographer reduces the available worker ceiling.

Apply changes to future work.

Never interrupt a valid operation solely to reduce concurrency.

### 6.3 Image preparation execution

Evaluate asynchronous I/O, existing native image processing and
a bounded worker-thread pool.

Introduce worker threads only where profiling demonstrates a
benefit.

Prevent multiplication of native image-processing threads across
workers from exhausting the host.

Every prepared image must reproduce the expected content hash.

## 7. Prepared photographic groups

### 7.1 Purpose

Allow the next eligible photographic group to be ready when a
provider has capacity to receive it.

### 7.2 Queue design

Maintain a bounded, in-memory queue of prepared groups.

Initial proposed limits:

| Parameter | Initial value |
| --- | ---: |
| Minimum target | 1 group |
| Starting target | 4 groups |
| Maximum target | 16 groups |
| Maximum retained prepared payload | 256 MiB |
| Target preparation coverage | 15 seconds |

The effective target is constrained by:

- Available host memory.
- Measured preparation and dispatch rates.
- Remaining eligible groups.
- Current worker ceiling.
- Provider availability.
- Approved resource policy.

Estimate the desired queue depth using measured dispatch demand
and preparation latency.

```text
desired_depth =
    ceil(dispatch_groups_per_second
         × max(preparation_p95_seconds, target_coverage_seconds))
```

Clamp the result to the approved limits.

Account for both queued and actively preparing payloads. Reserve
memory before expanding preparation. Include image buffers,
encoded image data and provider request construction.

If a single valid group exceeds the queue budget, use the existing
direct preparation path when host safety permits.

### 7.3 Shared preparation

Prepare the photographs in a group once where practical.

Allow Luna and Meta to share identical verified image bytes.

Construct provider-specific request representations as needed.

Avoid retaining duplicate copies of the complete historical
sourcebook for every prepared group.

Release temporary buffers promptly after dispatch or eviction.

Rebuild an evicted group from its approved inputs and verify the
same hashes before using it.

### 7.4 Admission and authority

Preparation does not authorize an external request.

A prepared group must pass the existing dispatch checks immediately
before transmission.

These include:

- Current writer ownership.
- Approved level and photographic group.
- Original photograph integrity.
- Filename and people metadata bindings.
- Prompt and context integrity.
- Existing responses and outstanding requests.
- Provider health and cache state.
- Spending, reservation and retry allowances.

The journal must record the required reservation and send intent
before a request leaves the computer.

Preparing a group must not create additional financial liability.

A previously funded group retains its existing reservation.

### 7.5 Queue priority

Preserve existing mandatory recovery and cache-probe priorities.

Within eligible work, prefer:

1. A missing reading that completes an existing pair.
2. Previously reserved work.
3. Eligible recovery work.
4. Fresh photographic groups.

Prevent starvation of ordinary groups and respect the existing
ordering policy within each priority.

Allow the faster provider to complete its work independently.

## 8. Granular service recovery

### 8.1 Current behavior

Photo Select already isolates some individual service failures.

Closely spaced transport failures can still cause a provider to
stop admitting new work until all outstanding calls finish and its
recovery conditions are met.

For requests lasting several minutes, this can create substantial
periods of reduced throughput.

### 8.2 Proposed recovery states

Maintain independent health state for each provider.

| State | Behavior |
| --- | --- |
| Healthy | Admit work within approved capacity. |
| Degraded | Reduce new admissions while preserving healthy work. |
| Paused | Stop new admissions for the affected provider. |
| Probing | Admit a bounded number of eligible requests. |
| Recovering | Restore concurrency gradually after verified success. |
| Held | Await required reconciliation or authorization. |

```mermaid
stateDiagram-v2
    [*] --> Healthy
    Healthy --> Degraded: Recoverable failures
    Degraded --> Healthy: Sustained successful readings
    Degraded --> Paused: Persistent failures
    Healthy --> Paused: Explicit provider restriction
    Paused --> Probing: Eligible recovery deadline
    Probing --> Recovering: Verified success
    Probing --> Paused: Recoverable failure
    Recovering --> Healthy: Sustained recovery
    Recovering --> Degraded: Renewed failures
    Healthy --> Held: Integrity or authority failure
    Degraded --> Held: Integrity or authority failure
    Paused --> Held: Recovery exhausted
    Held --> Probing: Authorized reconciliation
```

### 8.3 Failure classification

Apply existing mandatory restrictions before considering adaptive
recovery.

| Failure | Response |
| --- | --- |
| Isolated connection interruption | Preserve liability and isolate the affected request. |
| Isolated HTTP 5xx | Preserve evidence and apply eligible group recovery. |
| Several transient failures amid healthy completions | Enter degraded operation. |
| Sustained service failure | Pause the affected provider and apply backoff. |
| Explicit rate limit | Respect provider throttling and deadlines. |
| Confirmed Flex capacity refusal | Preserve existing bounded Flex recovery. |
| Cache reuse below the required threshold | Follow RFC 0030. |
| Invalid photographic decisions | Preserve the response and apply approved ballot recovery. |
| Authentication or billing failure | Preserve the existing mandatory stop or deferral behavior. |
| Certificate, ownership or input-integrity failure | Stop affected dispatch and require reconciliation. |
| Exhausted spending or retry authority | Admit no additional unfunded requests. |

A failure without a verified response remains financially
uncertain until reconciled.

### 8.4 Adaptive service health

Evaluate an initial rolling window of 100 completed attempts per
provider, with a secondary short-duration failure detector.

Proposed starting thresholds:

| Condition | Action |
| --- | --- |
| One isolated transient failure with recent successes | Isolate the request. |
| Two transient failures within 60 seconds with continuing verified success | Reduce current admission capacity by 25%. |
| Failure rate of 5% or greater over at least 20 outcomes | Reduce current admission capacity by 50%. |
| Failure rate of 15% or greater over at least 20 outcomes | Enter service backoff. |
| Five consecutive transient failures | Enter service backoff. |
| No recent evidence of healthy service during a failure burst | Enter service backoff. |

Apply the strongest applicable action.

Limit repeated contraction to one adjustment per measurement
window unless a mandatory stop condition occurs.

Base reductions on demonstrated operating concurrency rather than
the configured maximum.

For example, if 120 requests are operating successfully under a
2,000-worker ceiling, a 25% reduction targets 90 concurrent
requests.

Allow excess requests already in flight to finish.

During degraded operation, continue admitting eligible work within
the reduced capacity.

Restore capacity gradually after verified successful responses.

Record all transitions and their supporting measurements.

### 8.5 Retry policy

Preserve existing retry authorization and accounting.

- Recover valid decisions from saved responses first.
- Preserve unresolved charges.
- Respect individual request eligibility.
- Respect Retry-After and existing recovery deadlines.
- Preserve cumulative retry counts across restarts.
- Never retry a verified reading.
- Never repeat an uncertain reading without applicable authority.
- Never reset an exhausted allowance through a worker change.

The adaptive controller cannot grant itself additional retries.

A healthy provider may continue working independently while its
peer recovers.

## 9. Worker allocation

The photographer retains the familiar worker setting.

```bash
--workers 10
```

Or:

```bash
--workers 2000
```

The value establishes the maximum shared provider concurrency.

The scheduler determines the sustainable operating allocation
within that ceiling.

Local preparation remains separately bounded and scales down for
small worker settings.

The effective provider concurrency is constrained by:

```text
effective_concurrency = min(
    user_worker_ceiling,
    provider_allowance,
    measured_service_capacity,
    host_resource_capacity,
    eligible_funded_work
)
```

When one provider finishes its available work, the remaining
provider may use available shared capacity within its own limits.

An exhausted provider queue must not reduce the other provider's
ability to continue.

## 10. Terminal experience

Preserve the existing photographic discussion, additional
curators, decisions and reasons.

Add a compact performance summary to the existing progress output.

Illustrative output:

```text
LEVEL 002                                      69.4% complete
89,360 / 128,759 photographs filed

Throughput          4,760 photographs/hour
Estimated remaining 8h 17m at recent pace
Keep share          81.7%

Workers             2,000 available
Luna Max            120 in flight
Meta Xhigh          14 held · ordinary queue complete

Preparation         8 active · 4 ready
Prepared memory     84 / 256 MiB
Cache reuse         100.0%
Service health      Healthy

Primary constraint  Image preparation
Retries             2,581 / 4,000
```

These preparation and projected values illustrate the proposed
interface.

Report confirmed estimated charges, outstanding reservations
and projected costs separately.

Show the reason when the system operates below the configured
worker ceiling.

Possible explanations include:

- Preparing photographs.
- Waiting for provider responses.
- Recovering from transport failures.
- Respecting a provider deadline.
- Protecting cache reuse.
- Reducing local memory pressure.
- Waiting for spending capacity.
- Reconciling incomplete decisions.
- Completing the remaining photographic groups.

Identify a primary constraint only when measurements support it.

Otherwise display multiple contributing conditions or
"insufficient evidence."

Maintain readable output in small terminal windows.

Avoid rendering thousands of individual progress bars.

## 11. Performance measurements

Collect aggregate measurements without including private
photographs, names, correspondence or request contents.

### Local preparation

- Groups prepared per second.
- Preparation latency at p50, p95 and p99.
- Time spent reading, verifying, rendering and encoding.
- Ready queue depth and retained bytes.
- Preparation work discarded or rebuilt.
- Time eligible provider slots waited for local preparation.

### Provider performance

- Requests admitted per minute.
- Verified responses per minute.
- Response latency at p50, p95 and p99.
- Active and permitted concurrency.
- Failures by category.
- Time in each health state.
- Cache creation and reuse.
- Time recovering from service interruptions.

### Photographic performance

- Correctly filed photographs per hour.
- Completed paired groups per hour.
- Keep and aside shares.
- Groups awaiting a second reading.
- Outstanding reconciliation holds.
- Estimated time remaining.
- Estimated cost per correctly filed photograph.

Use wall-clock time, including preparation and recovery periods,
for end-to-end throughput.

Distinguish time with occupied preparation slots from time when
preparation actually prevents a dispatch.

## 12. Experimental evaluation

Evaluate all eight combinations of the three improvements.

| Experiment | Adaptive preparation | Granular recovery | Prepared queue |
| --- | --- | --- | --- |
| A | Off | Off | Off |
| B | On | Off | Off |
| C | Off | On | Off |
| D | Off | Off | On |
| E | On | On | Off |
| F | On | Off | On |
| G | Off | On | On |
| H | On | On | On |

Use identical synthetic photographic groups, recorded timing
distributions, deterministic failure schedules and simulated
provider responses.

Test each combination with:

- 10 workers.
- 64 workers.
- 256 workers.
- 1,000 workers.
- 2,000 workers.

Run the request-equivalence test in §15.1 across all 40 combinations
before using performance measurements to recommend a configuration.

Include at least the following workloads:

1. Both providers healthy.
2. Luna substantially slower than Meta.
3. Meta substantially slower than Luna.
4. One provider already finished.
5. Intermittent transport failures.
6. Closely clustered transport failures.
7. Sustained service outage.
8. Cache reuse failure.
9. Limited available host memory.
10. Heavy simultaneous desktop activity.
11. A nearly completed level.
12. An interrupted and resumed level.

Run multiple independent simulations per configuration.

Compare throughput, memory, responsiveness, cost exposure,
reconciliation holds and recovery time.

Report uncertainty and the interaction between improvements.

Use a Pareto frontier to identify configurations offering useful
trade-offs between throughput, computer responsiveness, reliability
and cost.

Simulation results establish expected behavior under the modeled
conditions. Confirm performance on ordinary authorized production
work before claiming a real-world speedup.

## 13. Performance objectives

The initial engineering targets are:

| Metric | Target |
| --- | --- |
| Correctly filed photographs per hour | At least 2× observed baseline |
| Time lost to recoverable service pauses | Reduce by at least 75% |
| Dispatch time lost to preparation | Below 5% during healthy sustained operation |
| Duplicate verified readings | Zero |
| Incorrect photographic filings | Zero |
| Unauthorized external requests | Zero |
| Lost accepted decisions | Zero |
| Spending limit violations | Zero |
| Cache protection regressions | Zero |
| Request body mismatches against the frozen baseline | Zero |

The throughput targets are objectives for evaluation.

Correctness, authority and financial limits remain mandatory
regardless of achieved throughput.

## 14. Implementation boundaries

### Existing components

| Component | Responsibility |
| --- | --- |
| `src/pair/queues.js` | Coordinate preparation, admission and recovery. |
| `src/pair/groupCheck.js` | Replace fixed local preparation concurrency. |
| `src/pair/plan.js` | Preserve deterministic group construction. |
| `src/pair/inputs.js` | Preserve image integrity and collect preparation timings. |
| `src/pair/dispatch.js` | Preserve final checks, reservations and send intents. |
| `src/core/pairRecovery.js` | Extend independent service health behavior. |
| `src/core/pairAllocation.js` | Coordinate provider capacity allocation. |
| `src/pair/cacheRecovery.js` | Preserve existing cache recovery authority. |
| `src/pair/journal.js` | Preserve durable operational evidence. |
| `src/pair/runner.js` | Integrate status, restart and level closure. |

### Proposed components

| Component | Responsibility |
| --- | --- |
| `src/core/preparationPolicy.js` | Pure preparation capacity decisions. |
| `src/core/serviceHealth.js` | Pure service health transitions. |
| `src/pair/preparedQueue.js` | Bounded, disposable prepared groups. |
| `src/pair/performance.js` | Aggregate measurements and terminal reporting. |
| `tests/fixtures/pairedThroughput.js` | Deterministic workload simulation. |
| `tests/pairRequestEquivalence.test.js` | Offline comparison of each provider's serialized requests against its frozen baseline. |

Keep policy functions independent of network and filesystem I/O.

Inject time, resource measurements and service outcomes into
the controllers.

## 15. Acceptance tests

| Scenario | Required result |
| --- | --- |
| Same approved inputs across configurations A–H and all five worker ceilings | Every expected provider request matches its frozen baseline byte for byte under §15.1. |
| Four preparation slots are insufficient | Expand when measurements support expansion. |
| More preparation workers reduce throughput | Return to the better measured configuration. |
| Ready queue reaches its byte limit | Stop speculative preparation without losing work. |
| Two providers request the same group | Share validated preparation where possible. |
| A prepared photograph changes | Reject stale input before dispatch. |
| One request loses its connection | Preserve liability and continue eligible healthy work. |
| Several requests fail while others succeed | Reduce admission without unnecessary full interruption. |
| Sustained outage | Back off and recover through bounded probes. |
| Explicit provider deadline | No affected request before the deadline. |
| Cache reuse falls below 95% where required | Execute RFC 0030 unchanged. |
| Provider billing restriction | Preserve existing mandatory restrictions. |
| Retry allowance exhausted | No additional unauthorized reading. |
| One provider completes early | Continue the remaining provider independently. |
| Control-C with prepared groups | Discard disposable buffers and preserve durable state. |
| Crash following a recorded send intent | Preserve uncertainty and prevent duplicate submission. |
| Interrupted physical filing | Recover from durable decisions without another reading. |
| Worker ceiling drops to ten | Drain excess work and respect the new ceiling. |
| Terminal window is small | No uncontrolled blank-line scrolling. |
| Last group enters recovery | Wake at the correct deadline and avoid premature completion. |
| All remaining photographs advance | Complete the selection under existing rules. |
| All remaining photographs go aside | Complete the selection under existing rules. |

Regression tests must exercise the real scheduler, journal replay,
budget checks and physical filing against temporary synthetic
fixtures.

### 15.1 Mandatory request-equivalence test

**Any discrepancy blocks rollout**, regardless of throughput gains.

1. **Freeze the baseline before implementation.** Use a pinned,
   reviewed pre-change release to produce separate Luna and Meta
   reference bodies for synthetic fixtures. Record the release,
   fixture version, byte length and SHA-256 for each reference.
   Never regenerate the references from the candidate during a test.
2. **Exercise the real send path offline.** Use synthetic images,
   semantic filenames, historical label bindings, people tags that
   add a curator, a frozen sourcebook and the approved model settings.
   Exercise the scheduler, request builder and provider serializers.
   Substitute a recording fetcher at the last network boundary.
   Disable real network access and use dummy credentials.
3. **Match logical requests.** Use the frozen level, group identity,
   provider, request kind and authorized attempt to match each send
   to its expected reference. Compare Luna with Luna and Meta with
   Meta. Dispatch and completion order may vary. The order of the
   photographs inside each request must stay fixed.
4. **Compare the complete body.** Capture the exact UTF-8 bytes
   passed to the fetcher. Compare them directly, byte for byte,
   without parsing, sorting, reserializing or omitting fields.
   Check the destination and HTTP method separately. Transport
   headers and scheduler timestamps outside the body are excluded.
   Keep the existing request-hash checks in place.
5. **Check coverage.** For each fixture account for every expected
   reading. A verified or adopted vote requires zero new sends.
   A permitted retry must match its approved reference. Use the
   fixture's recovery policy to check which attempts are allowed.
   Fail on a missing required request, an unexpected or duplicate
   send, a missing reference, or an untested configuration.
6. **Prove the test can fail.** Inject a one-byte change after
   request construction, swap two photographs, omit a tagged
   curator, drop a required send and duplicate a send. Each fault
   must fail independently. Reversing only the completion order
   must pass. Repeat after queue eviction and restart.

Report configuration, worker count, provider, synthetic fixture ID,
expected and observed lengths and digests, and the first differing
byte offset where applicable. Keep credentials and body contents
out of failure logs. A failed or incomplete comparison blocks the
production upgrade. A change to the editorial inputs requires a
separate decision and a newly reviewed baseline.

## 16. Backward compatibility

The ordinary photographer command remains unchanged.

Introduce an optional proposed setting:

```bash
--throughput-policy adaptive
```

And a conservative fallback:

```bash
--throughput-policy classic
```

Classic preserves the existing scheduling behavior.

Adaptive enables the three improvements described in this RFC.

During evaluation, expose independently selectable experimental
features through the private plan.

Existing approved plans retain their original settings until a
reviewed upgrade.

Single-model operation remains compatible. Initial implementation
targets the automatic paired selection system.

After successful validation, consider adaptive operation as the
default for newly approved compatible runs.

## 17. Restart and recovery

A performance upgrade must preserve:

- Existing project and working directory.
- Current level.
- Archive membership and image identities.
- Completed and adopted provider readings.
- Outstanding request histories.
- Existing reservations and cumulative spending.
- Retry usage and deadlines.
- Cache recovery allowances.
- Existing photographs in keep and aside folders.
- Approved provider and editorial settings.

On shutdown:

1. Stop admitting new work.
2. Stop speculative preparation.
3. Let active requests drain where possible.
4. Preserve accepted responses and financial uncertainty.
5. Discard uncommitted prepared buffers.
6. Record the stopped journal position.

On resume:

1. Verify ownership and the stopped journal position.
2. Reconcile existing evidence.
3. Restore service restrictions and deadlines.
4. Rebuild eligible preparation queues.
5. Start conservatively and expand from verified results.
6. Continue from the next eligible photographic group.

No restart may silently reset limits or repeat completed readings.

## 18. Rollout

### Phase 1 — Instrumentation

Measure the existing implementation without changing its
scheduling decisions.

Establish a reproducible baseline for local preparation,
provider recovery and correctly filed photographs per hour.

Freeze the provider-specific request bodies described in §15.1
before changing any production code.

### Phase 2 — Offline evaluation

Implement the deterministic scheduler simulation.

Run the eight experimental configurations across worker ceilings
and failure scenarios.

Reject any configuration that violates a mandatory invariant.

### Phase 3 — Adaptive preparation

Introduce bounded preparation expansion and contraction.

Measure host responsiveness and actual preparation throughput.

### Phase 4 — Prepared queue

Introduce the bounded queue and shared preparation.

Verify memory behavior, eviction, admission checks and restart.

### Phase 5 — Granular recovery

Introduce independent service degradation and recovery.

Replay observed transport-failure patterns and sustained outages.

### Phase 6 — Integrated production evaluation

Require a passing §15.1 report for both providers across all 40
configuration and worker combinations on the candidate release.
A missing or failed check blocks the upgrade.

Use a reviewed upgrade of the existing stopped selection.

Continue ordinary authorized work without manufacturing additional
paid requests for the benchmark.

Compare actual throughput, cost, responsiveness and error rates
against the established baseline.

### Phase 7 — Default adoption

Adopt the simplest configuration that demonstrates sustained
performance improvement while satisfying every mandatory invariant.

## 19. Rollback

Allow a compatible release to return to classic scheduling.

Preserve all journal records, approved limits, accepted responses,
uncertain charges, photographic decisions and physical filing.

A rollback must understand every durable record written by the
adaptive implementation.

Never restore an older journal over newer accepted work.

## 20. Documentation and evaluation artifacts

Update the following during implementation:

- Paired selection specification.
- Worker allocation specification.
- Service recovery specification.
- Preparation and memory policy.
- Paired selection operator skill.
- Recovery and restart operator skill.
- Performance evaluation fixtures.
- Knowledge wiki architecture graph.
- Terminal reporting documentation.
- Reviewed upgrade and rollback procedure.

Record experimental results, including unsuccessful configurations,
so future maintainers can repeat the evaluation as hardware,
providers and models change.

## 21. Definition of done

Every required request-equivalence check passes against the frozen
pre-change release, including the negative controls in §15.1.

Photo Select can sustain a long-running photographic selection
through ordinary variations in host capacity, preparation speed,
provider latency and recoverable transport failures.

The photographer supplies an available worker ceiling.

Photo Select discovers how to use that capacity effectively while
preserving the photographic process, the physical archive, the
financial agreement and the ability to resume.

The photographer can leave the selection running overnight,
return to the terminal and understand both what the curators
have decided and how efficiently the work is progressing.
