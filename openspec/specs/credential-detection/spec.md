# Credential detection Specification

## Purpose

Identify supplied credentials in code and conversation while distinguishing references and diagnostics.

## Requirements

### Requirement: Recognize explicit credential disclosures

Built-in inspection MUST identify the value in unambiguous authentication
contexts even when the local model misses it.

#### Scenario: Describe access in conversation

- **WHEN** a Russian or English message provides an assigned Wi-Fi password, an access key, a quoted password phrase or a value explicitly designated as a password or signing secret
- **THEN** the rules request review and cover the value including interior spaces in a quoted phrase
- **AND** a request to change a password without supplying it does not match these rules
- **AND** the worker masks the supplied Wi-Fi password even when Russian prepositions separate it from the label

#### Scenario: Detect authentication codes

- **WHEN** a four to eight digit code, optionally split into groups, precedes or follows a verification, sign-in or one-time code marker
- **THEN** built-in rules mark the code for review
- **AND** an HTTP status or error code alone does not match

#### Scenario: Recognize explicit session and client credentials

- **WHEN** a session cookie assignment, curl user and password pair, credential option or Wi-Fi QR payload contains a value
- **THEN** built-in rules request review of the value
- **AND** unrelated cookie preferences and environment references remain outside these new findings
- **AND** a password in URL user info still blocks even with an empty username

### Requirement: Distinguish bilingual disclosures from lookalikes

Inspection MUST recognize supplied authentication values in short Russian
and English messages while keeping lookalike metadata and syntax distinct.

#### Scenario: An authentication value is separated from its label

- **WHEN** a user supplies a multiword passphrase in quotes or a mixed letter-and-digit value directly in a credential disclosure
- **THEN** a built-in review finding covers the complete supplied value, including spaces in quoted phrases
- **AND** an ordinary question about credentials without a value does not trigger the additional rules

#### Scenario: A user supplies verification codes

- **WHEN** a short numeric value is accompanied by a clear authentication, PIN or card verification marker in English or Russian
- **THEN** built-in rules review the value
- **AND** unrelated order numbers, postal codes, HTTP status codes and countdowns remain outside those rules

#### Scenario: A session or command carries credentials

- **WHEN** a session cookie, explicitly named secret option or supported client-specific password flag contains a credential
- **THEN** built-in rules review its value
- **AND** the same short flag on an unrelated executable does not suffice

#### Scenario: Discuss code and credential requirements

- **WHEN** the apparent scalar is a function parameter type, a call to a secret store or a statement that a password is required for a task
- **THEN** the assignment rule skips that syntax
- **AND** a literal assignment of the same word and independent detections still count

#### Scenario: Opt in to filtering technical model noise

- **WHEN** the technical model profile is selected and the complete prediction is a recognized metadata identifier, a labeled network name, a build reference or a reference to an environment variable
- **THEN** only an eligible model SECRET prediction may be removed
- **AND** credentials in assignments, mandatory blocks, other model categories and incomplete inspection remain independent
- **AND** standard and strict profiles keep their current model filtering behavior

#### Scenario: Preserve context around short and punctuated values

- **WHEN** a user supplies a dotted access token, a specifically named session cookie in structured data, a quoted unlock phrase, a shared key or an issued verification code
- **THEN** review covers the whole value, including internal token punctuation
- **AND** code examples that only name a login field or a password reset button do not trigger the additional rules

#### Scenario: Authentication language around codes and phrases

- **WHEN** a confirmation code, one-time password or card verification value is separated from its label by short explanatory text or supplied immediately before the label
- **THEN** built-in inspection reviews the numeric value in authentication context, without interpreting a generic status or build number as one
- **AND** lock and unlock phrases in quotes preserve interior whitespace
- **AND** longer mixed tokens supplied around a credential marker retain punctuation between their components

#### Scenario: Recognize references in code

- **WHEN** a credential assignment contains a complete single-argument environment lookup in a nested call
- **THEN** the assignment finding spans the lookup so that the configured reference preset can match it
- **AND** the same name followed by a fallback or concatenation does not qualify as a simple lookup
- **AND** the technical profile may filter a complete model prediction for an identified trace UUID or checksum with a plain artifact filename, without exempting bare short strings or a credential assigned next to them
- **AND** errors reporting a required password do not imply a password disclosure

