# Design

## Context

The 0.5.0 CLI embeds policy, reads TOML in Scanner and stores encrypted
history in one redb database. BB combines detector passes. The Python
worker accepts independent model implementations but embeds routing
assumptions. Installation aligns plugin and CLI tags.

## Goals / Non-Goals

Allow independent modules to implement published boundaries and run without
rebuilding the CLI. Keep default hooks, wire v1, direct clients and existing
encrypted data compatible. Preserve current review scope and failure signals.
The design covers selection at request boundaries. Live code unloading,
automatic copying of state, distributing weights and hosting services are
outside this change.

## Decisions

Use narrow Rust and Python interfaces inside processes and bounded messages
for separately distributed providers, avoiding native ABI coupling. Keep
the default assembly available without extra processes. Select components
from a personal modules.toml, optionally under profiles/NAME. A named profile
is complete and never silently inherits another profile's detector settings.
Reserve host controls, executable selection and storage for the account.
Keep personal enforcement mode independent. Resolve the selection once per
invocation. Direct model and worker callers keep their own configuration.

Use separate contracts for detection and inspection strategy. Model adapters
own runtime and placement. Consumers validate evidence before decisions.
Store selection is independent of encryption. Preserve the existing encrypted
format, use distinct identities for new stores and require explicit opt-in
for plaintext. Unsupported capabilities fail without implicit replacements.
Version distributed packages independently and keep wire compatibility tied
to public contracts. See the architecture requirements and Beads apg-81c.

## Risks / Trade-offs

A selected provider has the user's trust and can see its input. Bound data
and diagnostics even with trusted programs. An unencrypted store exposes
records to anyone able to read it. Selection errors must not change earlier
state. Returning to the prior configuration selects the original store.
A changed backend or format needs a separate migration to carry data over.
Unknown APIs, storage formats or unsupported options require a visible error.
