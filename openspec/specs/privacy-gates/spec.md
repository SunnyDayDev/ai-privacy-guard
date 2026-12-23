# Privacy gates Specification

## Purpose

Screen text locally, identify possible exposures and preserve developer control.

## Requirements

### Requirement: Inspect before forwarding

Enabled integrations MUST reject unapproved credentials and incomplete required scans.

#### Scenario: An outbound prompt contains a credential

- **WHEN** BB or an agent hook inspects a credential in outgoing text
- **THEN** it rejects the prompt with a safe explanation
- **AND** the explanation contains no original value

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

### Requirement: Separate exposure from prevention

BB MUST identify possible exposures by thread and event without duplicating sensitive text.

#### Scenario: A tool emits a key

- **WHEN** a recorded tool result contains a key
- **THEN** the session indicates a possible exposure
- **AND** a side panel links to the event without storing its contents

#### Scenario: Distinguish multiple findings in one event

- **WHEN** a reviewer opens the details of a finding
- **THEN** the panel uses the original event to identify the source, line and likely field name
- **AND** a separate explicit reveal temporarily displays only the selected match
- **AND** no match text is stored in the report, notification, log or plugin RPC
- **AND** an unavailable or mismatched event cannot reveal a value

### Requirement: Review staged content

Git MUST check the index and preserve hard prohibitions.

#### Scenario: Index differs from disk

- **WHEN** the developer removes a staged secret only in the working tree
- **THEN** the staged secret still stops the commit

#### Scenario: Ambiguous finding

- **WHEN** interactive review is unavailable
- **THEN** a finding that requires confirmation stops the commit

### Requirement: Independent integrations

Setup MUST be idempotent and preserve unrelated hooks.

#### Scenario: Repeat installation

- **WHEN** a user initializes the same project twice
- **THEN** only one managed entry per event runs
- **AND** unrelated hook entries survive
- **AND** newly installed handlers follow existing handlers so their trust positions are preserved

#### Scenario: An existing shell pre-push reads the ref updates

- **WHEN** a managed check accepts the push
- **THEN** the existing executable POSIX shell hook receives the original arguments and the full Git ref stream exactly once
- **AND** a failure of either check stops the push

### Requirement: Scope expensive detectors

A Git-only worker MUST apply to staged and outgoing blobs without affecting interactive scans.

#### Scenario: Git inference unavailable

- **WHEN** only the Git worker is configured and it cannot be reached
- **THEN** Git inspection is incomplete
- **AND** a clean prompt can still pass built-in checks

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

### Requirement: Review BB false positives

The user MUST be able to override a single inspected submission and suppress or restore a recorded finding.

#### Scenario: User explicitly sends a benign example

- **WHEN** the user submits a draft through this plugin's one-time send action
- **THEN** the BB guard permits this submission only and suppresses matching user input when recorded
- **AND** the same text in a tool result or a later ordinary send has no exemption
- **AND** an incomplete required inspection cannot be overridden

#### Scenario: Dismiss a recorded finding

- **WHEN** the user marks a finding as not secret
- **THEN** it remains in Suppressed across scans and contributes no badge or header alert
- **AND** restoring it returns it to the active list
