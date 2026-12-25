## Why

Callers need a local way to remove detected values from text before sharing
it. Model adapters recognize different categories, so callers need a stable
vocabulary across model changes.

## What Changes

- Add `privacy-guard redact` with the alias `mask` for UTF-8 stdin.
- Combine built-in detections with one configured worker's findings.
- Share 13 placeholders and deterministic overlap handling between the CLI
  and the worker's new `mask` profile.
- Withhold output on invalid input or incomplete inspection.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `privacy-gates` adds explicit redaction independent of forwarding decisions.
- `local-worker` adds a mask profile with a shared placeholder vocabulary.

## Impact

The Rust CLI, Worker API v1 profile selection, Python client, daemon and
container packaging change together. Existing inspection commands and
profiles retain their behavior. Automatic BB message editing, multiple
models per request and reversible replacements are out of scope.
