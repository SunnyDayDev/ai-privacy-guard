## ADDED Requirements

### Requirement: Mask text with a common vocabulary

The CLI MUST offer explicit local redaction of UTF-8 stdin. Privacy Guard
owns the placeholders. A model supplies only typed ranges.

#### Scenario: Return masked text instead of an inspection report

- **WHEN** a caller runs `privacy-guard redact` (alias `mask`) with at most 512 KiB of valid UTF-8 without NUL
- **THEN** the CLI writes only the transformed text with exit 0, preserving untouched bytes including line endings
- **AND** input with no matches passes through unchanged, including empty input
- **AND** built-in rules work without a worker and cover a private key through its matching footer or end of input
- **AND** inspection exceptions and review decisions do not suppress masking

#### Scenario: Select a single model with different coverage

- **WHEN** a personal worker is configured and the input is nonempty
- **THEN** the CLI combines built-in ranges with validated findings from one Worker API request with `profile=mask` and `mode=scan`
- **AND** the CLI uses the local worker vocabulary and overlap priority across all ranges, including built-in matches
- **AND** the CLI renders the output locally without accepting replacement text from the worker

#### Scenario: Refuse unsafe output

- **WHEN** input is invalid, a configured worker fails or its reply contains an unknown wire category, unexpected text or an invalid UTF-8 boundary
- **THEN** the CLI exits 2 with no text on stdout and no input in diagnostics
