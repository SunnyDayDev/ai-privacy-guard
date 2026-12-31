# Local worker Specification

## Purpose

Inspect and mask batches through Worker API v1 with optional persistent connections.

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

### Requirement: Exchange Worker API v1 messages

Clients MUST distinguish a complete batch from a transport or validation
failure, including when a mail application calls the worker without BB.

#### Scenario: Validate a request before forwarding

- **WHEN** a caller submits a UTF-8 JSON object with integer version 1, profile, mode, items and optional options
- **THEN** each item contains only an ID and text, with IDs of 1 to 64 ASCII letters, digits, dots, underscores or hyphens
- **AND** the host client accepts an optional container selector only with options and removes it before delivery
- **AND** unknown fields, boolean versions, unknown profiles or modes, options other than an object or over 16 KiB encoded, and requests over 4 MiB fail

#### Scenario: Verify a successful response

- **WHEN** a worker reports complete coverage
- **THEN** the response identifies version 1, engine version 1.0.0, a 16-digit hexadecimal policy revision, status and ordered items
- **AND** an options object is confirmed exactly when supplied, including an empty object
- **AND** each item reports its ID, status and Findings with category, rule ID, source (rule or model), start and end
- **AND** the reference client rejects extra response fields and a policy revision different from the local policy
- **AND** the Rust CLI rejects more than 16,000 Findings, more than 4 MiB of response data or more than 4 MiB of combined matched ranges for its item

#### Scenario: Consume the host client from a script

- **WHEN** the reference client receives a complete verified reply
- **THEN** it prints the batch and exits 0
- **AND** a limit, timeout, unavailable worker or invalid exchange yields exit 1, status error, an empty item list and a bounded reason without input text
- **AND** no client can treat that error as a successful redaction

#### Scenario: Use a persistent worker

- **WHEN** a client negotiates the stream interface
- **THEN** it expects a ready line before sending batches and one flushed JSON line per request in order
- **AND** an interrupted response or invalid framing fails the transaction
- **AND** a host refuses to deliver text to a nonlocal Docker endpoint or a worker container with networking or logging enabled

### Requirement: Apply shared worker rules independently of predictions

The worker MUST preserve separate rule and model evidence in the original text.

#### Scenario: Mask sensitive mail while retaining ordinary correspondence

- **WHEN** a mail item contains a link, credential, license key, authentication code, document or account number recognized by worker rules
- **THEN** the covered values are eligible for masking even with no model predictions
- **AND** the shipped mail policy includes email, phone, address and private date, while names alone are disabled
- **AND** account predictions wholly within recognized order numbers and date predictions outside birth context are omitted outside mask mode
- **AND** independent rule matches remain eligible

#### Scenario: Recover original boundaries

- **WHEN** a rule recognizes a value only after removing supported invisible formatting characters
- **THEN** the returned range covers the corresponding original bytes, including internal formatting
- **AND** a partial model SECRET expands to the enclosing non-whitespace token
- **AND** repeated identical detections with the same range, category, rule ID and source appear once

### Requirement: Select and start a local service

The reference client MUST keep direct application requests independent
of CLI configuration and preserve failure signals from the selected service.

#### Scenario: Start a reference service

- **WHEN** the user starts the reference worker with a supported adapter
- **THEN** the launcher requires a local Docker socket and checks downloaded assets against their published digests before startup
- **AND** an unknown adapter or failed verification stops startup

#### Scenario: Use a legacy direct client

- **WHEN** bin/privacy-filter receives a request without a container selector
- **THEN** it uses the host client default container override or the reference filter and ignores CLI TOML
- **AND** the reference worker defaults to the general-purpose adapter when the model selector is absent
- **AND** switching the container reconnects and rechecks isolation before delivering the next batch

#### Scenario: Wait behind another application

- **WHEN** several requests await a busy daemon
- **THEN** pending context and mask requests precede mail, followed by Git, in arrival order within each priority
- **AND** queue exhaustion, expiration or an interrupted stream cannot return a successful partial batch
- **AND** status can distinguish a disconnected service from a live connection

