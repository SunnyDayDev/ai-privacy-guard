# Spec Delta

## ADDED Requirements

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
