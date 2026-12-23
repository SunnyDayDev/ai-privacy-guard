# Local model and v1 protocol

Use the repository checkout for an independent deployment. The model
is optional for the Rust CLI and required for this JSON interface.
Install Python 3.11+, curl, shasum and local Docker with Compose v2.
Use a trusted local Unix socket. Allow 2 GiB for the worker and space
for the image and about 1.65 GB of model files.

Clone the version matching the installed CLI, then start the worker.

```sh
git clone --branch v0.3.0 --depth 1 https://github.com/SunnyDayDev/ai-privacy-guard.git
cd ai-privacy-guard
engine/start
python3 tests/smoke.py
```

For BB model modes without changing agent hook defaults, put the client
on the BB server at the path below. Keep this checkout in place. If that path
already exists, verify the existing client before changing it.

```sh
mkdir -p "$HOME/.local/bin"
ln -s "$PWD/bin/privacy-filter" "$HOME/.local/bin/privacy-filter"
printf 'hello' | "$HOME/.local/bin/privacy-guard" scan --detector model
```

The start script verifies pinned SHA-256 values for the tokenizer, INT8
graph and data from [OpenAI Privacy Filter](https://huggingface.co/openai/privacy-filter),
builds the image and mounts weights read-only. The model is licensed
separately under Apache 2.0. No API key is needed. The running process
uses ONNX Runtime CPU with no container network or Docker log driver.
Initial download and build require network access. The model directory
is ignored by Git and excluded from the Docker build.
For an offline host, transfer the image and verified model directory,
then run `docker compose -f engine/compose.yaml up -d --no-build --wait`.

A compatible running container can be reused by setting
`AI_PRIVACY_CONTAINER` to its name for `bin/privacy-filter`.
A compatible external CLI can also be selected by absolute path in the
Rust configuration. No second inference service is required.

## Persistent connection

Use [the CLI commands](../README.md#optional-persistent-model-connection)
with the updated host-side `bin/privacy-filter`. A compatible running model
can stay in place. The v0.2.0 client only supports one-shot checks. Stop the
daemon before updating the checkout, switching Docker context, changing a
wrapper or replacing the container. Start it again after the change.

The CLI selects `worker`, then `git_worker` if only Git has a worker, then
`~/.local/bin/privacy-filter`. The selection controls which worker can
autostart the daemon. Other worker paths or container overrides use the
one-shot path. A wrapper must preserve the CLI's environment and execute
the updated client. Use absolute paths and set any custom container name
consistently. A third-party v1 executable can continue to run one-shot.

Mail and other direct calls to `bin/privacy-filter` reuse an already
running connection for the same client and container. They never start a
daemon on their own. No caller sends input again after a failed transaction.
An interrupted check, timeout or full queue results in an inspection error.
The next request can reconnect after verifying isolation again.

The queue holds up to 16 waiting inspections. Context requests take
priority over mail, then Git. A running inspection completes first, so
large batches can still cause interactive timeouts. For a strict deadline,
start the daemon manually before the first check. Status tracks the local
bridge process and does not run inference or poll Docker.

## One JSON request on stdin, one response on stdout

```sh
echo '{"version":1,"profile":"mail","mode":"redact","items":[{"id":"1","text":"Example <sample@example.org>"}]}' | bin/privacy-filter
```

Use opaque unique IDs of 1–64 ASCII letters, digits, dots, underscores or
hyphens. Up to 512 items, 512 KiB of original UTF-8 in total and 4 MiB of
request JSON. Supported profiles are mail, context and git.

- Require exit code 0, version 1 and complete status for the batch and
  every item in order. Reject missing IDs, invalid ranges, errors or timeouts.
- Each finding carries category, rule_id, source, start and end. Offsets
  are half-open UTF-8 byte positions in the original text, including CRLF.
  Scan mode returns no text. Redact mode adds redacted_text. Do not log it.
- The mail profile preserves names and masks common contact information.
  See [policy.json](../engine/policy.json). Restart after any change.
  Client and worker verify the policy revision and engine version.
- Inputs are processed serially with overlapping 1024-token windows.
  The decoder groups the highest-scoring token labels. It can misclassify
  spans. The Rust credential policy ignores ordinary URLs and identity fields.
  Mail redaction has broader coverage and is independent of that policy.

Never forward original content when filtering fails. Treat masked text as
untrusted input. Keep application-specific restrictions on protected messages.
