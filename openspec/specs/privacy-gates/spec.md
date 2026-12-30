# Privacy gates Specification

## Purpose

Inspect and mask supplied text, decide whether to forward it and scope BB dispatch exceptions.

## Requirements

### Requirement: Inspect before forwarding

Enabled integrations MUST reject unapproved credentials and incomplete required scans.

#### Scenario: An outbound prompt contains a credential

- **WHEN** BB or an agent hook inspects a credential in outgoing text
- **THEN** it rejects the prompt with a safe explanation
- **AND** the explanation contains no original value

#### Scenario: Distinguish an assignment from a signed link

- **WHEN** a worker reports an otherwise actionable `SECURE_URL` span consisting of an ordinary assignment such as `token=CHANGE_ME` or the prefix `token=`
- **THEN** the CLI reports a `credential` finding at the original byte range with the same decision
- **AND** this classification grants no assignment or model exceptions
- **AND** signed links and sensitive parameters immediately following a query or fragment delimiter keep the `signed_url` category
- **AND** ordinary links without a sensitive marker remain outside agent findings

#### Scenario: An outgoing message includes an attachment

- **WHEN** a BB message contains an attachment without text or with clean text
- **THEN** the guard allows dispatch without reading the attachment
- **AND** if text is present, findings or incomplete text inspection still block dispatch

#### Scenario: A required detector fails

- **WHEN** a configured worker times out or returns incomplete coverage
- **THEN** automatic forwarding and automatic commit stop

#### Scenario: Safe credential use

- **WHEN** a secret tool stores a value and only returns destination metadata
- **THEN** the guard does not open the file or flag the destination alone

### Requirement: Report standalone inspection outcomes

The public `scan` command MUST accept UTF-8 text on stdin without BB and
distinguish a completed inspection from a failure without echoing the input.

#### Scenario: Complete a scan

- **WHEN** inspection completes with no Findings
- **THEN** the CLI exits with code 0 and returns JSON with status `complete`, Decision `allow` and an empty Findings array
- **AND** a completed scan with Findings exits with code 1 and reports their categories, Decisions and half-open UTF-8 byte ranges
- **AND** a `block` Decision takes precedence over `review` when both occur

#### Scenario: Reject an incomplete scan

- **WHEN** the input exceeds 512 KiB, contains a NUL byte, is invalid UTF-8 or a required detector fails
- **THEN** the CLI exits with code 2 and a safe diagnostic without returning a completed scan

#### Scenario: Select a detector explicitly

- **WHEN** a caller requests `scan --detector rules`
- **THEN** the scan uses built-in rules without running the configured worker
- **AND** `scan --detector model` returns only eligible model predictions and fails if model inspection is unavailable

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

### Requirement: Preserve the standalone scan contract

CLI callers MUST receive a decision independently of optional adapter metadata.

#### Scenario: Request labels and exception eligibility

- **WHEN** a caller requests preset labels on a scan
- **THEN** each matching Finding includes its recognized preset names, including disabled presets
- **AND** other Findings omit the empty list and an ordinary scan omits this field
- **AND** a valid BB scope can add versioned eligibility indexes and a rule validity indicator without changing the scan Decision, Findings or exit code
- **AND** malformed scope metadata fails the operation without printing the input

#### Scenario: Check an exception before enabling it

- **WHEN** a caller previews a synthetic model secret with a prefix, value, suffix and valid scope
- **THEN** a matching eligible example returns index zero and a nonmatching one returns no indexes
- **AND** disabled rules participate only on explicit preview opt-in
- **AND** an empty value, a NUL or over 512 KiB of combined text fails without printing the example
