# vault-access Specification

## Purpose

Allow unattended encryption and deliberate local viewing with device-bound or independently supplied keys, including safe replacement and loss handling.

## Requirements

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

### Requirement: Approve each additional reader

The vault MUST require proof of key possession and explicit approval by an existing authorized reader before activating an additional recipient.

#### Scenario: Register a connected device

- **WHEN** a reader connects to the selected authenticated server and requests registration with its public key
- **THEN** show a pending request with vault identity and key fingerprint on both ends for independent comparison
- **AND** after possession proof and existing-reader authorization, list the new recipient as active with access to retained and future evidence
- **AND** exchange only public material, protected key envelopes and protocol proofs for enrollment

#### Scenario: Refuse implicit enrollment

- **WHEN** a request is declined, more than five minutes old, replayed, duplicated, bound to a different vault or key, or lacks either approval or proof
- **THEN** grant no new access and allow a fresh request
- **AND** a connected machine, BB login or listed UUID alone confers no decryption authority

### Requirement: Authorize temporary reveal on the reader

An explicit reveal MUST authenticate the selected evidence locally, limit disclosure to the requested selection and discard expired or invalid results.

#### Scenario: Use a registered biometric reader

- **WHEN** a user requests an occurrence or an explicitly selected BB group on a supported registered Apple client
- **THEN** require fresh Touch ID or Face ID authorization on that device for that selection
- **AND** show the requested value and permitted context locally for at most ten seconds even if the original provider event is no longer available
- **AND** hide on dismissal, backgrounding, focus loss or selection change and discard late completions

#### Scenario: Read with a local key file

- **WHEN** the user explicitly selects `vault reveal UUID --private-key FILE` with a matching private key on the reader
- **THEN** show only that verified occurrence in a temporary private terminal view for at most ten seconds
- **AND** refuse redirected output, symlinks, non-regular or non-owner-only files, invalid keys and absent terminals without disclosing plaintext
- **AND** private keys, decrypted evidence and unlock state never enter command arguments, captured stdout, logs, plugin RPC, notifications or agent tools

#### Scenario: Deny an unsafe reveal

- **WHEN** biometric approval fails or is cancelled, enrollment changes, hardware is unavailable, the recipient is revoked, the connection changes or authentication of the selected record fails
- **THEN** keep the selection hidden and offer safe recovery or retry without automatic fallback to another key, passcode or source event
- **AND** missing, deleted, metadata-only or stale selections cannot reveal substitutes

### Requirement: Rotate keys and revoke recipients without losing history

The owner MUST be able to replace encryption keys and remove a reader using a surviving authorized reader. Successful rotation MUST preserve the complete retained selection.

#### Scenario: Change the master or file recipient

- **WHEN** an authorized owner confirms `vault rotate` with the retained recipients or supplies and verifies a replacement public key
- **THEN** protect all existing records and future writes under fresh keys, preserving session IDs, occurrence IDs, timestamps, context, decisions and counts
- **AND** validate readability before publishing success and prevent the previous master or removed private key alone from reading the new generation
- **AND** a retained recipient can still authorize a new reveal

#### Scenario: Revoke a lost device

- **WHEN** another approved reader confirms revocation of a specific recipient fingerprint
- **THEN** rotate for remaining readers, invalidate outstanding requests for the removed device and deny it future access
- **AND** warn that previously acquired keys, plaintext or ciphertext copies cannot be recalled
- **AND** refuse removal of the final reader without a verified replacement

#### Scenario: Recover after interruption

- **WHEN** rotation encounters invalid evidence, a conflicting write, insufficient space, failed authorization, a dropped connection or a crash before publication
- **THEN** retain the complete prior generation and recipient set, report failure and permit retry without losing acknowledged writes
- **AND** after publication only the new generation is authoritative, even if obsolete key cleanup must be retried
- **AND** no reader observes mixed generations and no plaintext staging copy is created

#### Scenario: Lose all readers

- **WHEN** no authorized private key remains
- **THEN** refuse reveal, enrollment and rotation without claiming recovery
- **AND** allow a separate local `vault reset` only after a warning of permanent loss and explicit confirmation of the displayed vault UUID
- **AND** cancellation preserves the vault, while confirmed reset removes its history and enrollment, disables capture and requires fresh setup

### Requirement: Manage the entire key lifecycle through the CLI

The public CLI MUST own vault setup, key generation, enrollment, confirmation, revocation, rotation, recovery and recipient status without requiring BB.

#### Scenario: Use a standalone installation

- **WHEN** a user manages recipients or rotates keys on a machine without BB
- **THEN** the CLI enforces the same possession checks, confirmation, selection and failure behavior as any attached client
- **AND** a local key generation command creates a new owner-only private file and a corresponding public file without overwriting existing files or printing secret material

#### Scenario: Use an adapter

- **WHEN** a BB user requests key management
- **THEN** the adapter delegates to the CLI and displays safe state or instructions without reading the database or generating, receiving, storing or authorizing private keys
- **AND** failed negotiation or an unavailable CLI cannot trigger a parallel key store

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
