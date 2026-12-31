## MODIFIED Requirements

### Requirement: Provision a vault for unattended use

For encrypted storage the owner MUST explicitly choose an initial recipient. Writers MUST be able to encrypt without interactive authentication or access to a reader's private key.

#### Scenario: Initialize with a public key

- **WHEN** the owner selects `vault init --public-key FILE` with a valid P-256 public key in SPKI PEM and confirms its fingerprint
- **THEN** enable capture with no private key required on the writer and indicate unverified readability until a successful possession check
- **AND** a corresponding local PKCS#8 private key on a separate reader can authorize access without biometrics or BB
- **AND** setup does not copy the private key into the vault or the server configuration

#### Scenario: Initialize on a biometric device

- **WHEN** the owner chooses device setup and successfully authorizes the first supported reader with Touch ID or Face ID
- **THEN** activate that device for this vault and keep its private key bound to it
- **AND** subsequent background recordings neither prompt nor confer read access

#### Scenario: Reject invalid setup

- **WHEN** setup encounters existing state, an unsupported or malformed key, key input over 16 KiB, a private key in place of a public one, cancellation or unavailable biometric enrollment
- **THEN** leave existing state unchanged, report the reason safely and offer an explicit retry or another provider
- **AND** never substitute an unprotected key, automatically select a different recipient or accept key material through arguments, environment or BB settings

## ADDED Requirements

### Requirement: Opt into local plaintext history deliberately

Plaintext MUST require both a separate named store configured with protection plaintext and explicit initialization. Access MUST remain local to the account, with no claim of confidentiality at rest.

#### Scenario: Initialize without a recipient

- **WHEN** the owner runs `vault init --plaintext --confirm STORE` with the selected new plaintext store identifier and no recipient
- **THEN** enable authenticated plaintext recording, report plaintext protection and zero recipients and allow local status, pause, resume, metadata list, confirmed cleanup and confirmed reset
- **AND** retain the same bounded evidence and metadata-only disclosure rules as for encrypted stores

#### Scenario: Reject accidental downgrade

- **WHEN** confirmation is wrong, setup mixes a public key and plaintext, the selected protection differs, state already exists, or encrypted setup or unlock fails
- **THEN** refuse the operation with no plaintext fallback, changes to prior history or creation of another store

#### Scenario: Reveal only on a private terminal

- **WHEN** the owner runs `vault reveal UUID --plaintext` on a plaintext store with terminal input, terminal output and a controlling terminal
- **THEN** display only the authenticated selection with bounded context for ten seconds on the controlling terminal and clear the view
- **AND** a match:UUID selection omits context
- **AND** refuse redirected input or output, absent terminals, missing records, failed authentication or mixed key, host or vault options without disclosing evidence

#### Scenario: Withhold encrypted capabilities

- **WHEN** a plaintext store is selected for enrollment, approval, rotation, revocation, key-based reveal, a reader frame or a vault request including BB adoption, ingestion, review and cleanup
- **THEN** fail with exit 2 before applying the operation, without granting access, exposing evidence, inventing recipients or consulting an encrypted vault
- **AND** selecting an encrypted store again retains its reader and BB contracts

### Requirement: Select an independent encrypted vault reader

The owner MUST be able to run a compatible authorization client separately
against the selected encrypted vault using Reader API v1. Changing clients
MUST require neither a Guard rebuild nor a new store or format. An additional
key still requires enrollment and explicit approval.

#### Scenario: Exchange one reader frame

- **WHEN** a client invokes `privacy-guard vault reader` over a trusted local pipe or authenticated connection
- **THEN** accept one UTF-8 JSON request through EOF with integer version 1, non-nil request UUID, operation `begin` or `finish` and typed parameters
- **AND** return one matching version and UUID, positive revision, outcome `ok` and the operation result with exit 0, with at most 4 MiB per frame
- **AND** refuse incompatible versions, malformed or oversized frames, other operations and a different vault with exit 2, no success frame and no access grant

#### Scenario: Bind each action to one challenge

- **WHEN** an unenrolled reader begins enrollment or a registered reader begins approval or reveal
- **THEN** return a fresh challenge sealed for that key, vault, generation and exact intent, with approval material only for a proven pending target and matching fingerprint
- **AND** require the corresponding proof before completing that action, with fewer than 300 elapsed seconds since begin, at most 64 live pending entries and at most 32 registered recipients
- **AND** a proven enrollment returns its request UUID, fingerprint and expiry without granting access until an existing reader explicitly approves and supplies the wrapped key
- **AND** reveal returns only the selected record, associated data and protected payload and key material for local verification, never plaintext

#### Scenario: Abandon or reject a request

- **WHEN** a reader abandons a challenge, proof fails, a completed challenge is replayed, the generation changes or the selected evidence is unavailable
- **THEN** grant no new access or substitute evidence, allow a fresh request and let unused challenges expire
- **AND** cancellation cannot undo an operation already committed, and a client discards late, malformed, mismatched and unauthenticated results without automatic replay

#### Scenario: Verify a replacement client

- **WHEN** an implementor runs the published reader checks against a selected CLI and client test adapter
- **THEN** exercise enrollment, approval and reveal with temporary software keys and synthetic evidence, including rejection of incompatible or corrupted replies
- **AND** report incompatibility without printing frames, evidence, keys or client diagnostics and without requiring BB, a network connection or biometric hardware

### Requirement: Identify unsupported protection before adoption

The CLI MUST distinguish explicit plaintext selection for clients that require encrypted storage.

#### Scenario: Inspect a plaintext selection

- **WHEN** the owner requests vault status for a selected plaintext store
- **THEN** report protection plaintext even when unconfigured, with no store creation, and keep encrypted status responses compatible
- **AND** an initialized plaintext store reports no recipients