### Requirement: Run the reference worker directly

The owner MUST be able to use the same reference rules and masking with a selected model deployment through a one-shot Worker API v1 program.

#### Scenario: Process one batch without Docker

- **WHEN** the reference worker is started with --stdio and optional --routes followed by an absolute route file path
- **THEN** it reads one Worker API v1 request up to 4 MiB through stdin EOF and writes a single complete v1 batch up to 64 MiB to stdout with exit 0 on success
- **AND** mask still selects context inference, item order and option confirmation are preserved, and an empty batch needs no inference
- **AND** a malformed request, limit violation, routing or inference failure exits nonzero without returning any successful items or disclosing inputs or provider diagnostics
- **AND** without --stdio the default service still accepts requests over its local socket

#### Scenario: Keep model Finding identities stable

- **WHEN** a model supplies a prediction in any deployment
- **THEN** the rule ID uses the model name and lowercase category separated by a dot, preserving the legacy opf prefix for privacy-guard-openai
- **AND** independent rule Findings retain their own source and rule IDs

#### Scenario: Check an independent worker program

- **WHEN** an implementor runs the published worker checks with a compatible selection
- **THEN** synthetic batches check v1 confirmation, ordering, UTF-8 ranges, scan and redaction behavior, boundaries and rejection of invalid input
- **AND** the checks use context with options omitted by default, accept another supported worker profile and a bounded options object from stdin, and require a consistent 16-digit hexadecimal policy revision
- **AND** the checks fail visibly on incompatibility without requiring model-specific predictions or printing payloads or provider diagnostics

### Requirement: Reject ambiguous Worker API v1 replies

The CLI MUST validate object shape and unique field names throughout a worker reply before accepting coverage, filtering Findings or rendering redacted text.

#### Scenario: Refuse positional records

- **WHEN** a worker returns a positional array in place of the batch object, an item object, a Finding object or the options object
- **THEN** the CLI rejects the entire reply even if the values match the expected fields in order or the Finding would have been omitted
- **AND** standalone scan and redact exit 2 without a completed result, transformed text, inspected input or worker output

#### Scenario: Refuse repeated names at any depth

- **WHEN** an object repeats a field name anywhere in the batch, items, Findings, options or an object nested inside an option array
- **THEN** the CLI rejects the entire reply even if the values agree or the final occurrence matches the supplied options
- **AND** names that decode to the same string, including escaped characters, count as duplicates

#### Scenario: Accept unambiguous reordering

- **WHEN** a later valid worker reply presents unique fields in a different order, including within confirmed nested options
- **THEN** object member order has no effect on coverage or the inspection result
- **AND** arrays retain their order and an option array in a different order fails confirmation

### Requirement: Decode Worker API v1 messages consistently across host transports

The reference client and daemon MUST accept only UTF-8 JSON with unique decoded object names at every depth, including control messages and objects inside option arrays.

#### Scenario: Reject ambiguous input before forwarding

- **WHEN** a direct client request or daemon batch repeats options, repeats a nested name even through a JSON escape, or uses an encoding other than UTF-8
- **THEN** the host rejects the request before forwarding it, even when the last value would pass validation
- **AND** the error has no successful items and discloses neither input nor malformed fields

#### Scenario: Reject an ambiguous handshake

- **WHEN** the daemon receives an invalidly encoded or duplicate-key greeting or the client receives such a handshake reply
- **THEN** the daemon does not act on an ambiguous operation and the client does not send inspection data or switch to one-shot execution based on an ambiguous state

#### Scenario: Reject ambiguous replies and recover

- **WHEN** a one-shot, streamed or daemon reply repeats any field, including nested confirmed options, or uses an encoding other than UTF-8
- **THEN** inspection fails without successful items, replay or disclosure of input or provider output, even if the last value confirms the request
- **AND** the daemon discards an invalid worker stream and a later independent valid request can succeed
