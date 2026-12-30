## ADDED Requirements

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
