# Worker API v1

The worker maintainers own the batch contract consumed by the CLI and
direct applications. Provide `worker` generation 1. The reference worker
requires `model` generation 1. An independent worker can supply its own
inference. The original socket and stream formats remain unchanged.
The reference assembly now also offers one-shot stdin/stdout with selectable
model placement. The wire value `engine_version` stays `1.0.0` across
compatible package releases.

## Implement a worker

Follow the [fields, limits and transport contract](../../docs/worker.md#worker-api-v1)
and [masking rules](../../docs/worker.md#masking-vocabulary). For example,
a one-shot program can receive

```json
{"version":1,"profile":"mask","mode":"redact","options":{"model":"local-demo"},"items":[{"id":"a","text":"Я DEMO_VALUE"}]}
```

and return

```json
{"version":1,"engine_version":"1.0.0","policy_version":"117e6a0edc46a91b","status":"complete","options":{"model":"local-demo"},"items":[{"id":"a","status":"complete","findings":[{"category":"SECRET","rule_id":"local-demo.secret","source":"model","start":3,"end":13}],"redacted_text":"Я [SECRET]"}]}
```

Use the actual policy revision. A direct CLI program may supply its own
16 hexadecimal digits. The Docker host client pins the reference revision.
Preserve item count, order and IDs, and confirm the exact options object
only if present. No extra fields are permitted. Scan omits redacted text.
Return `findings: []` only after a complete negative inspection. Each
Finding has one known category, a rule identifier of 1–64 ASCII letters,
digits, dots, underscores or hyphens, a source and original UTF-8 byte
boundaries. The CLI limits the sum of matched lengths to 4 MiB per item,
including overlaps.

Fail an entire batch on unsupported options, malformed input or any
incomplete inspection. Exit nonzero or return a bounded error with no
successful items. Keep text, diagnostics and options out of logs and
arguments. Concurrent callers may supply different options. Keep no
payload history. Do not retry cancelled work or assume a disconnected
client will use a late result. Bound downstream work independently.
Review [deployment risks](../../docs/worker.md#route-a-model-independently)
before permitting a provider to see original items.

## Check a program

Use Python 3.11+ in this checkout. Substitute an absolute program path.
The [checker](check.py) requires no BB, CLI or model installation.

```sh
python3 contracts/worker/check.py --program "$PWD/examples/local-model/adapter.py"
printf '%s' '{"model":"local-demo","case_sensitive":false}' | python3 contracts/worker/check.py --program "$PWD/examples/local-model/adapter.py" --profile mask --options-stdin
```

Choose `--profile context` (default), `mask`, `mail` or `git`. Options are
omitted by default. Use `--options-stdin` with a synthetic JSON object
of at most 16 KiB for a typed selection. The suite sends valid empty and
multibyte batches, malformed requests and oversized inputs. It checks
ordered scan and redact results, stable revision, option confirmation,
range validity and masking. Each probe uses the same restricted program
environment as the model checks, a five-second timeout and 4 MiB per
direction. Exit 0 means the probes passed. Exit 1 means failure without
printing provider output. These probes cannot verify prediction quality,
Docker isolation or persistent stream behavior. The [integration
suite](../../tests/test_model_transport.py) exercises the checker with
the inline demo and a replacement model deployment.
