# Proposal

## Why

CLI and hook users lack a shared history of Findings. BB keeps locations, so a reviewer cannot inspect a match after the source becomes unavailable or manage retention and device access from the CLI.

## What Changes

- Offer one opt-in vault per local account and machine. The CLI owns storage, session identity, retention and key management for standalone scans, agent and Git hooks and BB recorded events.
- Encrypt Finding metadata, the exact matched value and a small field-local excerpt. Background recording needs no interactive unlock. Keep inspection results independent of storage failures.
- Register approved devices for local Touch ID or Face ID access on supported clients. Alternatively, provision a public recipient key and keep the private key on the reading machine. Support revocation and key rotation with existing records preserved.
- Preview and confirm cleanup of the whole vault, one session or records older than a chosen age. Keep Git approvals and original provider histories separate.
- **BREAKING** for migrated BB sessions only. The plugin delegates durable reports, decisions and history to the CLI. Protected reveals require the selected reader even if BB still has the event. Import existing coordinates without silently collecting past values.

## Capabilities

### New Capabilities

- `finding-vault` — shared encrypted history, session identity, bounded access and cleanup.
- `vault-access` — device registration, local private keys, explicit reveal, rotation and recovery.

### Modified Capabilities

- `privacy-gates` — intentional recording of public scans while keeping intermediate checks transient.
- `installation` — agent capture with unchanged hook registration and host actions.
- `git-review` — record eligible additions independently of review requests and approvals.
- `bb-exposure` — move durable review state, preserve references and separate protected evidence from agent access.
- `bb-plugin` — display vault availability, authorized viewing and scoped maintenance through the CLI.

## Impact

Rust CLI and adapters gain private transactional storage, cryptographic libraries and a versioned client interface. BB server, review controls and mention handling become clients. Apple clients need native key access and device testing. The standalone CLI remains usable without BB or Apple hardware.

Excludes cloud replication, provider transcript ingestion, raw input archives, retroactive recovery of missing fields, changes to detection or enforcement, and encryption of the separate Git approval store. Existing installations retain current behavior until explicit setup.
