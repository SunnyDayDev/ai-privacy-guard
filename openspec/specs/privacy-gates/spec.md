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

#### Scenario: Review repeated exposures in one thread

- **WHEN** the same matched value appears three times and another value appears once
- **THEN** the header reports two unique values and two repeats
- **AND** the panel groups the three occurrences with a count and keeps each event link, detail and dismissal available
- **AND** multiple detectors flagging the same value at the same position count as one occurrence
- **AND** suppressed occurrences are grouped separately and excluded from alerts
- **AND** inspection failures remain separate alerts and never count as secrets
- **AND** grouping discloses neither values nor reusable value fingerprints through plugin RPC

#### Scenario: An expanded group receives another occurrence

- **WHEN** a live report adds a match to an expanded group
- **THEN** the panel keeps the group expanded and updates its count and individual actions
- **AND** other groups keep their expansion state even when groups move or the oldest match expires

#### Scenario: Compare matches from separate inspection sessions

- **WHEN** a report contains older matches without comparison tags or matches from different plugin runs
- **THEN** the panel offers a history scan and avoids claiming an exact unique count
- **AND** the scan preserves dismissals for matching finding locations

### Requirement: Review staged content

Git MUST inspect only added and replaced lines from the index or outgoing
commits. New content remains subject to hard prohibitions.

#### Scenario: Existing content

- **WHEN** a file contains an unchanged credential or is renamed without edits
- **THEN** the unchanged text is never submitted to any detector
- **AND** deletions and mode changes alone require no content review
- **AND** moving a file into a restricted path is still blocked

#### Scenario: Outgoing history

- **WHEN** a push introduces commits
- **THEN** each commit is checked for additions relative to its parents, including intermediate additions later removed
- **AND** a new branch excludes history already tracked for the destination remote when known
- **AND** merge resolutions are inspected only for lines introduced relative to all parents

#### Scenario: Weak Git signals

- **WHEN** only a broad worker heuristic flags an addition
- **THEN** the default is review
- **AND** the user can choose report, review or block globally or for an individual project
- **AND** repository files cannot silently relax the personal policy, suppress stronger findings or override incomplete inspections

#### Scenario: Share a Git policy with the team

- **WHEN** a repository tracks a regular `.ai-privacy-guard.toml` at its root
- **THEN** by default pre-commit reads the policy in the index and pre-push reads the policy in each outgoing commit
- **AND** unstaged changes have no effect
- **AND** only the Git weak-signal setting is allowed
- **AND** a stricter setting applies immediately
- **AND** a less strict setting requires explicit local trust in that exact policy blob
- **AND** invalid, oversized or non-regular policy entries stop inspection without disclosing their contents

#### Scenario: Explicit worktree policy

- **WHEN** the user's global or per-project Git configuration selects the worktree
- **THEN** both Git checks use the current on-disk policy, including temporary edits
- **AND** only personal configuration can select this mode
- **AND** the scanned content still comes from immutable Git objects
- **AND** invalid files and symlinks stop inspection

#### Scenario: Review and trust a shared policy

- **WHEN** the developer queries the staged policy
- **THEN** the CLI shows the personal, shared and effective settings and the blob ID
- **AND** trust for a different blob ID is refused
- **AND** local trust is revocable and is not included in the repository tree

#### Scenario: Index differs from disk

- **WHEN** the developer removes a staged secret only in the working tree
- **THEN** the staged secret still stops the commit

#### Scenario: Ambiguous finding

- **WHEN** interactive review is unavailable
- **THEN** an unapproved finding stops the commit and produces a local review request

#### Scenario: Review outside the initiating client

- **WHEN** a terminal, GUI or agent encounters an ambiguous Git finding
- **THEN** the CLI and BB can list and approve or reject the same local request
- **AND** a retry repeats inspection and consumes approval only for matching content, policy, findings and operation
- **AND** hard blocks and incomplete scans cannot be approved
- **AND** no input text or remote URL is stored

#### Scenario: A client restores its temporary index

- **WHEN** a client restores the index after a blocked commit
- **THEN** the recorded tree can still be approved while the tree exists and the branch and parents match
- **AND** listing requests is read-only and approval never stages files
- **AND** a different tree cannot use the approval
- **AND** the CLI accepts a unique request ID prefix of at least 12 hexadecimal characters

#### Scenario: Review in the active BB environment

- **WHEN** a visible thread's worktree has a pending Git request
- **THEN** its header links to Privacy and the panel shows the request and its path above the project list or exposure history
- **AND** a failed approval preserves the request for retry
- **AND** other environments with the same project name cannot receive the decision

#### Scenario: Commit and one push

- **WHEN** the reviewer also names the push destination and branch
- **THEN** post-commit verifies the tree, parents and branch before binding approval to the actual commit ID
- **AND** only that commit at that destination can reuse approval once, without a time limit
- **AND** other commits, changed findings and other destinations still require review
- **AND** approvals are revocable and isolated per worktree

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

### Requirement: Scope expensive detectors

A Git-only worker MUST apply to staged and outgoing additions without affecting interactive scans.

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

#### Scenario: Dismiss or restore a group of repeated findings

- **WHEN** a reviewer acts on a collapsed group of repeated findings
- **THEN** the button shows the number of occurrences and changes only those in that group in the selected tab
- **AND** expanding the group allows each occurrence to be dismissed or restored individually
- **AND** later occurrences of the same value still require review

### Requirement: Optional persistent model connection

The CLI MUST support a per-user daemon without making a running daemon a
prerequisite for one-shot checks. Model policy and the v1 response contract
MUST be identical across transports.

#### Scenario: Explicit lifecycle

- **WHEN** the user starts the daemon twice
- **THEN** only one local connection to the isolated container is kept
- **AND** status reports its live state without starting it
- **AND** stopping or killing it releases the connection without stopping the model

#### Scenario: Opt-in on demand

- **WHEN** automatic startup is configured and a model request arrives
- **THEN** concurrent callers share the same daemon
- **AND** rules-only checks never start a daemon

#### Scenario: Configure autostart from the CLI

- **WHEN** the user enables or disables on-demand startup
- **THEN** the CLI persists the setting without changing the running state
- **AND** status reports the setting separately from the live daemon state
- **AND** existing settings and comments are preserved
- **AND** invalid configuration is never overwritten

#### Scenario: Isolated and bounded transport

- **WHEN** an interactive request and a Git request wait behind a running inspection
- **THEN** the interactive request has priority
- **AND** only the matching worker uses the private local socket
- **AND** a failed transaction never becomes a clean response
- **AND** every new connection verifies Docker isolation before receiving input
