# Privacy gates Specification

## Purpose

Inspect and mask supplied text, decide whether to forward it and scope BB dispatch exceptions.

## Requirements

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

### Requirement: Preserve the standalone scan contract

CLI callers MUST receive a decision independently of optional adapter metadata.

#### Scenario: Request labels and exception eligibility

- **WHEN** a caller requests preset labels on a scan
- **THEN** each matching Finding includes its recognized preset names, including disabled presets
- **AND** other Findings omit the empty list and an ordinary scan omits this field
- **AND** a valid BB scope can add versioned eligibility indexes and a rule validity indicator without changing the scan Decision, Findings or exit code
- **AND** malformed scope metadata fails the operation without printing the input

#### Scenario: Check an exception before enabling it

- **WHEN** a caller previews a synthetic model secret with a prefix, value, suffix and valid scope
- **THEN** a matching eligible example returns index zero and a nonmatching one returns no indexes
- **AND** disabled rules participate only on explicit preview opt-in
- **AND** an empty value, a NUL or over 512 KiB of combined text fails without printing the example

### Requirement: Scope exceptions to attributed plugin messages

BB MUST use ordinary dispatch inspection by default. A personal rule MAY
exclude each reviewable model Finding independently only when both the current message's origin
and the complete message match the rule. The originating plugin MUST NOT
need to implement a Guard API.

#### Scenario: An installed plugin creates a pending thread

- **GIVEN** a personal rule names a BB project, a plugin and a startup message pattern with one typed identifier
- **WHEN** BB attributes a start-turn attempt on a pending thread to that plugin in that project
- **AND** one plain text block matches the complete template and the only Finding is an eligible model prediction covering exactly the identifier
- **THEN** Guard returns proceed and leaves the original message and other plugins' decisions intact
- **AND** a different identifier of the specified format can match on another launch

#### Scenario: A user repeats the same message

- **WHEN** a user, an agent or another plugin sends identical text, even in a thread created by the named plugin
- **THEN** the exception does not apply
- **AND** neither the thread's creator nor a plugin name in the message establishes the origin of the current attempt

#### Scenario: Dispatch metadata differs or is missing

- **WHEN** the current project differs, the origin is unknown or mixed, a startup-only rule sees an existing thread or the attempt joins a turn
- **THEN** ordinary inspection applies even if the template matches
- **AND** a system retry without plugin attribution receives no prior exception

#### Scenario: BB evaluates a queued message again

- **WHEN** a single queued row still matches the project, plugin origin, pending state, content and current rule
- **THEN** Guard repeats inspection and evaluates the rule again
- **AND** multiple rows, conflicting metadata or a changed message that no longer matches receive ordinary inspection
- **AND** removing the rule takes effect on the next attempt

#### Scenario: A plugin adds content

- **WHEN** the message has text outside the matched template, a mention, an attachment or an additional block including agent-only context
- **THEN** the exception does not apply and the usual text and attachment policy remains in effect

#### Scenario: The detector reports a different range

- **WHEN** a multibyte prefix precedes the identifier
- **THEN** only an exact match of the validated half-open UTF-8 byte range qualifies
- **AND** a prediction covering part of the identifier or adjoining characters receives ordinary inspection
- **AND** invalid byte boundaries fail inspection

#### Scenario: A credential also looks like an identifier

- **WHEN** a template would match a credential assignment, authorization header, signed link or another built-in Finding
- **THEN** the exception is ineligible even if the selected BB mode normally discards that rule
- **AND** an overlapping or independent Finding cannot be cleared by the exception

#### Scenario: Inspection is strict, degraded or incomplete

- **WHEN** the effective model profile is strict, eligibility is unavailable, or inspection falls back to rules
- **THEN** no exception applies and the configured mode and failure policy still decide
- **AND** a required inspection failure remains visible and stops dispatch

#### Scenario: A project attempts to grant an exception

- **WHEN** a shared project policy, plugin submission or message supplies an exception
- **THEN** it grants no permission, even in a trusted worktree
- **AND** an invalid personal rule set disables these exceptions and produces a safe configuration notice without echoing its contents

#### Scenario: A rejected start leaves no conversation event

