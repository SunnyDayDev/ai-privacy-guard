# BB plugin Specification

## Purpose

Control automatic checks, view inspection status and manage hooks from BB.

## Requirements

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

### Requirement: Control dispatch and audit independently

The BB settings and Privacy · Context MUST distinguish the configured modes,
the coverage actually obtained and the availability of the current report.

#### Scenario: Start with automatic checks disabled

- **WHEN** a new installation receives ordinary messages or thread updates
- **THEN** automatic inspection is disabled and Review explains where to enable it
- **AND** an explicit history scan is available independently when the recorded event mode is enabled
- **AND** setting that mode to off disables the rescan control and the server declines a rescan request

#### Scenario: Select a detector strategy

- **WHEN** automatic checks are enabled
- **THEN** Review displays the separate send and audit choices and warns that attachments go unchecked
- **AND** either surface can use the configured CLI, isolated rules or model, a combination, or no detector
- **AND** in either-detector mode rule Findings take precedence over overlapping model predictions and disjoint predictions survive
- **AND** reverse confirmation keeps overlapping rules and optionally strong rules, without reporting independent model-only matches
- **AND** ranges touching at a single endpoint do not confirm each other

#### Scenario: Read inspection progress and degraded coverage

- **WHEN** a user opens Review
- **THEN** the panel distinguishes an unavailable report, an incomplete scan, no checked events and the last checked event
- **AND** rules fallback for a submission and the number of recorded events with rules fallback are visible independently of secret counts
- **AND** invalid audit exception settings display a separate notice
- **AND** a failed rescan request shows a failure without inventing a completed result

#### Scenario: Navigate counts and bulk actions

- **WHEN** the reviewer switches between Active and Suppressed
- **THEN** list selectors count occurrences and the selected list separately summarizes unique groups, repetitions and inspection failures
- **AND** sidebar metadata and the exposure header exclude suppressed matches and distinguish incomplete coverage
- **AND** Dismiss all targets the active list only and a failed change invites a retry
- **AND** Explain all excludes inspection failures and is disabled for review groups missing required locations

### Requirement: Review project submissions

Submissions MUST distinguish a dispatch attempt from a recorded exposure.

#### Scenario: Open project diagnostics

- **WHEN** the user switches from Review to Submissions
- **THEN** the plugin shows recent attributed decisions for the current project across its threads, newest first
- **AND** the user can distinguish a block, incomplete inspection, exception applied and invalid exception settings
- **AND** available metadata includes time, plugin, operation, category, line and preset labels without message text
- **AND** loading, empty and unavailable history have distinct displays with no underlying diagnostic text
- **AND** the list is limited to entries from the last 15 minutes within the latest 64 decisions across projects and clears on plugin restart

#### Scenario: Choose identifiers for a rule

- **WHEN** the user expands the scope picker
- **THEN** the current project is preselected and project and plugin choices show IDs alongside available names
- **AND** a copyable selection appears only when both dimensions have entries and describes all selected combinations
- **AND** a lookup failure shows an unavailable state and choosing IDs never saves or enables an exception

### Requirement: Manage hooks on the selected BB host

Project hooks MUST show which environment will change and require confirmation
before requesting installation.

#### Scenario: Inspect project folders

- **WHEN** the user opens Project hooks or refreshes the list
- **THEN** the plugin lists ready environments with folders, current environment first when available, and shows each path and registration state
- **AND** a failed status lookup labels that host's CLI unavailable without offering installation on that row or hiding unrelated folders
- **AND** refreshing clears an outstanding installation choice

#### Scenario: Confirm or cancel installation

- **WHEN** the user selects Codex, Claude or Git for a folder
- **THEN** the panel asks for confirmation, allows cancellation without installation and disables duplicate requests while busy
- **AND** confirmation sends only the selected operation for the matching environment and path and updates that row on success
- **AND** a missing or moved environment fails without installing in a substitute folder
- **AND** a failed operation shows a safe error and allows retry

#### Scenario: Review Git inbox state

- **WHEN** Privacy · Git opens with a current environment
- **THEN** the reviewer sees its path, pending requests before unused approvals, and a manual refresh action
- **AND** a failed refresh reports unavailable Git review rather than an empty inbox
- **AND** an outdated pre-push hook links to Project hooks for an explicit update
- **AND** a combined push approval is offered only for a commit with post-commit and pre-push handlers installed
- **AND** without a current environment the panel starts with Project hooks
