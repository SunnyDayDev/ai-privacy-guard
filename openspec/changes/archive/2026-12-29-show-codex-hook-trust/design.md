# Design

## Context

`src/setup.rs` checks three command registrations on disk. BB's `projects`
RPC lists ready environments across the account. The same host `hooks`
handler also serves Git inbox requests. The current panel explains that
installation only records registration. It has no evidence of Codex trust.

The installed Codex app-server exposes `hooks/list` for a working directory.
It returned separate `enabled` and `trustStatus` fields for multiple handlers
on the same event. [Codex hook review](https://learn.chatgpt.com/docs/hooks)
binds trust to a specific definition. The user reviews it with `/hooks`.

## Goals / Non-Goals

**Goals**

Keep the query optional, local to the selected host and independent of Git
polling. Limit the information sent to the panel to actionable states.
Keep a direct path to manual review even if the status protocol is unavailable.

**Non-Goals**

No changes to Rust status or initialization, provider events, past reports or
inspection Decisions. No edits to Codex configuration, automatic approvals,
trust bypasses, terminal scraping or new agent tools.

## Decisions

### Query one environment on demand

Add **Check trust** beside Codex registration. Start at **Not checked**.
On request, clear old results, indicate progress, then show each event and
a **Refresh trust** action. Keep the last check time in component memory.
Invalidate on project reload, hook installation or environment change.
Ignore late replies by request generation and environment identity.

Use a separate typed client RPC and host handler. Bind each row to environment
ID, host ID and path. Re-fetch the visible ready environment, check all three
against the selection and dispatch using server-resolved values. Check the
canonical folder on the host. Reject stale results if the binding changes.
Extending the shared status call would start Codex in every listed project
and during unrelated Git refreshes.

### Ask the host's Codex for its view

Use a bounded stdio adapter for `codex app-server`. Resolve the executable
from trusted host locations independently of the project and use the same
executable for the terminal. Never accept a command or executable path from
a panel request or project. Use a neutral startup directory for the query.
Initialize the protocol, acknowledge initialization, then request `hooks/list`
with only the selected directory in `cwds`. Never start a thread or turn.
Reading trust hashes from configuration would duplicate Codex discovery,
precedence and matching rules.

Correlate replies by ID, validate the negotiated protocol shape and require
one complete row for the requested directory. Bound elapsed time, total
output, individual messages and hook count. Reject invalid UTF-8, unknown
required fields or enum values, load errors and warnings that make coverage
uncertain. Close stdin and reap the child on success, error, timeout and
cancellation. Discard stderr and map failures to a fixed unavailable result.

### Match exact registrations on the host

Keep a pure TypeScript mapper beside the adapter. Map the three Codex event
names to the public labels. Require the selected project's hook source and
file, a synchronous unconditional command handler and the exact installed
Guard invocation for that event. Cover both executable spellings emitted by
`src/setup.rs` with synthetic contract tests. Never execute returned commands.
A same-event match or a substring search could credit another handler.

For a unique match return trust (trusted, untrusted, modified or managed)
and enabled state separately. Show disabled even when trusted. Use **Not
listed** for no match in a complete response and **Unknown** for ambiguous
identity. A failed query replaces the entire snapshot with **Unavailable**.
Only the fixed event and state fields leave the host. Keep commands, hashes,
other hooks and raw diagnostics out of plugin storage, errors and logs.

### Open an interactive terminal on explicit request

Pass the current thread ID into Project hooks. Show **Open Codex** with
the instruction “Enter `/hooks` in Codex, review the Privacy Guard handlers,
then return here and refresh trust.” Keep opening separate from checking.
A positional CLI argument can become a prompt. Injecting keystrokes could
answer a startup question. Supply neither.

Use a client-only launch RPC. Revalidate the environment and thread membership
before creation. The pinned BB SDK supports `terminals.create` with a thread
scope, explicit environment ID and argv start mode. Launch only the resolved
Codex executable, with no prompt, in that scope. Return the new terminal ID
and select it with `experimental_openTerminal`. A thread surface can only
select its own terminals. For unrelated rows, show how to open the matching
project and run `codex` followed by `/hooks` there.

Prevent duplicate clicks during launch. On failed selection, attempt
`if-clean` cleanup only for the newly created terminal. Report when it may
still be open. Never force-close a terminal, read its transcript, send input
or fall back to another environment.

## Risks / Trade-offs

- **Session differences** → Label the result as a host configuration snapshot.
  Existing sessions, a different account or custom provider settings may differ.
- **Version drift** → Treat incompatible Codex or BB responses as unavailable
  and retain manual instructions. Test the pinned SDK and supported protocol.
- **Startup side effects** → Launching interactive Codex may run already trusted
  startup hooks and BB may retain terminal output. Explain this before launch.
  The host account and its installed executables remain trusted.
- **Stale state** → Refresh after review. A status query cannot prove protection
  against future exposures or recover missing tool output.

## Migration Plan

Ship the UI, server and host changes together. No persistent data migration
or hook reinstallation is required. Older hosts retain registration and show
unavailable trust when the new call fails. Rolling back the plugin removes
the new controls and preserves the user's Codex decisions.