- **WHEN** Guard rejects a plugin dispatch before a turn starts
- **THEN** the user can distinguish a Finding from an incomplete inspection even if the caller hides the error
- **AND** diagnostics contain only bounded metadata and no message, template, matched value or reusable fingerprint
- **AND** the rejection does not create an exposure

#### Scenario: A message appears in recorded history

- **WHEN** an allowed message or the same identifier appears in a recorded event
- **THEN** the audit policy evaluates it independently and requires an explicit audit scope to exclude an attributed request
- **AND** the dispatch exception creates no suppression, one-time approval or exception for Git, agent hooks or standalone scans

### Requirement: Match the context of a Finding

Guard MUST evaluate prefix and suffix as independent Rust regular expressions
against the complete text before and after the validated Finding. Both MUST
match, along with all scope conditions and at least one value preset or
value regex. Context patterns MUST NOT change the Finding's byte range.

#### Scenario: Alternatives and literal punctuation in the prefix

- **GIVEN** the prefix pattern is `(?:Job|Run) \[v[0-9]+\] · ` and the suffix pattern is empty
- **WHEN** a recognized identifier immediately follows `Job [v2] · ` or `Run [v12] · ` and ends the message
- **THEN** both context conditions match
- **AND** extra leading text, missing brackets or even a single trailing space prevents the exception

#### Scenario: Require both context patterns for either value format

- **GIVEN** a rule accepts a UUID preset or a custom value regex and requires a numeric revision in its suffix
- **WHEN** either value format matches but the revision is missing or malformed
- **THEN** the exception does not apply
- **AND** a matching suffix cannot compensate for a mismatched prefix or value

#### Scenario: Context expressions cannot consume the identifier

- **WHEN** a pattern would match only by including bytes inside the Finding
- **THEN** the context check fails even if the complete message could match a combined expression

#### Scenario: Reject invalid context expressions

- **WHEN** a prefix or suffix fails to compile or exceeds its size limit
- **THEN** the rule set grants no exceptions and reports a configuration error without exposing the pattern or message

### Requirement: Combine personal scopes without widening attribution

A BB exception MUST match all configured dimensions of one rule. Alternatives
within a dimension are disjunctive. Value presets and value regexes form
one dimension. Rules MUST NOT borrow conditions from each other.

#### Scenario: An attributed follow-up or steer matches an enabled rule

- **WHEN** a single attributed plain message matches a listed project, plugin, boundary, operation, delivery and category in one enabled rule
- **THEN** a matching value and both context expressions can exclude its eligible Finding
- **AND** other Findings retain their own decisions and disabled rules grant nothing

#### Scenario: Audit uses the recorded request's own attribution

- **WHEN** a plugin request records its origin and an unambiguous operation
- **THEN** only an explicit audit rule matching that request can exclude a Finding in its plain message
- **AND** an unavailable delivery mode cannot satisfy a delivery restriction
- **AND** a later tool result or an unattributed copy gets no exception

#### Scenario: Preview a synthetic Finding

- **WHEN** a user submits synthetic context, a value and dispatch metadata to the local preview command through stdin
- **THEN** it checks the personal rules without sending a message, starting inference or showing the input
- **AND** a preview grants no permission on later attempts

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

### Requirement: Record standalone inspections deliberately

Standalone inspection MUST keep its existing output and Decision independent of optional vault recording.

#### Scenario: Explicitly record a completed scan

- **WHEN** a caller uses `privacy-guard scan --record` with enabled capture and a completed inspection
- **THEN** record the final Findings from the selected detector or configured scan in one invocation session, including blocked observations without asserting exposure
- **AND** keep the same stdout, labels and exit code as the equivalent ordinary scan
- **AND** a clean result creates no Finding

#### Scenario: Keep intermediates transient

- **WHEN** a caller runs ordinary scan, redact, mask, an exception preview, an intermediate BB detector pass or a BB dispatch check
- **THEN** the operation contributes no durable vault evidence
- **AND** a failed detector, invalid scope or malformed input never publishes a successful record or turns into a clean result

#### Scenario: Report a missed write

- **WHEN** recording is explicitly requested for Findings but capture is disabled or storage fails
- **THEN** emit a bounded storage warning on stderr without changing stdout, Decision or exit code
- **AND** never print the input, fall back to plaintext or defer input for later recording
