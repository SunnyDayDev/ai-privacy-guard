# finding-vault Specification

## Purpose

Let standalone and integrated clients share a machine-local encrypted history and remove selected Findings without changing inspection policy.

## Requirements

### Requirement: Control local capture

The CLI MUST own one selected opt-in vault per operation on the local account, independent of BB, repositories and inspection mode.

#### Scenario: Install or query before setup

- **WHEN** a user installs, initializes hooks or runs `privacy-guard vault status` before explicit setup
- **THEN** capture stays off, no vault or key is created and status reports unconfigured
- **AND** a project, event or repository policy cannot enable capture, change its target or choose a recipient

#### Scenario: Pause and resume

- **WHEN** a configured owner runs `vault disable` and later `vault enable`
- **THEN** captured records remain accessible, new evidence is collected only while enabled and resumption does not backfill the gap
- **AND** status distinguishes enabled, paused, unavailable and incompatible from an empty list
- **AND** migrated BB review metadata continues to use its existing owner while evidence capture is paused

### Requirement: Record only bounded evidence

For every store the CLI MUST authenticate metadata, the exact matched value and limited surrounding context. Unless the owner initializes a separate plaintext store, it MUST also encrypt them at rest, including intermediate durable copies.

#### Scenario: Record a valid Finding

- **WHEN** inspection supplies a validated Finding inside a single field
- **THEN** record its opaque identity, origin, session, first recording time in UTC, category, Decision, half-open UTF-8 byte range, available event coordinates and exposure status separately from enforcement
- **AND** retain the value without enclosing assignment quotes and at most 256 UTF-8 bytes before and after it within that field, clipping inward at character boundaries
- **AND** mask neighboring detected values and repetitions before clipping and omit ambiguous context
- **AND** a private key header retains only the detected marker with no surrounding text

#### Scenario: Protect neighboring candidates after selection

- **WHEN** a strategy retains a strict subset of the validated Findings during scan with recording
- **THEN** create records only for the selected Findings and mask context using all detected neighbors including their repeated values
- **AND** apply the same masking rules to every backend and protection choice

#### Scenario: Reject unsafe evidence

- **WHEN** a range is invalid, spans fields, includes a synthetic separator or exceeds 512 KiB
- **THEN** reject that evidence visibly without truncating the value, opening another source or claiming a clean inspection
- **AND** never retain full input envelopes, unselected fields, unbounded payloads or credentials outside protected evidence
- **AND** a clean inspection creates no Finding and an incomplete inspection cannot create evidence from unchecked content

#### Scenario: Detect unsafe storage

- **WHEN** a path is unsafe, a record fails authentication or validation, a key is absent or a schema version is unsupported
- **THEN** refuse the affected operation with a safe error and preserve existing state without plaintext fallback, replacement or a false empty result

### Requirement: Identify sessions and occurrences

The vault MUST scope records by origin and session, without deriving public identifiers from matched values.

#### Scenario: Repeated delivery

- **WHEN** an adapter supplies the same stable origin, session, event, field, category and range twice
- **THEN** keep one occurrence with its first recording time and preserve compatible review decisions
- **AND** distinct events and distinct sessions stay separate even for equal values
- **AND** a conflicting identity cannot silently substitute different evidence

#### Scenario: Missing session or event identity

- **WHEN** no stable session identifier is supplied
- **THEN** allocate an invocation session and return an opaque session UUID in listings
- **AND** missing event identities yield distinct observations without guessing from time, text or working directory
- **AND** malformed supplied identifiers cannot merge sessions or redirect writes

### Requirement: Query and exchange bounded records

The CLI MUST provide metadata-only `vault list` and, for encrypted stores, a version 1 client interface with typed requests, explicit outcomes and bounded pages.

#### Scenario: Browse while locked

- **WHEN** the local account lists all sessions or filters by a full session UUID
- **THEN** return newest first with UUID tie-breaking, default 50 and maximum 100 occurrences per page, a revision-bound continuation and evidence availability
- **AND** lists omit values, excerpts, private material, source text, filesystem paths and comparison tags
- **AND** the host can read operational metadata without unlocking evidence

#### Scenario: Validate a client request

- **WHEN** a client sends one UTF-8 JSON frame with version 1, request UUID, operation and typed parameters
- **THEN** successful operations return the matching version and UUID, outcome, revision and bounded result with exit 0
- **AND** frames in either direction are at most 4 MiB each, larger collections use pages and partial imports remain unpublished
- **AND** unknown operations or fields, invalid identifiers or byte boundaries, unsupported versions, oversized frames, stale cursors or invalid limits fail safely with exit 2 and no mutation
- **AND** clients reject mismatched, invalid or incomplete replies without displaying stale success

#### Scenario: Restrict the remote interface

- **WHEN** a reader connects to a verified vault host
- **THEN** permit pending enrollment and approved reader operations only for that account and vault, never remote ingestion or migration
- **AND** accept inspected content only over local standard input or in process and return evidence across a transport only as ciphertext

