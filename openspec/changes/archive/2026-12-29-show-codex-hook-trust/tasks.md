# Tasks

## 1. Read Codex trust on the selected host

- [x] 1.1 Translate the privacy-gates scenarios into failing synthetic BB tests. Confirm that registration alone currently cannot distinguish three installed but untrusted handlers from trusted ones.
- [x] 1.2 Add the pure event mapper and bounded schemas. Verify both command forms from `src/setup.rs`, mixed trust, disabled and managed handlers, duplicates, missing handlers, wrong sources, lookalikes and unrelated same-event commands with table tests.
- [x] 1.3 Add the host adapter for a trusted Codex executable and a single-directory `hooks/list` query. Use a fake stdio process to verify initialization, response IDs, clean shutdown, cancellation, timeouts, size limits, malformed replies, load errors and unavailable versions. Assert no turn or trust mutation occurs.
- [x] 1.4 Wire the separate status call through `contract.ts`, `host.ts` and `server.ts`. Extend the dispatch harness to verify the selected host, canonical path checks, stale or moved environments, safe errors and absence of raw data in replies, logs and storage. Confirm Git polling never starts Codex.
- [x] 1.5 Document the optional protocol, host trust boundary and snapshot limitations in `docs/architecture.md`. Compare the documented data crossing each boundary with the schemas.

## 2. Show per-event trust in Project hooks

- [x] 2.1 Add failing UI tests for on-demand checks, mixed statuses beside registration, refresh after review, failure after success, reinstall, overlapping requests and two environments with the same project name. Confirm the missing controls cause the initial failure.
- [x] 2.2 Implement the row controls and transient status display in `app.tsx` with accessible text and scoped styles. Verify the UI tests pass and Git and Claude actions remain usable when Codex is unavailable.
- [x] 2.3 Update the README and plugin skill with the trust states and refresh steps. Check the labels against the UI tests and explain why a snapshot cannot confirm past inspection.

## 3. Hand off to interactive Codex

- [x] 3.1 Write failing server and navigation tests for an explicit click, a linked environment, stale or unrelated targets, non-client callers, duplicate clicks, launch failure and refused tab selection. Assert no automatic terminal input, transcript reads or trust changes.
- [x] 3.2 Implement the client-only launch action and thread-scoped terminal creation. Verify with the fake SDK that only the trusted executable starts, with no prompt, in the chosen environment and that no project-supplied command or alternate directory is accepted.
- [x] 3.3 Add **Open Codex**, manual `/hooks` guidance, terminal selection and failure recovery. Verify only the newly created terminal is eligible for conditional cleanup and no failed launch causes an automatic retry.
- [x] 3.4 Document the terminal workflow, startup side effects and fallback in the README and plugin skill. Walk through the instructions with a disposable project and isolated Codex configuration, without granting trust or enabling hooks on a developer project.

## 4. Verify integration

- [x] 4.1 Run `npm run spec:check`, `npm --prefix integrations/bb test`, `npm --prefix integrations/bb run typecheck` and `bb plugin build integrations/bb`. Record results and any environment limits.
- [x] 4.2 In a disposable BB environment, verify registration, trust check, terminal selection and refresh together with synthetic handlers. Confirm the standalone CLI still reports registration independently and an unavailable Codex leaves Git review operational.
