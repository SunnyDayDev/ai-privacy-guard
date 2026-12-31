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
- **AND** with strict failure handling block mode stops the send, notify warns about incomplete dispatch inspection and audit marks the event incomplete

#### Scenario: Check every message with the model and strong rules

- **WHEN** a BB surface uses model screening with strong rules
- **THEN** the model checks even text without rule hits
- **AND** a model miss clears reviewable matches but never clears strong rules
- **AND** a model-only match remains visible

### Requirement: Show Codex trust separately from project registration

BB MUST let a user check each Privacy Guard handler in Privacy → Git → Project hooks.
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

The BB settings and Privacy → Context MUST distinguish the configured modes,
the coverage actually obtained and the availability of the current report.

#### Scenario: Start with automatic checks disabled

- **WHEN** a new installation receives ordinary messages or thread updates
- **THEN** automatic inspection is disabled and Context explains where to enable it
- **AND** an explicit history scan is available independently when the recorded event mode is enabled
- **AND** setting that mode to off disables the rescan control and the server declines a rescan request

#### Scenario: Select a detector strategy

- **WHEN** automatic checks are enabled
- **THEN** Context displays the enforcement mode and separate send and audit choices and warns that attachments go unchecked
- **AND** either surface can use the configured CLI, isolated rules or model, a combination, or no detector
- **AND** in either-detector mode rule Findings take precedence over overlapping model predictions and disjoint predictions survive
- **AND** reverse confirmation keeps overlapping rules and optionally strong rules, without reporting independent model-only matches
- **AND** ranges touching at a single endpoint do not confirm each other

#### Scenario: Read inspection progress and degraded coverage

- **WHEN** a user opens Context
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

- **WHEN** the user switches from Context to Submissions
- **THEN** the plugin shows recent attributed decisions for the current project across its threads, newest first
- **AND** the user can distinguish a block, a non-blocking warning, incomplete inspection, exception applied and invalid exception settings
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
- **THEN** the plugin checks and lists only ready folders belonging to the current thread’s project, with the current environment first when available
- **AND** it shows the project, host, path and registration state and never checks another project even if the names match
- **AND** a failed status lookup labels that host's CLI unavailable without offering installation on that row or hiding unrelated folders
- **AND** refreshing clears an outstanding installation choice

#### Scenario: Resolve the selected project safely

- **WHEN** the current project has no ready folders or its identity cannot be verified
- **THEN** the panel distinguishes an empty selection from an unavailable lookup and offers refresh
- **AND** neither case checks other projects or offers their installation controls
- **AND** changing threads discards the previous folders, trust snapshots and unconfirmed actions
- **AND** a stale target with a changed project, host or path cannot install hooks, obtain a trust snapshot or start Codex

#### Scenario: Confirm or cancel installation

- **WHEN** the user selects Codex, Claude or Git for a folder
- **THEN** the panel asks for confirmation, allows cancellation without installation and disables duplicate requests while busy
- **AND** confirmation sends only the selected operation for the matching environment and path and updates that row on success
- **AND** a missing or moved environment fails without installing in a substitute folder
- **AND** a failed operation shows a safe error and allows retry

#### Scenario: Review Git inbox state

- **WHEN** Privacy → Git opens with a current environment
- **THEN** the reviewer sees its path, pending requests before unused approvals, and a manual refresh action
- **AND** a failed refresh reports unavailable Git review rather than an empty inbox
- **AND** an outdated pre-push hook links to Project hooks for an explicit update
- **AND** a combined push approval is offered only for a commit with post-commit and pre-push handlers installed
- **AND** without a current environment the panel starts with Project hooks

### Requirement: Navigate a single Privacy panel

The thread side panel MUST have one fixed Privacy entry with a shield icon.
Context, Submissions and Git MUST be accessible as internal tabs.

#### Scenario: Open and switch sections

- **WHEN** a user opens Privacy without a target
- **THEN** Context is selected and only the active section is displayed
- **AND** pointer and keyboard navigation select the other sections without opening another fixed entry
- **AND** leaving a section clears temporary reveals and unconfirmed hook choices
- **AND** opening an individual Git review still creates a separate closable detail tab

#### Scenario: Follow a target from a different section

- **WHEN** the user follows a Git alert or returns from a completed Git review
- **THEN** the same Privacy panel selects Git and shows current requests
- **AND** an exposure alert selects Context and Active
- **AND** a Finding link selects Context and the matching list even from Git or Submissions
- **AND** navigation alone never reveals a value or grants approval

### Requirement: Show vault state and adoption in Privacy

BB MUST present the CLI's actual vault status separately from inspection progress, approval state and exposure counts.

#### Scenario: Opt in to server history

- **WHEN** a user opens Privacy settings
- **THEN** identify the server vault and distinguish loading, unconfigured, paused, ready, incompatible and unavailable states
- **AND** provide CLI setup guidance when unconfigured, with no automatic setup, key collection or policy change
- **AND** adoption explains the recording of values and limited context, identifies the thread and asks for explicit confirmation
- **AND** cancellation changes nothing and migration failure offers retry without claiming completion

#### Scenario: Backfill on request

- **WHEN** the reviewer chooses historical evidence capture for an adopted thread
- **THEN** warn that available old and previously cleared Findings can be stored again and offer confirmation or cancellation
- **AND** ordinary rescan does not imply consent and audit off disables this action
- **AND** partial or failed capture reports incomplete coverage without fabricating missing content

