# Privacy gates Specification

## Purpose

Screen text at the CLI, agent and BB dispatch boundaries and keep hook setup independent.

## Requirements

### Requirement: Inspect before forwarding

Enabled integrations MUST reject unapproved credentials and incomplete required scans.

#### Scenario: An outbound prompt contains a credential

- **WHEN** BB or an agent hook inspects a credential in outgoing text
- **THEN** it rejects the prompt with a safe explanation
- **AND** the explanation contains no original value

#### Scenario: Distinguish an assignment from a signed link

- **WHEN** a worker reports an otherwise actionable `SECURE_URL` span consisting of an ordinary assignment such as `token=CHANGE_ME` or the prefix `token=`
- **THEN** the CLI reports a `credential` finding at the original byte range with the same decision
- **AND** this classification grants no assignment or model exceptions
- **AND** signed links and sensitive parameters immediately following a query or fragment delimiter keep the `signed_url` category
- **AND** ordinary links without a sensitive marker remain outside agent findings

#### Scenario: An outgoing message includes an attachment

- **WHEN** a BB message contains an attachment without text or with clean text
- **THEN** the guard allows dispatch without reading the attachment
- **AND** if text is present, findings or incomplete text inspection still block dispatch

#### Scenario: A required detector fails

- **WHEN** a configured worker times out or returns incomplete coverage
- **THEN** automatic forwarding and automatic commit stop

#### Scenario: Safe credential use

- **WHEN** a secret tool stores a value and only returns destination metadata
- **THEN** the guard does not open the file or flag the destination alone

### Requirement: Independent integrations

Setup MUST be idempotent and preserve unrelated hooks.

#### Scenario: Repeat installation

- **WHEN** a user initializes the same project twice
- **THEN** only one managed entry per event runs
- **AND** unrelated hook entries survive
- **AND** newly installed handlers follow existing handlers so their trust positions are preserved

#### Scenario: Old managed push hook

- **WHEN** a managed push hook lacks destination metadata
- **THEN** status identifies the hook as outdated without rewriting it
- **AND** BB offers an explicit update before a combined approval can be used
- **AND** the update preserves the existing chained hook

#### Scenario: An existing shell pre-push reads the ref updates

- **WHEN** a managed check accepts the push
- **THEN** the existing executable POSIX shell hook receives the original arguments and the full Git ref stream exactly once
- **AND** a failure of either check stops the push

### Requirement: Select BB detectors independently

BB MUST allow separate policies and failure handling for dispatch and audit without changing Git, mail or agent hooks.

#### Scenario: Confirm a rule with the local model

- **WHEN** a reviewable rule fires in rules-first confirmation mode
- **THEN** only an overlapping model prediction confirms that finding
- **AND** a complete negative prediction clears it even if the worker repeats the rule
- **AND** the strong rule setting preserves mandatory blocks unless explicitly overridden

#### Scenario: Optional model fails

- **WHEN** model inspection fails with rules fallback selected
- **THEN** built-in rules decide and degraded coverage is visible
- **AND** with strict failure handling the send stops or the event is marked incomplete

#### Scenario: Check every message with the model and strong rules

- **WHEN** a BB surface uses model screening with strong rules
- **THEN** the model checks even text without rule hits
- **AND** a model miss clears reviewable matches but never clears strong rules
- **AND** a model-only match remains visible

### Requirement: Report standalone inspection outcomes

The public `scan` command MUST accept UTF-8 text on stdin without BB and
distinguish a completed inspection from a failure without echoing the input.

#### Scenario: Complete a scan

- **WHEN** inspection completes with no Findings
- **THEN** the CLI exits with code 0 and returns JSON with status `complete`, Decision `allow` and an empty Findings array
- **AND** a completed scan with Findings exits with code 1 and reports their categories, Decisions and half-open UTF-8 byte ranges
- **AND** a `block` Decision takes precedence over `review` when both occur

#### Scenario: Reject an incomplete scan

- **WHEN** the input exceeds 512 KiB, contains a NUL byte, is invalid UTF-8 or a required detector fails
- **THEN** the CLI exits with code 2 and a safe diagnostic without returning a completed scan

#### Scenario: Select a detector explicitly

- **WHEN** a caller requests `scan --detector rules`
- **THEN** the scan uses built-in rules without running the configured worker
- **AND** `scan --detector model` returns only eligible model predictions and fails if model inspection is unavailable

### Requirement: Respond to agent lifecycle events

Codex and Claude hooks MUST return host-specific JSON for the requested
event. An empty object indicates a completed check with no Findings.

#### Scenario: Inspect the event payload

- **WHEN** the hook receives a matching UserPromptSubmit, PreToolUse or PostToolUse event
- **THEN** inspection uses the prompt, tool input or tool response respectively
- **AND** for structured tool data with no initial hits, inspection also checks decoded string values
- **AND** a missing required field, mismatched event or invalid JSON produces an incomplete inspection response distinct from a clean result

#### Scenario: Stop a prompt or tool invocation

- **WHEN** the hook finds a credential or cannot complete inspection before submission or tool execution
- **THEN** a prompt receives a block decision and Claude also receives a request to suppress the original prompt
- **AND** a PreToolUse response denies permission without including the input

#### Scenario: Handle a tool result after execution

