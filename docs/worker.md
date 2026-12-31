# Local workers and model adapters

Privacy Guard can invoke a local executable or a Docker worker. Both
receive Worker API v1. The reference worker can call an in-process Python
adapter, a Unix socket service or an owner-selected executable speaking
Model API v1. The default Docker deployment remains offline. A bridge
can send data to another location only if you install and select one that
does so. Only inspect synthetic input during setup.

## Select a worker

In `~/.config/ai-privacy-guard/config.toml`, choose one of the following
tables. Top-level settings such as `daemon` must precede all tables.

```toml
[worker]
program = "/absolute/path/to/worker"
language = "ru"
threshold = 0.85
```

```toml
[worker]
container = "ai-privacy-guard-filter"
model = "privacy-guard-kordon"
sensitivity = "balanced"
```

Use exactly one of `program` or `container`. The CLI forwards every other
field, including arrays and nested tables, as a JSON `options` object.
Keep the object within 16 KiB encoded and eight levels deep. Use finite
numbers and JSON types. Do not put credentials in configuration. Options
are echoed to confirm the inspection and can be visible in local responses.
A new target or option invalidates prior Git review identity.

`[worker]` covers context and Git. `[git_worker]` uses the same syntax
and overrides Git only. Project policy cannot select either. Keep the
legacy top-level string form for an existing executable expecting v1
without an options field. A given key cannot be both a string and a table.

A program runs directly with no arguments, working directory `/` and
the account's privileges. It must read one JSON request from stdin,
write one JSON response to stdout and exit. It owns its isolation,
logging and network policy. A CLI that expects a different format needs
a wrapper. See [the executable example](../examples/local-model/README.md).

## Route a model independently

Keep the reference worker when you want to change inference alone. Use
the worker source package or this checkout with Python 3.11+ on Linux or
macOS. A trusted launcher can run one batch outside Docker with

```sh
#!/bin/sh
exec /absolute/path/to/python3 /absolute/path/to/engine/worker.py --stdio --routes /absolute/path/to/routes.json
```

Make this launcher executable and choose its absolute path as the
personal `[worker].program`. Set `model` to an entry in the file. A
program here is a **worker**. A program inside the routes file is a
**model**. The latter sees one item at a time and returns predictions.
The [offline walkthrough](../examples/model-transport/README.md) creates
a disposable launcher and exercises both contracts.

```json
{
  "version": 1,
  "models": {
    "local-demo": {"program": "/absolute/path/to/predict.py"},
    "inventory-v1": {"socket": "/absolute/path/to/service.sock"}
  }
}
```

Use a regular UTF-8 JSON file of at most 16 KiB, with exactly these
top-level fields, integer version 1 and at least one model. Each name
maps to exactly one absolute socket or executable path. Duplicate keys,
a symlink at the file path, invalid names and unknown fields fail startup.
Keep the launcher, routes, interpreter, executable search path, sockets
and their parent directories under trusted control outside projects.
Never derive paths, credentials or destinations from an inspected item,
repository or model option.

The worker reads this complete table once at startup. Unlisted names
fail, including an omitted selector if `privacy-guard-openai` is absent.
Without `--routes` the default stays `/models/<name>/model.sock`. With
or without a route file, omitting `--stdio` starts the existing private
container socket service. For example, an isolated worker can reach an
owner-managed service on a mounted Unix socket. Keep Docker networking
and logging disabled. An external socket peer can still forward text.

One selection covers a whole batch. A resident worker processes batches
serially and can switch names between batches. Restart it to reload the
table. Separate one-shot launches can run concurrently with different
tables. Paths do not pin file contents. The CLI binds Git approvals to
the selected worker and options and cannot see changes behind those
paths. Change the worker path or model ID when changing semantics.

### Executable bridge

