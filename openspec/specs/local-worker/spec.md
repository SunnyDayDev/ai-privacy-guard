# Local worker Specification

## Purpose

Run optional local inference and validate worker results across transports and model adapters.

## Requirements

### Requirement: Scope expensive detectors

A Git-only worker MUST apply to staged and outgoing additions without affecting interactive scans.

#### Scenario: Git inference unavailable

- **WHEN** only the Git worker is configured and it cannot be reached
- **THEN** Git inspection is incomplete
- **AND** a clean prompt can still pass built-in checks

### Requirement: Select a worker transport

Personal worker and Git-only worker tables MUST select exactly one
local program or isolated container. The host MUST treat all remaining
fields as opaque options.

#### Scenario: Call an executable directly

- **WHEN** a personal worker table specifies an absolute program path
- **THEN** the CLI sends a v1 request with options on stdin and checks the response without using Docker, a shell or the daemon
- **AND** missing targets, ambiguous selection, relative paths and failed programs are errors
- **AND** both transports bind their options and target to Git approvals

#### Scenario: Pass typed options to an independent worker

- **WHEN** the user supplies a container with arbitrary bounded JSON-compatible options
- **THEN** the one-shot and persistent transports deliver those options as a v1 object
- **AND** the container name selects only the isolated local target and is omitted from the worker payload
- **AND** text and options stay out of process arguments
- **AND** a missing or different options confirmation, unknown target or failed inspection cannot yield a clean result

#### Scenario: Bind inspection to configuration

- **WHEN** the effective container or any option changes
- **THEN** an earlier Git approval cannot authorize the new configuration
- **AND** a shared policy cannot change these settings
- **AND** existing executable-path configurations preserve the original wire format and approval identity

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

### Requirement: Isolate model inference

The reference worker MUST support both an in-process adapter and an
independent model service using a versioned local Unix socket protocol.

#### Scenario: Switch models without changing the worker

- **WHEN** the model option changes between two inspections
- **THEN** the next request uses only the selected adapter and can reuse the same worker stream
- **AND** the model returns predictions without applying shared rules or masking
- **AND** the worker validates model identity, options and UTF-8 byte ranges before combining predictions with independent rules
- **AND** the containers communicate without a network or mounted Docker daemon socket

#### Scenario: Model failure

- **WHEN** the selected model is unavailable, has an invalid name, rejects a setting or returns an invalid response
- **THEN** inspection fails visibly without substituting a model or returning rule-only results

#### Scenario: Select a model decoder

- **WHEN** OpenAI receives no decoder option
- **THEN** it preserves legacy argmax grouping and direct mail requests retain their default behavior
- **AND** explicit Viterbi uses legal BIOES paths with adjacent boundaries and balanced, precise or sensitive presets
- **AND** Kordon defaults to balanced Viterbi and accepts only Viterbi for context and Git

### Requirement: Validate and mask Worker API v1 batches

The reference worker and its Python client MUST preserve item identity and
validate the whole batch before the client returns a successful result.

#### Scenario: Submit a bounded batch

- **WHEN** a client sends a v1 request for the mail, context or Git profile
- **THEN** each result has the corresponding unique item ID in request order
- **AND** duplicate IDs, more than 512 items or more than 512 KiB of combined UTF-8 text fail the request
- **AND** an empty batch is valid

#### Scenario: Scan or redact multibyte text

- **WHEN** a batch contains repeated values after multibyte characters
- **THEN** scan mode returns half-open UTF-8 byte ranges without item text
- **AND** redact mode replaces each covered span with a bracketed category and preserves bytes outside those spans
- **AND** overlapping ranges produce one replacement for their union while adjacent ranges remain separate

#### Scenario: Reject an inconsistent worker reply

- **WHEN** a response has a missing item, partial status, incorrect version, mismatched ID, invalid UTF-8 boundary or incorrect redacted text
- **THEN** the client rejects the entire response without returning partial results or relaying raw worker errors

#### Scenario: Apply optional categories by profile

- **WHEN** a prediction identifies a person or email address under the shipped policy
- **THEN** mail masks the email address and leaves a person name alone when no other Finding covers it
- **AND** context and Git omit both optional categories while independent credential Findings remain eligible

### Requirement: Provide a common masking vocabulary

The reference worker MUST support the `mask` profile with the same
placeholder vocabulary and overlap priority as the CLI. Adapters MAY
recognize different subsets of the vocabulary.

#### Scenario: Keep all predicted categories with a single adapter

- **WHEN** a caller requests the mask profile
- **THEN** the reference worker invokes only the selected adapter with context inference for each item
- **AND** changing adapters can change coverage while preserving the meaning of each placeholder
- **AND** mask retains predicted personal data, including dates without birth markers and account numbers resembling order numbers
- **AND** ordinary context, Git and mail coverage remains unchanged

#### Scenario: Normalize a model's native labels

- **WHEN** an adapter recognizes a supported sensitive value
- **THEN** it maps the native class to a Worker API category before returning the original range
- **AND** an undifferentiated credential maps to `SECRET` and renders as `[SECRET]`
- **AND** only the following placeholders may be generated, in descending priority order
  - `[PASSWORD]`, `[OTP]`, `[LICENSE_KEY]`, `[SECURE_URL]`, `[TOKEN]`
  - `[DOCUMENT_ID]`, `[ACCOUNT_NUMBER]`, `[SECRET]`
  - `[EMAIL]`, `[PHONE]`, `[ADDRESS]`, `[PRIVATE_DATE]`, `[PERSON]`

#### Scenario: Resolve overlapping findings consistently

- **WHEN** the CLI or a direct worker request with `profile=mask` and `mode=redact` renders overlapping half-open UTF-8 byte ranges
- **THEN** each connected group is replaced once over its union with its highest-priority placeholder, independently of response order
- **AND** a password overlapping a generic secret renders as `[PASSWORD]`
- **AND** adjacent ranges remain separate

#### Scenario: Use the worker directly

- **WHEN** a direct client selects `profile=mask`
- **THEN** scan mode returns findings without text and redact mode also returns `redacted_text` computed from worker findings alone
- **AND** the reference client rejects a mismatch between the returned text and the validated findings
