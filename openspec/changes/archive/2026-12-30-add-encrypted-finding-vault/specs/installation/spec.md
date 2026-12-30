# Spec Delta

## ADDED Requirements

### Requirement: Capture Findings at agent boundaries

Enabled vault capture MUST observe the same delivered data as agent inspection without changing hook registration, mode or host action.

#### Scenario: Capture in notify or block mode

- **WHEN** a Codex or Claude prompt, pre-tool input or post-tool response yields several Findings
- **THEN** record each eligible Finding once for that inspection with its host, event kind and valid supplied session identity
- **AND** keep the normal first-category message, exit zero and preserve any denial, suppression, stop or replacement
- **AND** report an attempted prompt or tool input separately from a potential exposure in a returned result

#### Scenario: Preserve structured input boundaries

- **WHEN** structured data yields a match during initial inspection or the decoded string pass
- **THEN** capture only the validated match and bounded context from its own inspected field
- **AND** reject evidence spanning concatenated fields and never open a destination file or infer an omitted response
- **AND** a clean event still returns an empty object, while incomplete inspection remains distinct and contributes no invented Finding

#### Scenario: Keep a hook usable while locked

- **WHEN** a reader is locked or disconnected
- **THEN** background capture with a valid writer key requires no interaction or BB process
- **AND** a write failure adds a bounded storage warning to the Finding response without weakening a block or adding enforcement to notify mode