The reference worker invokes the absolute model executable directly with
no arguments from `/`, inheriting only `HOME` and `PATH` when present.
For each item it writes a [Model API v1](#model-api-v1) request to stdin
and closes it. Return exactly one UTF-8 JSON object on stdout, close
stdout and exit 0. Both directions are limited to 4 MiB each. Stderr is
discarded. The five-second budget per program covers pipe I/O and exit.
Keep remote timeouts shorter. The caller can impose a shorter deadline on
the entire batch. The worker kills the program's process group on a stuck
exchange. An unavailable target, failed exit, incompatible reply or
timeout fails the batch with no partial result, retry or substitute.
Repair the selected provider before submitting a fresh request.

**The chosen model receives the entire original item** and
model options before masking. The bridge controls any remote endpoint,
authentication, encryption, retention and logging. Use an authenticated
destination pinned by the owner and obtain credentials outside the
request and arguments. Run a trusted bridge only. Pipe limits do not
sandbox the program, authenticate weights, bound its own memory or cancel
remote work. A disconnected client, terminated worker or detached process
can leave work running. No network bridge or remote service is enabled
or provisioned here.

## Start the reference containers

Use the CLI and client from the same checkout containing `engine/model_api.py`.
Stop the existing daemon before upgrading. Get the matching
release checkout with
`git clone --branch v0.5.0 --depth 1 https://github.com/SunnyDayDev/ai-privacy-guard.git`.

Install Python 3.11+, curl, shasum and local Docker with Compose v2.
Build the CLI from this checkout. Install the host client for the account
that runs the CLI. Keep the checkout in place and verify any existing link
or wrapper before replacing it.

```sh
cargo build --locked --release
mkdir -p "$HOME/.local/bin"
ln -s "$PWD/bin/privacy-filter" "$HOME/.local/bin/privacy-filter"
```

Start the worker and the desired adapter. Run both pairs of commands if
you want both models resident. Each adapter has a 2 GiB limit and three
CPUs. The shared worker has a 256 MiB limit. Leave room for Docker itself.

```sh
engine/start
python3 tests/smoke.py --engine openai

engine/start kordon
python3 tests/smoke.py --engine kordon
```

The `filter` service is the single worker container `ai-privacy-guard-filter`.
A model name selects a mounted socket under `/models/<name>/model.sock`.
The supplied deployment uses the container name as the socket directory
name. There is no Docker discovery inside the worker. Each adapter writes
only its own socket volume. The worker mounts both volumes read-only.
No service needs the Docker daemon socket. The running services have
networking and Docker logging disabled.

The downloader verifies pinned SHA-256 values before startup. The
[OpenAI Privacy Filter](https://huggingface.co/openai/privacy-filter/tree/7ffa9a043d54d1be65afb281eddf0ffbe629385b)
INT8 graph, data and tokenizer need about 1.65 GB. The
[Kordon probe](https://huggingface.co/wolframko/Kordon-Probe-12M/tree/4a5df94af3119bc3e55c25f60aa2d6433323d9bb)
and [text encoder](https://huggingface.co/perplexity-ai/pplx-embed-v2-late-0.6b/tree/7bba8e7cf2075dec747fa8557f41eb90e70361ed)
need about 2.41 GB. Weights are mounted read-only and excluded from Git
and the image build context. Review each model's license before use.
The Kordon runtime loads safetensors and a weights-only checkpoint.
No model repository code runs.

After configuring the CLI, try a synthetic inspection.

```sh
printf 'hello' | target/release/privacy-guard scan --detector model
```

Exit 0 means no findings, 1 means findings and 2 means inspection failed.
Stop an unused adapter with `docker compose -f engine/compose.yaml stop openai`
or substitute `kordon`. A missing adapter produces an inspection failure.
Worker health alone does not establish that any particular model is ready.

## Worker API v1

The [worker contract and reusable checks](../contracts/worker/README.md)
cover independent programs. `worker.py --stdio` reads one request through
EOF and writes one reply with the same 64 MiB ceiling as the socket
service. Exit 0 indicates success. A rejected request exits 1 with
status `error` and no successful items. The CLI has a smaller response
limit.

The following request is for the host client. It consumes `container`
before forwarding the rest to the worker. Programs receive the same JSON
without `container`. The executable path never appears in the payload.

```sh
printf '%s' '{"container":"ai-privacy-guard-filter","version":1,"profile":"context","mode":"scan","items":[{"id":"1","text":"hello"}],"options":{"model":"privacy-guard-openai","decoder":"viterbi"}}' | bin/privacy-filter
```

Each request contains a version, profile (`context`, `git`, `mail` or `mask`),
mode (`scan` or `redact`) and items. Use unique opaque IDs of 1–64 ASCII
letters, digits, dots, underscores or hyphens. Limits are 512 items,
512 KiB of original UTF-8 in total and 4 MiB of request JSON. CLI scans
send one item with ID `1`. The typed table format always sends `options`,
including an empty object. Only legacy calls omit it.

Use UTF-8 JSON with unique field names at every depth. The reference
client and daemon reject duplicate names even when escaped differently
or nested inside options. This also applies to handshake messages.

- Require exit code 0, version 1, `engine_version` equal to `1.0.0`,
  `policy_version` of 16 hex digits and `status` equal to `complete`
  for the batch and every item in order. Echo exactly the supplied
  `options` object when present. The Docker client checks the policy
  revision against the first 16 hex digits of SHA-256 over
  [policy.json](../engine/policy.json). Keep the client and worker aligned.
- Each result item contains `id`, `status` and `findings`. Each finding
  contains `category`, `rule_id`, `source` (`rule` or `model`), `start`
  and `end`. Use half-open UTF-8 byte positions in the original text
  including CRLF. See [the vocabulary](#masking-vocabulary) for categories.
  The CLI accepts at most 16,000 findings and 4 MiB of response data.
- Scan mode returns no text. Redact mode adds `redacted_text` to each
  item. The client recomputes masking and rejects mismatches. Do not log
  either text. Never forward the original when filtering fails.
- A failure must be distinguishable from a complete empty result.
  Return an error or exit nonzero. Reject unexpected fields, incomplete
  items, invalid offsets or a mismatch in the confirmed options.

An independent container must provide `privacy-worker` on PATH. The host
client runs `docker exec -i <pinned-id> privacy-worker` for one-shot
requests. For persistent mode implement `privacy-worker --stream`, emit
`ready` followed by a newline, then read one JSON line and flush one reply
line per request. Any language can implement these commands.

Legacy direct calls without a container use `AI_PRIVACY_CONTAINER` or
`ai-privacy-guard-filter` and the existing Python bridge. Direct clients
do not read the CLI's TOML. For example, mail defaults to OpenAI and
keeps the existing broader redaction policy.

```sh
printf '%s' '{"version":1,"profile":"mail","mode":"redact","items":[{"id":"1","text":"Example <sample@example.org>"}]}' | bin/privacy-filter
```

### Masking vocabulary

The CLI and reference worker share [categories.json](../engine/categories.json).
The CLI embeds it at build time. Include it alongside `protocol.py` when
packaging a Python integration. The `mask` profile merges overlapping
ranges, keeps adjacent matches separate and chooses the first applicable
label in the following order.

| Priority | Placeholders in descending order |
| --- | --- |
| 1 | `[PASSWORD]`, `[OTP]`, `[LICENSE_KEY]`, `[SECURE_URL]`, `[TOKEN]` |
| 2 | `[DOCUMENT_ID]`, `[ACCOUNT_NUMBER]`, `[SECRET]` |
| 3 | `[EMAIL]`, `[PHONE]`, `[ADDRESS]`, `[PRIVATE_DATE]`, `[PERSON]` |

Map native labels inside each adapter before returning spans. For example,
map a known API key class to `TOKEN`, a passcode class to `OTP` and an
undifferentiated sensitive credential to `SECRET`. Only send the category
name without brackets. Unknown wire categories fail validation. A model
can support any subset. Equal labels do not imply equal original values.

`privacy-guard redact` requests `profile: "mask"` and `mode: "scan"` for
nonempty input when a worker is configured. The reference worker invokes
the selected adapter once per item with the existing `context` model
profile. It keeps all categories, including predicted dates and account
numbers normally filtered by context. The CLI validates the findings
and renders them together with built-in matches using original UTF-8 bytes.
An independent worker must support this profile or return an error.
Direct Worker API callers can use `profile: "mask"` with `mode: "redact"`
to obtain `redacted_text` from worker findings alone.

## Model API v1

The reference worker consumes `options.model` (default
`privacy-guard-openai`) and sends one request per item to the selected
destination. All other options reach the adapter unchanged. The model name
starts with an ASCII letter or digit and contains up to 40 ASCII letters,
digits, dots, underscores or hyphens. No configuration string is imported
as code. Each direction carries one UTF-8 JSON object through EOF.
Socket peers close their write half. Socket requests are limited to
4 MiB and replies to 64 MiB. The [executable bridge](#executable-bridge)
has a smaller reply limit. See the [provider contract and reusable
checks](../contracts/model/README.md).

```json
{"version":1,"model":"local-demo","profile":"context","options":{"case_sensitive":false},"text":"Я demo_value"}
```

```json
{"version":1,"model":"local-demo","status":"complete","options":{"case_sensitive":false},"spans":[[3,13,"SECRET"]]}
```

Use exactly the fields shown. A request requires integer version 1, an
inference profile (`context`, `mail` or `git`), at most 512 KiB of text
and at most 16 KiB of encoded options. A complete reply confirms the
model name and the exact options, including types. It provides at most
16,000 predictions before filtering duplicates. Send an empty array
only after successful inspection. A model Finding's rule ID is
`<name>.<lowercase category>`, retaining `opf` as the prefix for
`privacy-guard-openai`.

Each prediction is a half-open **byte** interval and category. Only the
internal Python adapter uses **character** indices. The reference worker
validates the name, version, status, options, count and boundaries. It
then combines predictions with rules, expands secret fragments to
whitespace boundaries and applies masking. No other adapter receives the
request on failure. Model names confirm routing and cannot authenticate
weights. Verify the images and mounted files before use.

## Model decoding

OpenAI uses ONNX Runtime CPU and overlapping 1024-token windows. Default
argmax groups adjacent predictions by category. With `decoder = "viterbi"`,
balanced uses [neutral BIOES transitions](https://github.com/openai/privacy-filter/blob/f7f00ca7fb869683eb732c010299d901457f19c3/opf/_core/decoding.py).
Precise adds 2.5 per background token and subtracts 1 per span start.
Sensitive adds 1 per span start and subtracts 1 per background token.

Kordon uses 512-token windows. Only its SECRET class is mapped. There is
no separate signed URL or personal information class in this adapter.
It accepts context and Git with Viterbi only. Precise uses the checkpoint's
learned transitions, sensitive uses the published calibration and balanced
averages all six transition scores. Both models use 128-token overlap.
A sensitivity selects Viterbi implicitly. Unsupported options fail.
Long inputs can exceed inspection timeouts. Results are best effort.

## Persistent connection

Use the [CLI commands](../README.md#optional-persistent-model-connection).
The daemon uses one long-lived connection for the selected worker.
Changing the model or options reuses the stream. Changing the container
opens a new connection after checking the local Unix Docker endpoint,
network mode and log driver. The client pins the inspected ID. Stop the
daemon before replacing an image under the same name, switching Docker
context, updating the client or changing a wrapper. An explicit program
runs once per request and never uses the daemon.

Legacy clients and matching direct calls can reuse an existing daemon.
A wrapper must preserve the CLI environment. The queue holds 16 waiting
requests. Context and mask have priority over mail, then Git. A running request
finishes first. A timeout, full queue or interrupted transaction produces
a failure. No caller retries a submitted payload. Status reports the
bridge connection and does not probe model readiness.

Profiles share one daemon per account. Before sending a batch, the CLI
checks the selected worker path and launch container with that daemon.
If another profile wins startup or already owns the socket and reports
a mismatch, the CLI sends it no batch. It invokes the selected worker once
through stdin instead. An explicit `daemon start` reports a mismatch with
exit 2 and leaves the running daemon alone. A failed handshake or exchange
fails the worker pass.

An [interactive strategy](strategies.md#cli-strategy-v1) gives an isolated
model pass two seconds in total. Startup, connection, handshake, writes,
queueing and the complete reply share that time. A one-shot invocation
after a mismatch gets only the remaining time. On timeout, an explicit
rules fallback can return `rules_fallback` with the rules Decision.
Otherwise the inspection is incomplete. BB's 3.2-second limit covers the
whole command, so slow configuration, rules or strategy programs can still
prevent a reply. Work already submitted can continue after a client timeout.

For regular scans the CLI allows up to five seconds for daemon startup,
then six seconds for a context or mask exchange, or 170 seconds for Git.
Control messages and socket writes have a shorter one-second limit.
Run the [synthetic daemon tests](../tests/test_daemon.py) from a checkout
against a compatible CLI with disposable homes and a simulated Docker
executable.

```sh
APG_DAEMON_CLI="$PWD/target/debug/privacy-guard" python3 -m unittest discover -s tests -p test_daemon.py
```

## Images and evaluation

The [manual workflow](../.github/workflows/images.yml) builds three Linux
images for AMD64 and ARM64 from main. Publishing to GHCR requires the
explicit `publish` input. Tags are the full Git SHA. Image names use
`ghcr.io/<owner>/<repository>` with suffixes `-worker`, `-openai` and
`-kordon`. The workflow never downloads or publishes model weights.

After an image set is published, set `APG_IMAGE_PREFIX` to the lowercase
repository prefix above and `APG_IMAGE_TAG` to its full commit SHA. Use
the matching checkout and fetch the desired weights before starting.
For example, for Kordon run the following with those variables exported.

```sh
engine/fetch-model kordon
docker compose -f engine/compose.yaml pull filter kordon
docker compose -f engine/compose.yaml up -d --no-build --wait filter kordon
```

The [independent evaluation kit](../tests/evaluation/README.md) accepts
ordered prediction files or a local scanner on stdin. For example, with
a configured worker and a release CLI, measure the full model path.

```sh
work=$(mktemp -d)
python3 tests/evaluation/examples.py > "$work/cases.jsonl"
python3 tests/evaluation/scan.py "$work/cases.jsonl" -- target/release/privacy-guard scan --detector model
```
