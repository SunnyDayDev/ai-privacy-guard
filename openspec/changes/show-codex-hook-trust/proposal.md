# Proposal

## Why

BB users can see Codex hooks marked installed even when Codex skips all
three Privacy Guard handlers. A missing tool response in BB history can
leave the user with no second opportunity to inspect it.

## What Changes

- In **Privacy · Git → Project hooks**, keep registration visible and show
  the trust and enabled state that Codex reports for each Guard handler in
  the chosen environment. Make missing evidence and failed checks explicit.
- Let users refresh the result after installation or review. Explain that
  this is a snapshot of the host configuration and cannot prove execution.
- Offer **Open Codex** in the selected project's BB terminal with instructions
  to enter `/hooks` and review the handlers there. Give manual steps when
  BB cannot open a terminal in that environment.
- Leave every trust decision to the user in Codex.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `privacy-gates` covers project hook setup, per-handler Codex trust reporting
  and the handoff from BB to Codex for review.

## Impact

The BB panel, server and host adapter gain an optional Codex status query
and a user-initiated terminal action. The existing public CLI, Git review,
Claude hooks, inspection policy, BB dispatch and exposure audit stay unchanged.
This change does not capture MCP results, reconstruct past exposures, change
Codex trust settings or require Codex for other integrations.
