## MODIFIED Requirements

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
