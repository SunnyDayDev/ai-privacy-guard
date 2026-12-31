# Connect a local detector

The [demo adapter](adapter.py) detects a synthetic marker and accepts one
boolean option. It runs both as a standalone worker and as a separate model
behind the reference worker. It needs no weights or third-party packages.
Do not use the example to protect real data.

The [independent executable example](../model-transport/README.md) implements
the same predictions without importing the engine. Use it to compare
the three deployment options and run the public provider checks.

## Try a local program

Run from the repository root with Python 3.11+ and a release CLI from
the same checkout. This example uses a temporary configuration.

```sh
cargo build --locked --release
demo_home=$(mktemp -d)
mkdir -p "$demo_home/.config/ai-privacy-guard"
cat > "$demo_home/.config/ai-privacy-guard/config.toml" <<EOF_CONFIG
[worker]
program = "$PWD/examples/local-model/adapter.py"
model = "local-demo"
case_sensitive = false
EOF_CONFIG
printf 'Я demo_value' | HOME="$demo_home" target/release/privacy-guard scan --detector model
```

Expect a model finding at bytes 3 through 13 (exclusive) and exit 1.
Set `case_sensitive = true` to get no findings and exit 0. Exit 2 means
inspection failed. The program runs with no arguments, reads Worker API
v1 on stdin and writes one response. It calls `process(request, Demo())`
for in-process inference, shared rules and masking. A standalone executable
in another language can implement [Worker API v1](../../docs/worker.md#worker-api-v1)
directly. Keep secrets out of configuration, process arguments and logs.

With the same configuration, try the masking command.

```sh
printf 'Я demo_value demo@example.org\n' | HOME="$demo_home" target/release/privacy-guard redact
# Я [SECRET] [EMAIL]
```

The adapter supplies the generic secret and a worker rule supplies the
email. When adapting another classifier, translate its native types to
the [common vocabulary](../../docs/worker.md#masking-vocabulary) in
`spans`. For example, a mapping from native labels might look like this
inside a loop over validated predictions.

```python
categories = {"api_key": "TOKEN", "user_name": "PERSON", "credential": "SECRET"}
yield start, end, categories[native_label]
```

Map only known labels. Unexpected labels should fail inspection so a
changed model cannot silently remove coverage.

## Try the same adapter over a socket

Use local Docker Compose with inline Dockerfile support. The example
creates two isolated containers and a private Unix socket volume.
The worker uses the same [worker.py](../../engine/worker.py) as the built-in
deployment. The model service calls `model_api.serve(Demo())`.

```sh
docker compose -f examples/local-model/compose.yaml up -d --build --wait
printf '%s' '{"version":1,"container":"privacy-guard-demo-worker","options":{"model":"local-demo","case_sensitive":false},"profile":"context","mode":"scan","items":[{"id":"1","text":"Я demo_value"}]}' | bin/privacy-filter
```

Expect a complete reply with a `local-demo.secret` finding over the same
range. To use the CLI, install the [host client](../../docs/worker.md#start-the-reference-containers)
and use the following personal table in place of the program table.

```toml
[worker]
container = "privacy-guard-demo-worker"
model = "local-demo"
case_sensitive = false
```

The client consumes `container`. The worker selects the mounted socket
with `model`. The adapter receives only `{"case_sensitive":false}` in
its options. The profile is provided separately. After testing, stop the
demo services with `docker compose -f examples/local-model/compose.yaml down`.

## Substitute your own model

1. Pick a versioned ID such as `inventory-v1`. Set `engine` on your
   adapter and use the same value for `model` in the configuration.
   For a separate container, mount the socket volume at
   `/models/inventory-v1` in both containers, writable only by the
   adapter. Update the container name, health check and directory ownership.
2. Pin inference dependencies. Load verified weights once before serving.
   Mount them read-only and preserve the resource limits and isolation.
   A direct program starts once per inspection. Use a resident service
   when model startup would exceed the inspection deadline.
3. Implement `spans(text, options, *, profile)`. Validate options and
   supported profiles. Yield `(start, end, "SECRET")` for each value
   using half-open Python **character** indices in the original text.
   Convert token indices using verified offsets. Cover the entire input
   or raise an exception. An empty iterable means a successful negative.
4. An independent model server in any language can implement
   [Model API v1](../../docs/worker.md#model-api-v1) using **byte** ranges.
   For a custom worker running in a container, implement the separate
   `privacy-worker` command documented under Worker API v1.
5. Test non-ASCII text, long inputs, missing weights and unsupported
   settings. Compare configurations with the
   [evaluation kit](../../tests/evaluation/README.md). Change the model
   ID when changing semantics to invalidate earlier Git approvals.
