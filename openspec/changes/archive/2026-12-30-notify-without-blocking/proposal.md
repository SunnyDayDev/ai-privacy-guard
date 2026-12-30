## Why

Repeated false positives can interrupt an agent or Git operation. Operators
need visible coverage without mandatory decisions on each warning.

## What Changes

Add personal notify mode for agent and Git hooks, explicit global registration
and independent asynchronous BB notification settings. Preserve block mode
and direct application inspection. Ship the new contracts with 0.4.0.

## Capabilities

### Modified Capabilities

- privacy-gates
- installation
- git-review
- bb-plugin
- bb-exposure

## Impact

Notification mode allows sensitive text to pass. It cannot revoke an
exposure. A user must select it explicitly. Independent hooks still apply.
