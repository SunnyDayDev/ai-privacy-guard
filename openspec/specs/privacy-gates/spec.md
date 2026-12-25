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