### Requirement: Preview and confirm cleanup

The owner MUST be able to remove all records, one session or records strictly older than a specified age. Records remain until explicit cleanup or applicable source deletion.

#### Scenario: Preview a single scope

- **WHEN** the owner runs `vault clear` with exactly one of `--all`, `--session UUID` or `--older-than DAYS`
- **THEN** show the vault, scope, affected session and occurrence counts, fixed cutoff if applicable and a single-use confirmation valid for five minutes
- **AND** positive decimal days from 1 through 36500 mean elapsed 24-hour periods in UTC and a record exactly at the cutoff survives
- **AND** an empty selection reports zero without mutation, and omitted, combined or invalid selectors fail

#### Scenario: Commit a confirmed selection

- **WHEN** the owner confirms the unchanged preview with `vault clear --confirm` and its token
- **THEN** atomically remove only selected occurrences, evidence, historical links and dependent review state, invalidate affected grants and update counts
- **AND** clearing all also removes session reports, inspection failures and decisions while retaining configuration and registered recipients
- **AND** preserve unrelated sessions, Git approvals, original events and external backups
- **AND** report logical removal without promising physical erasure

#### Scenario: Prevent accidental restoration or partial deletion

- **WHEN** a confirmation is cancelled, expired, repeated, issued for another vault, superseded by a write or interrupted before commit
- **THEN** delete nothing and permit a fresh preview
- **AND** after successful deletion, stale writes, legacy imports and automatic replay cannot restore cleared records
- **AND** future events remain eligible and deliberate reimport of cleared history requires separate confirmation

### Requirement: Select an independent store

The CLI MUST bind the selected store to its account, identifier, storage format, backend, program when applicable and protection. Only personal module settings may select these for a request.

#### Scenario: Omit storage selection

- **WHEN** the selected modules.toml has no storage section or is absent
- **THEN** use the original encrypted vault and existing keys, format, reader operations and BB protocol unchanged
- **AND** no named store can select that legacy location

#### Scenario: Configure a new store

- **WHEN** the owner selects a storage table with a store of 1 through 64 lowercase ASCII letters, digits, underscores or hyphens beginning with a letter or digit
- **THEN** select the account store by that identifier across profiles, defaulting backend to redb and protection to encrypted
- **AND** support backend program with one absolute executable path of at most 4096 UTF-8 bytes without control characters in program, with either encrypted or explicit plaintext protection on either backend
- **AND** before explicit initialization report unconfigured without creating storage or keys

#### Scenario: Refuse unsafe settings and mismatched state

- **WHEN** settings include an unknown key, wrong type, unsupported value, unsafe identifier, relative or missing program path for backend program or any program path for redb
- **THEN** refuse storage without consulting another store
- **WHEN** the selected directory is unsafe or the existing binding is missing, incompatible, or differs in identity, backend, configured path or protection
- **THEN** refuse access and reinitialization without opening another database, starting the replacement program or changing the existing store

#### Scenario: Switch and restore

- **WHEN** the owner switches from A to B or invokes both concurrently
- **THEN** status, recording, lists, continuations, reader state, cleanup confirmations and reset are scoped to the selected store
- **AND** an empty, paused or unavailable B cannot read, copy, update, re-encrypt or erase A or cause retry there
- **AND** returning to A restores access to its unchanged history without migration

### Requirement: Exchange transactional storage operations

The CLI MUST accept an independently installed local Storage API v1 program without a rebuild and preserve the same atomic operations, authenticated rows, evidence bounds and reader restrictions as built-in storage.

#### Scenario: Process one ordered transaction

- **WHEN** the CLI uses an external store
- **THEN** begin an exclusive create or existing-store transaction in a private backend directory and exchange ordered get, put, remove and sorted prefix keys operations on opaque rows with read-your-writes semantics
- **AND** require exactly one matching version 1 and canonical UUID reply per request, at most 12 MiB per newline-terminated UTF-8 JSON frame, 128 ASCII bytes per key, 8 MiB per decoded row, 256 keys per page and 1,000,000 keys per external enumeration
- **AND** the backend sees only selected storage operations and rows, including clear rows for intentional plaintext, without reader secrets, account authentication keys or complete inspection envelopes
- **AND** only a durable atomic commit publishes a write, while abort or disconnect before commit discards it

#### Scenario: Refuse an unavailable or incompatible backend

- **WHEN** program startup, storage or exit fails, an exchange or final exit exceeds five seconds, or a reply has a bad version, identifier, shape, size, order, prefix, encoding or authentication
- **THEN** fail the vault operation visibly without printing provider output or sensitive data, reporting an empty success or retrying against another store
- **AND** preserve inspection output and Decision on a missed recording and report the recording failure separately
- **AND** after loss of a commit acknowledgement report failure and permit a fresh request against the complete committed state without automatic replay