#### Scenario: Review additional standalone provider formats

- **WHEN** a standalone token has a supported npm, GitLab or Google API key prefix and matching length and alphabet
- **THEN** it requires review without requiring a nearby assignment
- **AND** describing a prefix alone remains outside the rule

#### Scenario: Preserve authentication values across common interchange formats

- **WHEN** a secret is provided in a password XML element, a password-manager table, a named cookie record, an API header setter, an HTTP authorization token or an attached database client password option
- **THEN** built-in rules review the supplied value including a hexadecimal session credential
- **AND** an unrelated command or a table header without a row does not suffice

#### Scenario: Interpret a value in surrounding authentication context

- **WHEN** a user supplies a mixed password before or after a short description of the account, quotes an unlock phrase, or supplies a grouped login or recovery code
- **THEN** built-in inspection covers the complete value
- **AND** a description of a password requirement, typed parameter or single secret-store lookup is insufficient
- **AND** overlapping quoted and unquoted interpretations of the same assignment do not duplicate the same value

#### Scenario: Recognize masked and indirect scalar values

- **WHEN** the extended environment preset matches a PowerShell environment variable or an exact shell required-variable reference with a simple error marker, or the redacted preset matches a bullet mask or bracketed hidden marker
- **THEN** ignore only the matching eligible finding
- **AND** references with default values, concatenation and independent detections remain visible

#### Scenario: Reduce false alarms from structured technical output

- **WHEN** a model SECRET prediction represents a labeled SSID, an open-network QR record, a labeled device identifier, a non-sensitive metadata record, a recognized trace, a build artifact, a file path or a Git object and path
- **THEN** the technical profile may filter the prediction in a bounded context
- **AND** a supplied password or secret adjacent to that metadata, a protected provider format, or an unexpected field inside the prediction must still be inspected

#### Scenario: Preserve complete values and column alignment

- **WHEN** a recognized export header has a password column and multiple simple rows
- **THEN** inspect the corresponding field in every row of matching width without consuming other columns
- **AND** an additional conversational pattern must not produce a partial finding inside a complete assignment covered by its configured exception
- **AND** attaching a fallback or concatenating a value after a store lookup keeps it reviewable

#### Scenario: Review a disclosure in a short narrative

- **WHEN** a user describes an authentication value with intervening words, including wireless keys, quoted unlock instructions, recovery phrases and codes to log in
- **THEN** a short credential context plus a plausible value can trigger review in either language
- **AND** a nearby unrelated device name, UI label, status code or version is insufficient
- **AND** a literal passed to a credential setter or sshpass requires review

#### Scenario: Distinguish references and diagnostics from values

- **WHEN** code asserts a Python null identity or awaits an empty password prompt
- **THEN** the expression alone does not count as a supplied secret
- **AND** literal assignments and prompt arguments remain inspectable
- **AND** the opt-in placeholder preset can match a complete bracketed English or Russian password instruction
- **AND** the technical profile can remove a model prediction of a local connection URL without authentication or parameters, or a labeled job or boot UUID, but keeps credentials and signed URLs

### Requirement: Classify strong and reviewable built-in signals

Built-in inspection MUST keep strong credentials distinct from reviewable
assignments even without an external detector.

#### Scenario: Encounter a strong credential

- **WHEN** an input contains a supported private key opening marker, provider token, JWT, Basic or Bearer credential or password in URL user info
- **THEN** the corresponding category carries a block Decision
- **AND** a nearby reviewable assignment cannot lower that Decision
- **AND** merely naming an authorization scheme or a destination file is insufficient

#### Scenario: Recognize sensitive URL parameters

- **WHEN** a nonempty access token, API key, signature, secret or password follows a supported query parameter marker
- **THEN** the built-in signed URL rule requests review of the parameter value
- **AND** a plain link without a matching parameter or embedded credential does not trigger that rule