#### Scenario: Launch an authorized reader

- **WHEN** the reviewer chooses protected reveal
- **THEN** display hidden, waiting, unavailable or cancelled states as appropriate and hand only an opaque selection reference to the reader
- **AND** if direct handoff is unavailable offer the reference for use in a registered client
- **AND** hiding, leaving the view or changing thread cancels pending requests and stale replies cannot update the new selection
- **AND** a failure permits an explicit retry and never triggers a second automatic prompt

### Requirement: Delegate maintenance to the selected CLI

BB MUST scope maintenance to the identified server vault and expose no management authority to agents or project settings.

#### Scenario: Clear from Privacy settings

- **WHEN** the owner selects all vault records, records older than a positive number of days or one identified session
- **THEN** show the CLI preview with target, scope, counts and cutoff, including a warning when non-BB records are affected
- **AND** require explicit confirmation, allow cancellation and prevent duplicate submissions while busy
- **AND** refresh counts, lists and links after success and require a new preview after expiry, conflict, target change or failure

#### Scenario: Manage keys on the reader

- **WHEN** the owner selects device registration, replacement or revocation
- **THEN** direct the owner to the matching CLI or reader with the vault identity and public fingerprints
- **AND** refresh the active recipient list after completion without collecting private keys or biometric responses
- **AND** cancellation or loss of the server connection leaves the previous status unconfirmed until refresh

### Requirement: Use the shared inspection result

BB MUST request inspection with the selected dispatch or audit mode and
handle unsupported replies as incomplete. Off MUST skip inspection.

#### Scenario: Preserve masked references and exception eligibility

- **WHEN** BB supplies a masked inspection view and excluded spans to a strategy inspection
- **THEN** each pass omits Findings wholly inside an excluded span before combination and retains matches extending outside it
- **AND** the CLI rejects more than 32,768 spans, overlapping or empty spans, invalid UTF-8 byte boundaries, spans outside the view, unmasked text in a span or a simultaneous exception scope
- **AND** with an unmodified attributed message eligibility is computed on the original passes before strategy selection and indexes refer only to surviving eligible predictions
- **AND** exceptions apply after combination, never to a confirming rule, degraded coverage or invalid exception settings

#### Scenario: Preserve the inspected byte view

- **WHEN** a BB string includes an unpaired UTF-16 surrogate
- **THEN** inspection uses the same replacement character as the event's UTF-8 byte view
- **AND** adjacent Findings retain the byte ranges used for reporting and masking

#### Scenario: Validate early completion before applying exceptions

- **WHEN** a strategy reply claims `model` coverage for `reverse`
- **THEN** BB accepts it only with keepStrong false and no returned Findings
- **AND** `confirm` with `rules` coverage requires no Findings or keepStrong true with only blocking Findings
- **AND** `confirm` with `rules_fallback` requires at least one rule that needed confirmation, including a reviewable Finding when keepStrong is true
- **AND** a complete two-pass inspection may return no Findings and other model modes may report an empty rules fallback
- **AND** short-circuited confirmation and rules fallback cannot report discarded candidates because they must retain every original Finding
- **AND** any contradiction means incomplete inspection even if the claimed Decision is allow or an exception would remove all Findings

#### Scenario: Validate the response against the requested scope

- **WHEN** BB receives a strategy reply for a scoped inspection, including rules fallback
- **THEN** it requires versioned BB metadata for that scope and rejects unsolicited metadata on unscoped inspections
- **AND** only strictly increasing in-range indexes into at most 32 returned Findings can exempt reviewable model secrets
- **AND** when the strategy discarded any candidate, 32 surviving Findings already exceed the original eligibility limit
- **AND** rules-first confirmation never permits an exception because reaching the model requires a built-in Finding
- **AND** invalid exception settings, rules-only coverage and degraded coverage require an empty index list
- **AND** rules fallback requires the explicit rules failure policy and cannot contain model-only Findings
- **AND** duplicate JSON fields, a failed process or contradictory metadata make the result incomplete without applying exceptions or allowing a one-time override

#### Scenario: Withhold context after selection or exceptions

- **WHEN** a valid strategy reply includes `withholdContext`
- **THEN** the only accepted value is literal true and BB carries that restriction through inspection even for zero remaining Findings
- **AND** removing any eligible prediction in BB also withholds context regardless of the returned flag
- **AND** absence of the flag with no removed predictions leaves context unchanged, as does skipping inspection in off mode
- **AND** withholding context alone changes neither coverage nor dispatch decisions

#### Scenario: Surface strategy failures and actual coverage

- **WHEN** the selected executable fails, the CLI lacks the strategy operation or its reply has incompatible version, mode, coverage, Decision, ranges or eligibility metadata
- **THEN** block stops dispatch, notify reports incomplete and audit records inspection failure without substituting another provider or granting an exception
- **AND** the same failure handling applies to replies larger than 1 MiB or exceeding the CLI budget of 1.2 seconds for interactive rules or configured, 3.2 seconds for other interactive modes and ten seconds in the background
- **AND** a later valid inspection can succeed without restarting the plugin
- **AND** a successful rules fallback remains visible independently on dispatch and audit, even for an empty result
