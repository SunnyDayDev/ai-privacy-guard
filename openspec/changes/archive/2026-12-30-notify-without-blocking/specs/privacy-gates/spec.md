## ADDED Requirements

### Requirement: Select a personal enforcement mode

The CLI MUST let the local account choose notify or block for agent and
Git hooks. BB MUST expose an independent choice for automatic dispatch.
Block remains the default for existing installations without an explicit
selection. A mode changes the response to inspection, never its findings.

#### Scenario: Change or query the personal mode

- **WHEN** a caller runs privacy-guard mode without arguments
- **THEN** it prints the effective mode without changing the configuration
- **AND** mode notify or mode block persists that choice independently of detector configuration
- **AND** an unknown value, invalid mode file or symlink cannot silently enable notify
- **AND** an invalid detector configuration still produces an incomplete warning in notify
- **AND** project settings cannot select the personal mode

#### Scenario: Keep application contracts stable

- **WHEN** the user switches the hooks to notify
- **THEN** scan still returns the original Finding categories, Decision and exit codes
- **AND** redaction, worker API, review management, installation errors and trust checks retain their existing validation and failure behavior

### Requirement: Notify without controlling agent operations

A notification MUST omit the supplied content and allow the host to proceed.

#### Scenario: Notify an agent

- **WHEN** a Codex or Claude prompt, pre-tool input or post-tool output produces a Finding in notify
- **THEN** the hook returns a safe system message and exits zero
- **AND** there is no deny, stop, suppression or replacement instruction
- **AND** malformed events, missing responses or detector failures produce an incomplete notification distinct from a Finding
- **AND** a clean event still returns an empty object

#### Scenario: Install across worktrees

- **WHEN** a caller explicitly requests global agent setup
- **THEN** it registers selected agent events once in the user's configuration and preserves other handlers
- **AND** status can query global registration without writing to a project
- **AND** requesting global Git hooks is rejected before any changes
- **AND** registration does not grant host trust or imply that a hook ran

### Requirement: Advise on Git operations

Git notify mode MUST report bounded diagnostics without asking for approval.

#### Scenario: Continue despite policy findings

- **WHEN** a staged change or outgoing commit contains a prohibited path, blocking Finding or reviewable Finding
- **THEN** the Guard reports a warning without a value, path or remote URL and exits zero
- **AND** no review request, prompt, approval consumption or post-commit grant is triggered
- **AND** failed inspection reports incomplete coverage and exits zero
- **AND** a chained hook still receives its original inputs and retains its own exit status

### Requirement: Inspect BB messages in the background

BB notify mode MUST let ordinary dispatch proceed without waiting for
detector processes or project lookups. Recorded event audit stays independent.

#### Scenario: Notify after dispatch

- **WHEN** automatic dispatch inspection is enabled and set to notify
- **THEN** BB releases the original message and inspects the supplied text in the background
- **AND** the thread shows a safe warning for a Finding or failed inspection even when no event was recorded
- **AND** attributed submissions distinguish warnings from blocks and successful exceptions
- **AND** no raw message or value appears in report state or diagnostics
- **AND** disabled checks or an off dispatch detector do not start a background inspection

#### Scenario: Bound and retire notifications

- **WHEN** concurrent sends complete out of order or the background limit is reached
- **THEN** older results cannot overwrite a newer thread notice and overload produces an incomplete notice
- **AND** deletion or disposal discards pending thread notices and ignores late replies
- **AND** switching to block restores synchronous decisions
- **AND** notification mode never relaxes authorization for masked context, privileged review actions or one-time grants

## MODIFIED Requirements

### Requirement: Inspect before forwarding

In block mode, enabled integrations MUST reject unapproved credentials and incomplete required scans.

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
