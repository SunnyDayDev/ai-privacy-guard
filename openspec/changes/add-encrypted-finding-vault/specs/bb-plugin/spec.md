# Spec Delta

## ADDED Requirements

### Requirement: Show vault state and adoption in Privacy

BB MUST present the CLI's actual vault status separately from inspection progress, approval state and exposure counts.

#### Scenario: Opt in to server history

- **WHEN** a user opens Privacy settings
- **THEN** identify the server vault and distinguish loading, unconfigured, paused, ready, incompatible and unavailable states
- **AND** provide CLI setup guidance when unconfigured, with no automatic setup, key collection or policy change
- **AND** adoption explains the recording of values and limited context, identifies the thread and asks for explicit confirmation
- **AND** cancellation changes nothing and migration failure offers retry without claiming completion

#### Scenario: Backfill on request

- **WHEN** the reviewer chooses historical evidence capture for an adopted thread
- **THEN** warn that available old and previously cleared Findings can be stored again and offer confirmation or cancellation
- **AND** ordinary rescan does not imply consent and audit off disables this action
- **AND** partial or failed capture reports incomplete coverage without fabricating missing content

#### Scenario: Launch an authorized reader

- **WHEN** the reviewer chooses protected reveal
- **THEN** display hidden, waiting, unavailable or cancelled states as appropriate and hand only an opaque selection reference to the reader
- **AND** if direct handoff is unavailable offer the reference for use in a registered client
- **AND** hiding, leaving the view or changing thread cancels pending requests and stale replies cannot update the new selection
- **AND** a failure permits an explicit retry and never triggers a second automatic prompt

### Requirement: Delegate maintenance to the selected CLI

BB MUST scope maintenance to the identified server vault and expose no management authority to agents or project settings.

#### Scenario: Clear from Privacy settings

- **WHEN** the owner selects all vault records, records older than a positive number of days or one identified session
- **THEN** show the CLI preview with target, scope, counts and cutoff, including a warning when non-BB records are affected
- **AND** require explicit confirmation, allow cancellation and prevent duplicate submissions while busy
- **AND** refresh counts, lists and links after success and require a new preview after expiry, conflict, target change or failure

#### Scenario: Manage keys on the reader

- **WHEN** the owner selects device registration, replacement or revocation
- **THEN** direct the owner to the matching CLI or reader with the vault identity and public fingerprints
- **AND** refresh the active recipient list after completion without collecting private keys or biometric responses
- **AND** cancellation or loss of the server connection leaves the previous status unconfirmed until refresh
