# Privacy gates Specification

## Purpose

Screen text locally, identify possible exposures and preserve developer control.

## Requirements

### Requirement: Inspect before forwarding

Enabled integrations MUST reject detected credentials and incomplete scans.

#### Scenario: An outbound prompt contains a credential

- **WHEN** BB or an agent hook inspects a credential in outgoing text
- **THEN** it rejects the prompt with a safe explanation
- **AND** the explanation contains no original value

#### Scenario: A required detector fails

- **WHEN** a configured worker times out or returns incomplete coverage
- **THEN** automatic forwarding and automatic commit stop

#### Scenario: Safe credential use

- **WHEN** a secret tool stores a value and only returns destination metadata
- **THEN** the guard does not open the file or flag the destination alone

### Requirement: Separate exposure from prevention

BB MUST identify possible exposures by thread and event without duplicating sensitive text.

#### Scenario: A tool emits a key

- **WHEN** a recorded tool result contains a key
- **THEN** the session indicates a possible exposure
- **AND** a side panel links to the event without storing its contents

### Requirement: Review staged content

Git MUST check the index and preserve hard prohibitions.

#### Scenario: Index differs from disk

- **WHEN** the developer removes a staged secret only in the working tree
- **THEN** the staged secret still stops the commit

#### Scenario: Ambiguous finding

- **WHEN** interactive review is unavailable
- **THEN** a finding that requires confirmation stops the commit

### Requirement: Independent integrations

Setup MUST be idempotent and preserve unrelated hooks.

#### Scenario: Repeat installation

- **WHEN** a user initializes the same project twice
- **THEN** only one managed entry per event runs
- **AND** unrelated hook entries survive
