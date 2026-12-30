# Spec Delta

## ADDED Requirements

### Requirement: Record standalone inspections deliberately

Standalone inspection MUST keep its existing output and Decision independent of optional vault recording.

#### Scenario: Explicitly record a completed scan

- **WHEN** a caller uses `privacy-guard scan --record` with enabled capture and a completed inspection
- **THEN** record the final Findings from the selected detector or configured scan in one invocation session, including blocked observations without asserting exposure
- **AND** keep the same stdout, labels and exit code as the equivalent ordinary scan
- **AND** a clean result creates no Finding

#### Scenario: Keep intermediates transient

- **WHEN** a caller runs ordinary scan, redact, mask, an exception preview, an intermediate BB detector pass or a BB dispatch check
- **THEN** the operation contributes no durable vault evidence
- **AND** a failed detector, invalid scope or malformed input never publishes a successful record or turns into a clean result

#### Scenario: Report a missed write

- **WHEN** recording is explicitly requested for Findings but capture is disabled or storage fails
- **THEN** emit a bounded storage warning on stderr without changing stdout, Decision or exit code
- **AND** never print the input, fall back to plaintext or defer input for later recording