- **WHEN** PostToolUse detects a credential or cannot complete inspection
- **THEN** Codex receives a block decision
- **AND** Claude receives replacement output for Bash and MCP tools and a stop request for other tools
- **AND** these responses cannot undo an exposure that already occurred

### Requirement: Respect installation boundaries

Installation MUST keep BB optional and leave project hook activation to the user.

#### Scenario: Install a release binary

- **WHEN** the installer downloads a supported release
- **THEN** it checks the binary against the release checksum and runs its version check before replacing the installed CLI
- **AND** a missing or mismatched checksum stops installation before the binary runs
- **AND** installing the CLI enables no project hooks and installs the BB plugin only on explicit opt-in

#### Scenario: Inspect or initialize selected hooks

- **WHEN** a user runs `status` or selects specific targets with `init`
- **THEN** status reports hook states without installing anything and initialization writes only selected targets
- **AND** a symlink in a selected agent configuration path causes a conflict without writing through the link

### Requirement: Show Codex trust separately from project registration

BB MUST let a user check each Privacy Guard handler in Privacy · Git → Project hooks.
The panel MUST distinguish registration on disk, Codex trust and whether
Codex enables the handler. A configuration snapshot MUST NOT imply that a
particular session ran a hook or completed an inspection.

#### Scenario: An installed project has mixed trust

- **WHEN** a user checks Codex trust for a project with all three handlers installed
- **AND** Codex reports a trusted UserPromptSubmit, an untrusted PreToolUse and a modified PostToolUse
- **THEN** the panel keeps the installed registration and labels each event with its own status
- **AND** untrusted and modified handlers visibly require review even when enabled
- **AND** a trusted but disabled handler is visibly disabled

#### Scenario: Only the exact project handlers count

- **WHEN** Codex lists an unrelated trusted handler for the same event, a handler from another folder or a similar command
- **THEN** none can confer trust on a Guard handler
- **AND** an absent handler in a complete listing is shown as not listed and an ambiguous match as unknown
- **AND** the panel distinguishes policy-managed trust from user trust

#### Scenario: A trust check cannot complete

- **WHEN** Codex is unavailable, the query times out, or the reply is invalid, incomplete or for another environment
- **THEN** the panel replaces any previous trust result with an unavailable state and offers a retry
- **AND** registration, installation and Git review remain independently usable
- **AND** the plugin keeps raw hook definitions, hashes, diagnostics and process output out of its UI, RPC responses, logs and stored state

#### Scenario: Recheck after reviewing or reinstalling hooks

- **WHEN** the user returns from Codex and refreshes trust in the same project
- **THEN** the panel shows the latest result for that environment only
- **AND** reinstalling hooks or changing the environment invalidates previous results
- **AND** a late reply cannot replace a newer result or populate another row

### Requirement: Open Codex for manual hook review in BB

BB MUST offer a user-initiated handoff from Project hooks to interactive Codex
in the selected environment. The plugin MUST leave review and trust decisions
to the user in Codex.

#### Scenario: Open a project terminal

- **WHEN** the user selects Open Codex for a ready environment available to the current thread
- **THEN** BB opens a new terminal running Codex on that environment's host in its project folder
- **AND** the panel tells the user to enter `/hooks` manually, review the Guard handlers and refresh trust afterward
- **AND** the plugin supplies no prompt, sends no keystrokes and grants no trust

#### Scenario: Check status without starting a review

- **WHEN** the user opens Project hooks, installs hooks or checks trust
- **THEN** the plugin does not open a terminal, start an agent turn or change Codex trust
- **AND** opening Codex alone never changes a reported trust status to trusted

#### Scenario: The selected environment cannot be opened

- **WHEN** the selected environment has moved, is no longer ready or is unavailable to this thread
- **THEN** the plugin refuses to launch there and never substitutes another environment
- **AND** the user sees how to refresh the selection and run Codex in the intended project manually

#### Scenario: Terminal launch or navigation fails

- **WHEN** BB cannot create or display the terminal
- **THEN** the user sees a safe failure notice and manual instructions for `codex` and `/hooks`
- **AND** the plugin never retries the launch automatically or interferes with an existing terminal

### Requirement: Mask text with a common vocabulary

The CLI MUST offer explicit local redaction of UTF-8 stdin. Privacy Guard
owns the placeholders. A model supplies only typed ranges.

#### Scenario: Return masked text instead of an inspection report

- **WHEN** a caller runs `privacy-guard redact` (alias `mask`) with at most 512 KiB of valid UTF-8 without NUL
- **THEN** the CLI writes only the transformed text with exit 0, preserving untouched bytes including line endings
- **AND** input with no matches passes through unchanged, including empty input
- **AND** built-in rules work without a worker and cover a private key through its matching footer or end of input
- **AND** inspection exceptions and review decisions do not suppress masking

#### Scenario: Select a single model with different coverage

- **WHEN** a personal worker is configured and the input is nonempty
- **THEN** the CLI combines built-in ranges with validated findings from one Worker API request with `profile=mask` and `mode=scan`
- **AND** the CLI uses the local worker vocabulary and overlap priority across all ranges, including built-in matches
- **AND** the CLI renders the output locally without accepting replacement text from the worker

#### Scenario: Refuse unsafe output

- **WHEN** input is invalid, a configured worker fails or its reply contains an unknown wire category, unexpected text or an invalid UTF-8 boundary
- **THEN** the CLI exits 2 with no text on stdout and no input in diagnostics
