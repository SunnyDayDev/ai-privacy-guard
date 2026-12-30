# vault-access Specification

## Purpose

Allow unattended encryption and deliberate local viewing with device-bound or independently supplied keys, including safe replacement and loss handling.

## Requirements

### Requirement: Provision a vault for unattended use

The owner MUST explicitly choose an initial recipient. Writers MUST be able to encrypt without interactive authentication or access to a reader's private key.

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
