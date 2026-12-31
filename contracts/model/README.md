# Model API v1

The worker maintainers own this prediction contract. An implementation
provides `model` generation 1 independently of its package version, runtime,
hardware and location. The worker consumes it. Published v1 socket messages
are unchanged. This revision adds a one-shot executable transport and an
optional owner route table outside the messages. No migration is needed.

## Implement a provider

Use the [request and response examples](../../docs/worker.md#model-api-v1),
[category vocabulary](../../docs/worker.md#masking-vocabulary) and
[transport limits](../../docs/worker.md#executable-bridge). The only fields
are the following.

| Direction | Required fields |
| --- | --- |
| Request | Integer `version` 1, string `model`, string `profile`, object `options`, string `text` |
| Success | Integer `version` 1, matching `model`, string `status` equal to `complete`, matching `options`, array `spans` |
| Array element | Three entries in order, integer start, integer end, string category |

Reject invalid UTF-8, repeated keys, unexpected fields, wrong model IDs,
unsupported profiles and options. Booleans are distinct from integers.
Measure the 16 KiB options limit in compact UTF-8 JSON with finite numbers.
Echo the same nested types and values. The name is 1–40 ASCII letters,
digits, dots, underscores or hyphens starting with a letter or digit.
`mask` callers arrive as `context`. Operate on at most 512 KiB of original
UTF-8 including any CRLF. Each span must satisfy
`0 <= start < end <= byte length` on code point boundaries. Return at
most 16,000 spans in any order. Overlap and adjacency are valid. A bad
span invalidates the response. Leave rules, masking and Decisions to the
caller. Report failure with a nonzero program exit or an error reply
such as `{"status":"error"}` without spans or diagnostics.

One request per invocation or socket connection. The reference socket
also answers the separate raw health probe `ping` with `ready`. Independent
callers can overlap. Keep item data in memory only, scope options to each
request and implement deadlines and cancellation for any downstream work.
Never log inputs or place them in arguments. The selected owner trusts
the entire route with original text. See [deployment and recovery
limits](../../docs/worker.md#route-a-model-independently).

## Check a provider

Use Python 3.11+ from this source tree. No CLI, BB, inference packages or
registration are required by the [checker](check.py).

```sh
python3 contracts/model/check.py --model local-demo --program "$PWD/examples/model-transport/predict.py"
printf '%s' '{"case_sensitive":false}' | python3 contracts/model/check.py --model local-demo --program "$PWD/examples/model-transport/predict.py" --options-stdin
```

Substitute your model ID and absolute executable path, or use
`--socket /absolute/path/to/model.sock` instead of `--program`.
Choose one supported profile with `--profile context` (default), `git`
or `mail`. Options default to `{}`. Supply at most 16 KiB of synthetic
JSON on stdin with `--options-stdin`. Omit the model selector in options.

The checker sends empty and multibyte items, incompatible identities,
versions, profiles and options, excessive inputs and a recovery request.
It checks complete responses with the worker's validator. Exit 0 means
these probes passed. Exit 1 signals failure without printing exchange
data. This cannot verify accuracy, service identity or retention practices.
The [integration suite](../../tests/test_model_transport.py) runs the same
checks against the independent program and the reference demo socket.
