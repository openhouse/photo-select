# photo‑select

Read the [Knowledge Wiki](wiki/index.md) and [RFC 0013](docs/rfcs/0013-hosted-open-weights.md)
for the MiMo providers, their synthetic evals, and bounded live evidence.
Broader editorial reliability and measured savings remain pending.

[Compare recall, review workload and cost](wiki/model-comparison.md) across
44 settings on 160 photographs and ten settings on 500 shared photographs.
Run `npm run study:expanded -- --out ./expanded-results` to open the charts
offline in `expanded-results/index.html`. The [historical study](evals/model-study/README.md)
preserves the original 24 settings and independent repeats. See the
[study and Anthropic operator guide](docs/specs/anthropic-study.md) before any
remote action.

[Which photographs survive a second opinion?](wiki/multiround.md) Compare
[6,162 simulated schedules](docs/specs/multiround-study.md) offline.
[RFC 0020](docs/rfcs/0020-multiround-selection.md) proposes a blind regrouping trial.

[Plan the new provider comparison](docs/specs/frontier-study.md) for Meta, Google, DeepSeek
and the two held Mistral previews. Check which keys are present locally with
`./photo-select-here.sh study credentials`. The study command remains isolated from production.

[Start or resume the same two readers](docs/specs/paired-command.md) with
`--second-model muse-ember-1.1 --second-reasoning-effort xhigh --selection union`
alongside Luna Max. Add `--preflight` to inspect the route without spending.
Existing single-model invocations keep their original behavior.

[Pair Luna Max with Meta Xhigh](docs/specs/luna-meta-v2.md) on the same groups.
Run `./photo-select-here.sh pair audit --dir "$SOURCE" --legacy` for a local
observation. After a graceful handoff, use a private policy for v2. Each provider
can finish first. Both votes must verify before the next level. Receipts stay in
a separate workspace. [Existing v1 plans](docs/specs/luna-meta.md) keep their
original behavior. See the [operator guide](skills/verify-luna-meta/SKILL.md)
for independent pilot, billing and editorial checks before a full launch.

[Use the paired working folder](docs/specs/paired-finder.md) to watch the cut in Finder.
Photographs awaiting decisions sit directly in the active folder.
`_level-001` preserves every incoming photograph. As each group finishes,
one keep vote moves a photograph to `_keep` and two aside votes move it
to `_aside`. After a complete mixed cut, `_keep` itself becomes the next
working folder. [Follow one photograph through two levels](wiki/pair-finder.md).

A command‑line workflow that **selects up to 10 random images (four for DeepInfra), asks a vision model which to “keep” or “set aside,”
moves the files accordingly, and then recurses until a directory is fully triaged.**

You can run sessions through these hosted providers:

- **Anthropic (`anthropic`)** — preview local selection with `--preflight`. Choose direct Messages or Message Batches explicitly.
- **Realtime (`openai`)** – submit a request and stream the reply immediately.
- **Hosted open weights (`deepinfra`)** – submit a validated MiMo request with a
  private journal and conservative holds when a request's outcome is uncertain.
- **Xiaomi direct (`xiaomi`)** – use MiMo V2.6 Pro with up to ten images per
  request, JSON object mode and the same local reply checks and private journal.
- **Batch (`openai-batch`)** – enqueue the session as a single JSONL line for the OpenAI Batch API,
  then collect the minutes/decisions once the job completes (typically inside the 24‑hour window).
  Batch offers separate rate limits and lower per-token pricing than realtime calls.

---

## Requirements

- Node 20+
- Git for the DeepInfra and Xiaomi providers' private receipt journals.
- A credential for the selected hosted provider: `OPENAI_API_KEY` for OpenAI,
  `DEEPINFRA_API_KEY` for DeepInfra, or `MIMO_API_KEY` for Xiaomi.
  `--api-key` is OpenAI-only.
  ```bash
  export OPENAI_API_KEY="sk‑..."
  ```

* macOS, Linux, or Windows‑WSL (uses only cross‑platform Node APIs)

## Installation

```bash
cd photo-select
nvm install   # obeys .nvmrc (Node 20.x)
nvm use
```

### 2  Configure your API key

1. Copy the template:

   ```bash
   cp .env.example .env
   ```

2. Paste your real key in `.env`:

   ```dotenv
   OPENAI_API_KEY=sk-...
   ```

No need to `export` the key in every shell—`dotenv` loads it automatically.

### 3  Install dependencies

```bash
npm install
chmod +x src/index.js    # fix permission error when running with npx
```

Invoke the CLI from the project directory using `npx`:

```bash
npx photo-select \
  [--dir /path/to/images] \
  [--provider openai|openai-batch|ollama|deepinfra|xiaomi] \
  [--model qwen2.5vl:32b] \
  [--api-key sk-...] \
  [--context /path/to/context.txt]
```

You can also install globally with `npm install -g` to run `photo-select` anywhere.

## Usage

```bash
# run from the project directory
npx photo-select --provider openai --model gpt-4o [other flags]
# enqueue a batch job for the current level
npx photo-select --provider openai-batch --model gpt-5 [other flags]
# or, if installed globally:
photo-select --provider ollama --model qwen2.5vl:32b [other flags]
```

### MiMo V2.6 Pro on DeepInfra

With `DEEPINFRA_API_KEY` already set in your shell, run:

```bash
node src/index.js --provider deepinfra \
  --model XiaomiMiMo/MiMo-V2.6-Pro \
  --reasoning-effort auto --workers 1 \
  --dir "/path/to/copied-photos" --no-recurse
```

This submits photographs to DeepInfra and may incur charges. The adapter uses
the official HTTPS endpoint, strict JSON Schema, local validation and one JSON
repair. `auto` preserves the provider's default reasoning behavior; explicit
effort settings are rejected until MiMo support is verified. DeepInfra does not
support this project's `--github-all` or `--knowledge-*` modes. The adapter has
synthetic tests and a [six-photo live pilot](evals/reports/deepinfra-real-photo-pilot-2026-10-26.json).
DeepInfra accepts at most four images per request; the CLI splits larger sets
into complete batches. The pilot completed with one contract repair and exposed
unsupported narrative claims and broken notebook links. Review its output before
using selections. Comparative cost savings remain unmeasured.

The private journal persists across runs. For photos on a macOS external volume,
it defaults to `<volume>/.photo-select/hosted/source-<hash>`; otherwise it uses
`~/.photo-select/hosted/source-<hash>`. The hash identifies the canonical source
directory path. Set `PHOTO_SELECT_HOSTED_BASE` to choose a private base directory
outside any Git checkout. The CLI prints the journal's location. Each terminal
receipt commits response JSON and the updated notebook together in its private
Git repository.

Resume by rerunning against the same source directory and settings. Held or
incomplete requests stop for review; completed receipts are reused without a new
submission. Partial file moves require reconciliation with the private receipt.
DeepInfra currently requires one worker and fixed concurrency. Adaptive workers,
`--retry-needs-review`, and explicit verbosity settings are unsupported.

### MiMo V2.6 Pro directly from Xiaomi

Set `MIMO_API_KEY` in your shell or repository `.env`. Keep `CURATORS` set to
your existing comma-separated list of 17 names, without changing their spelling.
From your image directory, run:

```bash
"/path/to/photo-select/photo-select-here.sh" --provider xiaomi --model mimo-v2.6-pro \
  --batch-size 10 --workers 1 --reasoning-effort auto \
  --curators "$CURATORS" --field-notes --target-level-size 10
```

The launcher loads the repository `.env` while retaining your current directory
as the photo source. `--dir "/path/to/photos"` selects another directory.
An installed `photo-select` command also works when `MIMO_API_KEY` is exported
in your shell. Add your existing `--context` and `--prompt` flags
when you use them. `--batch-size 10` controls images per request independently
of workers. `--target-level-size 10` retains its existing meaning: finish each
level and continue refinement until a completed level has at most ten photos.
Repeated photo tags can append additional fictional curator lenses to a batch.

This provider submits photographs to `https://api.xiaomimimo.com/v1` using only
`MIMO_API_KEY`. It uses `json_object` with local validation and one repair;
server-side JSON Schema enforcement is not requested. It supports `auto`
reasoning and the normal image/field-note workflow. GitHub tools, knowledge modes,
automatic `--retry-needs-review` and explicit verbosity are unsupported.
The journal and conservative resume holds described above apply, with separate
provider identity. The earlier [private-harness pilot](evals/reports/xiaomi-direct-compatibility-pilot-2026-10-26.json)
remains historical compatibility evidence; it is not a live test of this CLI
implementation. See the [Xiaomi runtime profile](evals/xiaomi-open-weights.json).
A separate v2 [normal-launcher test](evals/reports/xiaomi-cli-real-photo-pilot-2026-10-26.json)
completed ten-photo triage and field notes with all 17 supplied names: two valid
replies without repair, eight keeps and two asides. Working-copy moves, notebook
links and the private audit commit were verified. An earlier candidate was held
after two invalid replies; its receipt is preserved. This bounded test used a
short test brief and one nonrecursive level; broader editorial acceptance remains
pending.

For parallel selection with an adaptive ceiling of 50 workers, omit `--field-notes`:

```bash
"/path/to/photo-select/photo-select-here.sh" --provider xiaomi --model mimo-v2.6-pro \
  --batch-size 10 --workers 50 --adaptive-workers --adaptive-min-workers 1 \
  --reasoning-effort auto --curators "$CURATORS" --target-level-size 10
```

Adaptive mode starts at the selected minimum and grows after two consecutive
valid replies, up to `--workers`. Omit `--adaptive-workers` for a fixed ceiling.
Worker bounds are 1–50. One shared admission pool covers every request, including
repairs and Act II. These are local limits; actual Xiaomi account capacity at
50 simultaneous requests has not been verified. Rate-limit, billing and ambiguous
transport failures hold the run without automatic resubmission. Fatal holds stop
queued requests while active requests finish preserving their receipts.

With `--field-notes`, whole batch sessions run serially to preserve cumulative
notebook updates. The CLI logs this constraint even when you request more workers.
The earlier one-worker live test does not establish parallel reliability or
capacity; parallel behavior is checked with substituted transport in local tests.

A [bounded capacity test](evals/reports/xiaomi-parallel-capacity-pilot-2026-10-26.json)
verified two overlapping hosted requests with ten images each and no repair.
A separate adaptive run grew its target from one to two and recovered two
contract repairs. These runs reused ten inspected derivatives as 20 and 40
working copies, with 17 exact curator names and a short test brief. They do not
verify a hosted quota of fifty or editorial reliability.

Run `photo-select --help` to see all options.

### Local OpenAI Batch and GPT-6.3 Astra

The checkout launcher uses the local source. Append `--preflight` for a read-only
estimate before committing a large collection.

```sh
./photo-select-here.sh --dir "/path/to/working copies" --provider openai-batch \
  --model gpt-6.3-astra --reasoning-effort xhigh --workers 20 --verbose \
  --context "/path/to/context.md" --curators "First reader, Second reader" --preflight
```

Removing `--preflight` starts paid work and moves working files. The preview
estimates only shared prefix costs on the initial level. See [RFC 0016](docs/rfcs/0016-openai-model-upgrade.md)
and the [operator guide](wiki/openai-batch.md). This applies to local context,
without `--github-all`. Astra 6.3 and the 6.2 Astra and Sol models use queued
Batch Responses. Cacheable groups on eligible older models can use Flex.
The running command polls for results. On interruption keep the private
`.batch` directory. A cache miss or uncertain submission can halt progress.
Run `npm run evals:openai-upgrade` for the offline regression suite.

For a local `gpt-6.2-sol` trial, add `--sol-paired-probe --preflight` to see
the risk of three prefix writes. With the opt-in flag, two real photo groups
can test reuse together after the seed. Both must pass independently. Each
can incur a full write. See the [Sol checks](wiki/openai-batch.md#sol-paired-probe).
The default check still uses one request.

The Ollama provider uses the official `ollama` JavaScript library. Images are
sent by file path so no base64 encoding step is required.

### Gears & durable state

Each recursion level stores its provider “gear” in
`<level>/.photo-select/gear.json`. Switch gears without restarting by running:

```bash
photo-select gear openai        # realtime
photo-select gear openai-batch  # batch
```

In-flight sessions finish on the gear they started with. Batch mode writes
JSONL inputs, tickets, and results to `<level>/.photo-select/` alongside the
minutes/decisions files so you can pause, resume, or audit progress later.

To check progress or apply finished jobs manually:

```bash
photo-select batch watch --dir /path/to/story   # poll & apply results
photo-select batch ls                           # list known batch jobs
photo-select batch cancel <batch_id>            # best-effort cancel
photo-select probe --n 3                        # realtime, read-only tasting
```

Batch-specific environment variables mirror these flags:

- `PHOTO_SELECT_BATCH_CHECK_INTERVAL_MS` – override the polling cadence.
- `PHOTO_SELECT_BATCH_MAX_IN_FLIGHT` – cap concurrent batch jobs per level.
- `PHOTO_SELECT_BATCH_SQLITE=1` – ensure the per-level SQLite ledger is created.

### photo-select-here.sh

If you keep the repository cloned on your system, the `photo-select-here.sh`
script lets you run the CLI on whatever directory you're currently in without
typing `--dir` each time. Call it with the path to the script:

```bash
/path/to/photo-select/photo-select-here.sh [photo-select flags]
```

The script automatically:

1. Loads `nvm` and uses the Node version defined in `.nvmrc` if available.
2. Runs `npx photo-select` inside the repo.
3. Sets `--dir` to your current working directory unless you specify it
   explicitly.

### demote-thumb.js

Run `node scripts/demote-thumb.js <file> <image>` to convert an embedded
thumbnail to a plain link inside a Markdown file. The tool also appends
`~ Demoted: <image>` to the `Δ‑Summary` block, creating it if missing.

This helps you stay within the three‑thumbnail budget when curating notes.

All CLI flags—including `--api-key`, `--model`, and `--no-recurse`—can be passed
through to the script unchanged.

### Flags

| flag       | default                      | description                                     |
| ---------- | ---------------------------- | ----------------------------------------------- |
| `--dir`    | current directory            | Source directory containing images              |
| `--prompt` | `prompts/default_prompt.txt` | Path to a custom prompt file                    |
| `--provider` | `openai` | `openai`, `openai-batch`, `ollama`, `deepinfra`, or `xiaomi` |
| `--model`  | *(auto)* | Model id for the provider. DeepInfra defaults to `XiaomiMiMo/MiMo-V2.6-Pro`; Xiaomi to `mimo-v2.6-pro`. |
| `--batch-size` | provider default | Images per request, independent of workers. Xiaomi accepts 1–10; DeepInfra accepts 1–4. |
| `--api-key` | *(unset)*                  | OpenAI API key. Overrides `$OPENAI_API_KEY`. |
| `--ollama-base-url` | `http://localhost:11434` | Ollama host URL |
| `--curators` | *(unset)* | Comma-separated list of curator names used in the group transcript |
| `--context` | *(unset)* | Text file with exhibition context for the curators |
| `--verbosity` | `high` | Verbosity for GPT-5 models (`low`, `medium`, `high`) |
| `--reasoning-effort` | provider default | OpenAI reasoning effort; DeepInfra and Xiaomi currently accept `auto` only. |
| `--no-recurse` | `false` | Process only the given directory without descending into `_keep` |
| `--target-level-size` | *(unset)* | Continue recursive refinement until a completed `_level-*` contains at most this many source photos |
| `--retry-needs-review` | `false` | Automatically retry held `NEEDS_REVIEW` files without restarting the CLI |
| `--needs-review-retries` | `2` | Maximum automatic repair passes per `_level-*` when retries are enabled |
| `--refresh-people-index` | `false` | Rebuild Photo Filter’s index before the first selection snapshot |
| `--people-policy <path>` | unset | Apply exact exclusions or aliases from an owner-only JSON file |
| `--parallel` | *(deprecated)* | Maps to `--workers` and prints a warning |
| `--field-notes` | `false` | Enable notebook updates via field-notes workflow |
| `--verbose` | `false` | Print extra logs |
| `--save-io` | `false` | Save prompts and responses for debugging |
| `--update [bool]` | `true` | Verify the archive and reuse unchanged files. `false` requests a refresh |
| `--force-rebuild` | `false` | Request an explicit refresh while preserving displaced versions and checking receipts |
| `--stage-concurrency` | *(unset)* | Override filesystem staging concurrency (`PHOTO_SELECT_STAGE_CONCURRENCY` / `PHOTO_SELECT_FS_CONCURRENCY`) |
| `--workers` | *(unset)* | Max number of concurrent sessions. For batch, this caps in-flight jobs per level |
| `--batch-check-interval` | `60s` | Poll cadence for `photo-select batch watch` |
| `--batch-window` | `24h` | Completion window requested for batch jobs |
| `--model-fallback` | *(unset)* | Fallback model if the chosen one is not batch-eligible |

People tagged in two or more photos within a batch are automatically appended to its curator roster, ordered by their last appearance. This also applies with `--github-all`; the expanded roster and per-photo tags are retained in the private request audit, and `--verbose` lists additional curators. The configured Photo Filter metadata service must be available. All GitHub-mode voices, including tagged people, are fictionalized lenses.
Names from the per‑photo metadata API are passed through verbatim—parentheses, plus signs, and other punctuation are preserved. This may produce duplicates relative to CLI‑supplied names (e.g., `Beata` and `Beata (Kendell + Mandy cabin neighbor)`); the model is instructed to use the shortest variant for speaker labels.

Set `PHOTO_SELECT_IDENTITY_POLICY=canonicalize` to enable the older normalization/alias behaviour, though the default (`passthrough`) is recommended.

When `--field-notes` is enabled, the tool initializes a git repository in the target directory if one is absent and commits each notebook update using the model's commit message. During the second pass the prompt includes the two prior versions of each notebook and the commit log for that level so curators can craft a self-contained update.

See [docs/field-notes.md](docs/field-notes.md) for a description of how the notebook system works.

### Increasing memory

The Node.js heap defaults to about 4 GB. Large runs with `--parallel` or `--workers` greater than 1
may exhaust that limit. Set `PHOTO_SELECT_MAX_OLD_SPACE_MB` to allocate more memory:

```bash
PHOTO_SELECT_MAX_OLD_SPACE_MB=8192 \
  /path/to/photo-select/photo-select-here.sh --workers 10 --api-key sk-...
```

The value is passed directly to `--max-old-space-size`, so adjust it to match your
available RAM.

#### Resume semantics

On restart Photo Select checks every eligible working file against its level
archive before curation. A previous `.ok`, matching filenames or matching dates
alone cannot authorize reuse. For local Flex selections, an unresolved earlier
request can stop the run **before** archive staging. Reconcile tickets before
switching versions. Keep one selection process in charge of moving files.

On macOS, eligible APFS pairs can reuse verified hashes while the file identities
and write generations still match. Each affected group gets fresh SHA-256 reads
of both copies before processing. Set `PHOTO_SELECT_FULL_VERIFY=1` to read all
bytes at startup, including when you suspect disk trouble. See the
[verification contract](docs/specs/apfs-clone-materialization.md#restarting-a-selection).

Older levels lack generation evidence. To prepare it ahead of a planned restart,
run this optional command from the checkout. Supply the archive directory.
It reads the remaining pairs and writes only private cache keys outside the
selection. It can cause substantial disk traffic. It never contacts a provider,
moves files, clears requests or launches the selection.

```sh
node scripts/prepare-archive-resume.mjs "/path/to/project/_level-001"
```

Use the same absolute paths at restart. Archive concurrency defaults to 12.
Override it with `--stage-concurrency`, `PHOTO_SELECT_STAGE_CONCURRENCY` or
`PHOTO_SELECT_FS_CONCURRENCY`.

Recursive runs settle every photo in the current level before deciding what happens
next. If the completed level is unanimous—every photo is in `_keep`, or every photo
is in `_aside`—the run stops. A mixed level descends into `_keep` and continues.

That unanimous-level rule remains the default. To request a smaller terminal level,
set a positive target:

```bash
/path/to/photo-select/photo-select-here.sh --target-level-size 10
```

With `--target-level-size 10`, the tool completes and archives each level until a
completed `_level-*` contains 10 or fewer source photos. Unanimous `_keep` above the
target continues into `_keep`; unanimous `_aside` remains terminal because no photos
remain to refine. The target is an upper bound, so a mixed level may reduce the next
level from above 10 to below 10. Omitting the option preserves unanimous stopping
exactly as before. The option changes recursive stopping only; it does not alter the
curatorial prompt or decision schema.

With `--retry-needs-review`, a safe batch failure remains marked and unmoved, then
only the held files are submitted again automatically. The default allowance is two
repair passes after the ordinary pass, independently for each `_level-*`. The used
allowance is recorded under that level's `.batch` directory before submission, so a
process restart cannot silently replenish it. Override the limit with
`--needs-review-retries N` (or `PHOTO_SELECT_NEEDS_REVIEW_RETRIES`). If the allowance
is exhausted, the level stays blocked for human review. Omitting
`--retry-needs-review` preserves the existing fail-closed behavior.

### Concurrency: `--workers` (recommended)

Use `--workers N` to process batches concurrently. The old `--parallel` flag is deprecated and is automatically mapped to `--workers`. A deprecation warning is printed if you use it.

### Undici smoke test

If you suspect Undici (or DNS/IPv6) is stalling, run the minimal probe:

```bash
npm i -D undici
node scripts/undici-smoke.mjs                # defaults to httpbin
OPENAI_API_KEY=sk-... node scripts/undici-smoke.mjs https://api.openai.com/v1/models
```

Helpful flags:

```bash
# Prefer IPv4 if v6 is flaky on your network
NODE_OPTIONS="--dns-result-order=ipv4first" \
DEBUG=undici:* \
SMOKE_CONCURRENCY=8 SMOKE_TIMEOUT_MS=20000 \
node scripts/undici-smoke.mjs https://httpbin.org/get
```

The script prints ALPN (h2/h1), remote/local addresses, timing, and whether
sockets are reused. Once this is healthy, apply the same dispatcher settings
to the main pipeline.

### Concurrency & Tuning

Autoscaling widens the pipes without lowering `--reasoning-effort`.

| env | formula (`W` = workers) |
| --- | --- |
| `PHOTO_SELECT_MAX_SOCKETS` | `clamp(W*2 + 2, 8, 64)` |
| `PHOTO_SELECT_MAX_FREE_SOCKETS` | `clamp(ceil(MAX_SOCKETS/2), 4, 32)` |
| `PHOTO_SELECT_KEEPALIVE_MS` | `10000` |
| `PHOTO_SELECT_FREE_SOCKET_TIMEOUT_MS` | `60000` |
| `PHOTO_SELECT_RETRY_BASE_MS` | `500 + 50*W` |
| `UV_THREADPOOL_SIZE` | `min(64, 8 + 4*W)` |
| `PHOTO_SELECT_BATCH_SIZE` | `clamp(8 + floor(W/2), 8, 10)` |
| `PHOTO_SELECT_PEOPLE_CONCURRENCY` | `clamp(2*W, 2, 16)` |
| `PHOTO_SELECT_BUMP_TOKENS` | `min(4000 + 500*(W-1), 8000)` |
| `PHOTO_SELECT_TPM_SOFT_CAP` | tokens/min soft cap (optional) |
| `PHOTO_SELECT_RPM_SOFT_CAP` | requests/min soft cap (optional) |

One-liner to set the knobs for `W=8`:

```bash
W=8
export PHOTO_SELECT_MAX_SOCKETS=$(( W*2 + 2 ))
export PHOTO_SELECT_MAX_FREE_SOCKETS=$(( (PHOTO_SELECT_MAX_SOCKETS+1)/2 ))
export UV_THREADPOOL_SIZE=$(( 8 + 4*W )); [ $UV_THREADPOOL_SIZE -gt 64 ] && UV_THREADPOOL_SIZE=64
export PHOTO_SELECT_RETRY_BASE_MS=$(( 500 + 50*W ))
export PHOTO_SELECT_BATCH_SIZE=$(( 8 + W/2 )); [ $PHOTO_SELECT_BATCH_SIZE -gt 10 ] && PHOTO_SELECT_BATCH_SIZE=10
export PHOTO_SELECT_TIMEOUT_MS=600000
```

**Ramp protocol**

1. Start with `workers = 3`.
2. Increase by one every 2–3 batches *if all are true*: 429 rate < 1 %, socket resets < 0.5 %, and p95 latency rises < 25 %.
3. On breach, drop workers by one and widen `PHOTO_SELECT_RETRY_BASE_MS` by +100 ms for the next 10 minutes.
4. Record `success_rate`, `p95_latency`, `429s`, `resets`, and `tokens_in/out per min` in a ring buffer and display when the level completes.

### Streaming responses

To avoid connection timeouts with large image batches, the CLI streams tokens
from OpenAI as soon as they are available. Progress bars advance to a
"stream" stage while data arrives. Streaming keeps the HTTPS socket alive and
reduces the chance of retry loops on slow requests.

### Console summary & minutes files

By default, the console shows a colourised summary. Minutes are saved as **JSON**; TXT transcripts are optional.

| variable | default | description |
| --- | --- | --- |
| `PHOTO_SELECT_PRETTY` | `1` | `0` to print raw LLM reply |
| `PHOTO_SELECT_PRETTY_MINUTES` | `all (TTY) / 20 (CI)` | `all`/`0` for no cap, or a number |
| `PHOTO_SELECT_TRANSCRIPT_TXT` | `0` | `1` to also write `minutes-*.txt` (human‑readable) |

**Primary artifact:** `minutes-<uuid>.json`
```json
{ "minutes": [{ "speaker": "Name", "text": "..." }],
  "decisions": [{ "filename": "file.jpg", "decision": "keep|aside", "reason": "" }] }
```

### Custom timeout

Long vision batches can occasionally exceed the default 3‑minute HTTP timeout.
Set `PHOTO_SELECT_TIMEOUT_MS` or `OLLAMA_HTTP_TIMEOUT` to widen this window.
For GPT‑5 workloads, `PHOTO_SELECT_TIMEOUT_MS=600000` (10 min) has been reliable.
`OLLAMA_HTTP_TIMEOUT` mirrors the official Ollama SDK and is respected when using
the bundled provider.

### Structured outputs and JSON mode

Both providers generate a JSON schema for each request so vision models return
typed responses. The environment variables `PHOTO_SELECT_OLLAMA_FORMAT` and
`PHOTO_SELECT_OPENAI_FORMAT` can override this behaviour and are parsed as JSON
when the value begins with `{`. Use an empty string to omit the parameter. The
legacy `"json"` flag is still available for Ollama but is unreliable with
images; schema-based structured outputs work with vision models.

```bash
export PHOTO_SELECT_OLLAMA_FORMAT='{"type":"object","properties":{...}}'
# or disable the parameter entirely
export PHOTO_SELECT_OLLAMA_FORMAT=""
```

Set `PHOTO_SELECT_OLLAMA_NUM_PREDICT` to control the length of Ollama replies.
By default it roughly matches the 4,096-token output limit of many OpenAI models.

`PHOTO_SELECT_TIMEOUT_MS` also governs how long the CLI waits for a response from
either provider. The default is 3 minutes. Pass `--verbose` or set
`PHOTO_SELECT_VERBOSE=1` to print additional debugging output when requests fail.

### Tuned HTTP dispatcher

Set `PHOTO_SELECT_HTTP_DRIVER=undici` to use an [Undici](https://github.com/nodejs/undici)
dispatcher with configurable socket pooling and timeouts. When enabled, the CLI
respects env vars such as `PHOTO_SELECT_MAX_SOCKETS`, `PHOTO_SELECT_TIMEOUT_MS`,
and `PHOTO_SELECT_MAX_RETRIES`. Combine with
`NODE_OPTIONS="--dns-result-order=ipv4first --max-old-space-size=32768"` if your
network favours IPv4. With `PHOTO_SELECT_VERBOSE=1` the selected driver is logged
on startup.

### People metadata (optional)

The selection CLI verifies names through [Photo Filter](https://github.com/openhouse/photo-filter) before paid work. Set `PHOTO_FILTER_API_BASE` for a service other than `http://localhost:3000`. A compatible bulk endpoint is required. Transient outages wait and reconnect. Unresolved or ambiguous photos hold the selection for review. A verified empty list is valid.

The first pass reads up to 500 names at a time. Later levels and restarts reuse one private edition under `~/.local/share/photo-select/people-v1` or `PHOTO_SELECT_PEOPLE_DIR`. Back it up along with the selection’s `.photo-select-people-v1` marker. Store it outside the photograph tree and Git. Preserve the original path, lookup mode and policy on restart.

Use `--refresh-people-index` only when creating a selection. An index rebuild verifies the exported metadata and any reviewed corrections. Later Apple Photos edits require an upstream refresh. Decide on `--disable-photo-filter` before starting. That choice also stays fixed. By default descriptive tags can enter a prompt. For a new selection, an optional private `--people-policy` file can contain `{"exclude":["Tentative label"],"aliases":{"Earlier spelling":"Reviewed spelling"}}`.

Run `npm run people:review -- "/path/to/selection"` to assess the effects of later name changes without changing decisions or calling a model. Run `npm run performance:flex -- "/path/to/selection/_level-001" --minutes 60` to measure overlap among completed tickets and check their current placement. Older tickets can lack cache proof. Run the [operator checks](skills/verify-people-snapshot/SKILL.md) before changing concurrency. See the [selection and review design](wiki/people-snapshot.md).

Example:

```bash
PHOTO_FILTER_API_BASE=http://localhost:3000 \
/path/to/photo-select/photo-select-here.sh --api-key sk-... --model o3 \
  --curators "Ingeborg Gerdes, Alexandra Munroe, Mandy Steinback, Kendell Harbin, Erin Zona, Madeline Gallucci, Deborah Treisman" \
  --context /path/to/info.md
```

## Supported OpenAI models

The CLI calls the Chat Completions API and automatically switches to `/v1/responses` if a model only supports that endpoint. In batch mode, each session is serialized to a single JSONL line and submitted to the Batch API with the same structured-output schema. Any vision-capable chat model listed on OpenAI's [models](https://platform.openai.com/docs/models) page should work, including:

* **GPT‑5.1 / GPT‑5 family** – `gpt-5.1`, `gpt-5`, `gpt-5-mini`,
  `gpt-5-nano`, `gpt-5.1-chat-latest`, and `gpt-5-chat-latest`
* **GPT‑4.1 family** – `gpt-4.1`, `gpt-4.1-mini`, and `gpt-4.1-nano`
* **GPT‑4o family** – `gpt-4o` (default), `gpt-4o-mini`, `gpt-4o-audio-preview`,
  `gpt-4o-mini-audio-preview`, `gpt-4o-realtime-preview`,
  `gpt-4o-mini-realtime-preview`, `gpt-4o-search-preview`, and
  `gpt-4o-mini-search-preview`
* **o‑series reasoning models** – `o4-mini`, `o4-mini-deep-research`, `o3`,
  `o3-deep-research`, `o3-pro` *(responses API)*, `o3-mini`, `o1`, `o1-pro`,
  and `o1-mini`
* **Legacy vision models** – `gpt-4-turbo`, `gpt-4.5-preview` *(deprecated)*.
  The `gpt-4-vision-preview` model has been removed.

Example output of `openai api models.list`:

```text
gpt-5
gpt-5-mini
gpt-5-nano
gpt-4.1
gpt-4.1-mini
gpt-4o
gpt-4o-mini
gpt-4o-realtime-preview
gpt-4o-search-preview
o1
o1-mini
o1-pro
o3
o3-mini
o3-pro
o4-mini
o4-mini-deep-research
```
These names match the model ids provided by the OpenAI Node SDK, as seen in its
[type definitions](node_modules/openai/resources/beta/assistants.d.ts).

Models in the `o` series use the new `max_completion_tokens` parameter instead of
the deprecated `max_tokens`. When the CLI falls back to the Responses API, that
option is called `max_output_tokens`. Both are handled automatically based on
the model you specify.

## Supported Ollama models (local)

Running with `--provider ollama` lets you triage images entirely offline.
The following vision models are known to work:

- `llama3.2-vision:11b`
- `llama3.2-vision:90b`
- `qwen2.5vl:32b`
- `qwen2.5vl:72b`
- `mistral-small3.1-vision`
- `llava:34b` *(research only)*
- `moondream:1.8b`

Specify one with `--provider ollama --model <tag>`.

### Estimated costs

The cost depends on the number of tokens generated from your images. Roughly
speaking, a single 6240 × 4160 image is about 8,000 input tokens. Processing the
full 315‑photo set therefore uses about 2.5 million input tokens plus roughly
250k output tokens.

Approximate price per run:

| model                      | input $/1M | output $/1M | est. cost on 315 photos |
| -------------------------- | ---------- | ----------- | ---------------------- |
| `gpt-5.1`                  | $1.25      | $10.00      | ~$5.62 |
| `gpt-5`                    | $1.25      | $10.00      | ~$5.62 |
| `gpt-5-mini`               | $0.25      | $2.00       | ~$1.12 |
| `gpt-5-nano`               | $0.05      | $0.40       | ~$0.23 |
| `gpt-4.1`                  | $2.00      | $8.00       | ~$7.00 |
| `gpt-4.1-mini`             | $0.40      | $1.60       | ~$1.40 |
| `gpt-4.1-nano`             | $0.10      | $0.40       | ~$0.35 |
| `gpt-4o`                   | $2.50      | $10.00      | ~$8.75 |
| `gpt-4o-mini`              | $0.15      | $0.60       | ~$0.53 |
| `o4-mini`                  | $1.10      | $4.40       | ~$3.85 |
| `o4-mini-deep-research`    | $2.00      | $8.00       | ~$7.00 |
| `o3`                       | $2.00      | $8.00       | ~$7.00 |
| `o3-pro`                   | $20.00     | $80.00      | ~$70.00 |
| `o3-mini`                  | $1.10      | $4.40       | ~$3.85 |
| `o3-deep-research`         | $10.00     | $40.00      | ~$35.00 |
| `o1`                       | $15.00     | $60.00      | ~$52.50 |
| `o1-pro`                   | $150.00    | $600.00     | ~$525.00 |
| `o1-mini`                  | $1.10      | $4.40       | ~$3.85 |

These figures are approximate and based on current
[OpenAI pricing](https://openai.com/pricing). Actual costs will vary with output
length and any image resizing.

### Measuring model quality

There is no public benchmark for photo triage, so the best approach is to
create a small validation set—say 30–50 images—with your own "keep" vs. "aside"
labels. Run the CLI on this set with different models (using `--model` or
`PHOTO_SELECT_MODEL`) and save the results. Comparing those decisions to your
labels lets you compute precision, recall, and F1‑score for each model. Repeating
the process on multiple batches will highlight which model gives the most
consistent choices.

The tool creates `_keep` and `_aside` sub‑folders inside every directory it touches. This also applies with `--github-all`: GitHub access preserves the selected image directory, snapshots and resume behavior. Only API audit files go into a separate private run directory.

### Example: A/B testing models

You can duplicate a directory of images and run the script on each copy with
different `--model` values. Each run writes its own `_keep` and `_aside` folders
so you can compare the results side by side.

```bash
# prepare two identical folders
mkdir trial-gpt-4o trial-gpt-5
cp /path/to/source/*.jpg trial-gpt-4o/
cp /path/to/source/*.jpg trial-gpt-5/

# run with GPT‑4o
/path/to/photo-select/photo-select-here.sh --model gpt-4o --dir trial-gpt-4o --api-key sk-... --context /path/to/context.txt

# run with GPT‑5
/path/to/photo-select/photo-select-here.sh --model gpt-5 --dir trial-gpt-5 --api-key sk-... --context /path/to/context.txt
```

If you see repeated `OpenAI error (404)` messages, your API key may not have
access to that model or the id is misspelled. Check `openai models:list` to
confirm which ids are enabled for your account. Models that require the
`/v1/responses` endpoint—such as `o1-pro` or `o3-pro`—are automatically routed
through that API, so no extra flags are needed.


## Recursion logic

1. Pick up to 10 random images (all common photo extensions).
2. Send them to ChatGPT with the prompt (filenames included).
3. ChatGPT replies with meeting minutes summarising a short discussion among the curators, followed by a JSON object indicating which files to keep or set aside and why.
4. Parse that JSON to determine which files were explicitly labeled `keep` or `aside` and capture any notes about each image.
5. Move those files to the corresponding sub‑folders and write a text file containing the notes next to each image. Files omitted from the decision block remain in place for the next batch so the model can review them again. Meeting minutes are saved as `minutes-<uuid>.json` (and `minutes-<uuid>.txt` when `PHOTO_SELECT_TRANSCRIPT_TXT=1`).
6. Re‑run the algorithm on the newly created `_keep` folder (unless `--no-recurse`).
   By default, if every photo at a level is kept or every photo is set aside, recursion
   stops early. With `--target-level-size N`, unanimous keep above `N` continues until
   a completed level contains at most `N` source photos; unanimous aside still stops.
7. On the first pass of each level a `_level-XXX` folder is created next to `_keep` and `_aside` containing a snapshot of the images originally present. If staging fails, Photo Select records the affected paths in `failed-archives.txt` inside that folder and holds the level before curation.
8. Stop when a directory has zero unclassified images.

### Billing interruptions

If OpenAI reports exhausted credits or a billing limit, Photo Select stops
submitting new work, drains already-completed in-flight batches, and exits with
status 75. Completed classifications remain in place; the current level records
`.batch/billing-pause.json` plus a `billing_paused` ledger event. Add credits and
rerun the same command to resume. Billing failures do not create `NEEDS_REVIEW`
entries, and the pause marker is cleared after the next successful batch.

### Structured outputs (OpenAI)

OpenAI requests now include a JSON schema so the API returns typed responses.
Set `PHOTO_SELECT_OPENAI_FORMAT` to override this or provide an empty string to
skip the format parameter entirely on chat.completions.

```bash
export PHOTO_SELECT_OPENAI_FORMAT='{"type":"json_object","schema":{...}}'
export PHOTO_SELECT_OPENAI_FORMAT=""  # disable the parameter
```

For chat.completions the request uses
`response_format: { type: "json_object" }`.
For the Responses API (gpt-5 models) the schema is supplied under
`text.format` with top-level `name`, `schema`, and `strict: true`.
In both cases the assistant replies with strict JSON, avoiding the need to
strip Markdown fences.
The CLI allows up to 32000 tokens in each reply (see `MAX_RESPONSE_TOKENS` in
`src/chatClient.js`) so the minutes and JSON decision block are returned in
full.

## Caching

Outside `--github-all`, responses from OpenAI are cached under a `.cache` directory using a hash of the
prompt, model, and file metadata. Subsequent runs with the same inputs reuse the
saved reply instead of hitting the API. The tool never caches model responses
that contain zero decisions (0 keeps + 0 asides). Such entries are skipped on
write and evicted on read. If a batch still produces no decisions, the run is
retried (finalize mode when 10 or fewer images remain). After two consecutive
no-decision replies, the batch is marked `NEEDS_REVIEW` and processing
continues.

With `--github-all`, each curation can discover current GitHub sources. Eligible
GPT-5.6+ requests instead reuse the full brief through API prompt caching. With
`--provider openai-batch`, eligible requests use explicit Flex at Batch token rates,
with no fallback to standard pricing. A seed/probe check precedes reader waves; `--verbose` reports actual
cached, written and total input tokens. A cache miss holds further submissions.
The brief, per-photo tags and automatic additional curators are preserved. See
[GitHub prompt caching](docs/live-knowledge.md#prompt-caching-with-github-batch-curation)
for operation, the full-brief live evidence, opt-in eval and limits.

## Testing

```bash
npm test
```

The **Vitest** suite covers random selection, safe moves, and response‑parsing.

---

## Development tips

- Use `nvm use` in every new shell (or add a shell hook).
- Need a different Node version temporarily? `nvm exec 18 npm test`.
- `.env` is ignored by git—share `.env.example` instead.

---

## Inspiration

Built to replace a manual workflow that relied on Finder tags and the ChatGPT web UI.
Now everything—random choice, conversation, and file moves—happens automatically in the shell.

## GitHub access during curation

Add `--github-all` to your existing command. The model can follow private GitHub links, discover accessible repositories and inspect recent branches during the same API call that curates your images. Your GitHub credential stays in a local read-only bridge; OpenAI's private tunnel carries the tool requests and source results.

The flag supports `openai` and `openai-batch`, preserves your model and exact custom curator list, and automatically starts the configured tunnel. Jamie's current launcher is configured. Run from your image directory as before; selections go into its `_keep` and `_aside` directories, while API traces go to a separate private run whose path is printed.

See [the command and setup guide](docs/live-knowledge.md), [RFC 0012](docs/rfcs/0012-live-knowledge-exploration.md), and the [acceptance record](evals/github-inference-readiness.json). Keep the Mac awake and online during Batch processing. Run `npm run hillclimb` for regression checks.

The older `--knowledge-live` mode remains a separate [research-first workflow](docs/research-first-knowledge.md); it does not attach GitHub tools to the image-curation call.

`--github-all` preserves the ordinary default or custom `--prompt` and adds only
authenticated read-only GitHub tools. It does not append research or editorial
instructions. See [prompt preservation](docs/live-knowledge.md#prompt-preservation).
