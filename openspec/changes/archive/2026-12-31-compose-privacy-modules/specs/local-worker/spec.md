## ADDED Requirements

### Requirement: Run the reference worker directly

The owner MUST be able to use the same reference rules and masking with a selected model deployment through a one-shot Worker API v1 program.

#### Scenario: Process one batch without Docker

- **WHEN** the reference worker is started with --stdio and optional --routes followed by an absolute route file path
- **THEN** it reads one Worker API v1 request up to 4 MiB through stdin EOF and writes a single complete v1 batch up to 64 MiB to stdout with exit 0 on success
- **AND** mask still selects context inference, item order and option confirmation are preserved, and an empty batch needs no inference
- **AND** a malformed request, limit violation, routing or inference failure exits nonzero without returning any successful items or disclosing inputs or provider diagnostics
- **AND** without --stdio the default service still accepts requests over its local socket

#### Scenario: Keep model Finding identities stable

- **WHEN** a model supplies a prediction in any deployment
- **THEN** the rule ID uses the model name and lowercase category separated by a dot, preserving the legacy opf prefix for privacy-guard-openai
- **AND** independent rule Findings retain their own source and rule IDs

#### Scenario: Check an independent worker program

- **WHEN** an implementor runs the published worker checks with a compatible selection
- **THEN** synthetic batches check v1 confirmation, ordering, UTF-8 ranges, scan and redaction behavior, boundaries and rejection of invalid input
- **AND** the checks use context with options omitted by default, accept another supported worker profile and a bounded options object from stdin, and require a consistent 16-digit hexadecimal policy revision
- **AND** the checks fail visibly on incompatibility without requiring model-specific predictions or printing payloads or provider diagnostics

### Requirement: Reject ambiguous Worker API v1 replies

The CLI MUST validate object shape and unique field names throughout a worker reply before accepting coverage, filtering Findings or rendering redacted text.

#### Scenario: Refuse positional records

- **WHEN** a worker returns a positional array in place of the batch object, an item object, a Finding object or the options object
- **THEN** the CLI rejects the entire reply even if the values match the expected fields in order or the Finding would have been omitted
- **AND** standalone scan and redact exit 2 without a completed result, transformed text, inspected input or worker output

#### Scenario: Refuse repeated names at any depth

- **WHEN** an object repeats a field name anywhere in the batch, items, Findings, options or an object nested inside an option array
- **THEN** the CLI rejects the entire reply even if the values agree or the final occurrence matches the supplied options
- **AND** names that decode to the same string, including escaped characters, count as duplicates

#### Scenario: Accept unambiguous reordering

- **WHEN** a later valid worker reply presents unique fields in a different order, including within confirmed nested options
- **THEN** object member order has no effect on coverage or the inspection result
- **AND** arrays retain their order and an option array in a different order fails confirmation

### Requirement: Decode Worker API v1 messages consistently across host transports

The reference client and daemon MUST accept only UTF-8 JSON with unique decoded object names at every depth, including control messages and objects inside option arrays.

#### Scenario: Reject ambiguous input before forwarding

- **WHEN** a direct client request or daemon batch repeats options, repeats a nested name even through a JSON escape, or uses an encoding other than UTF-8
- **THEN** the host rejects the request before forwarding it, even when the last value would pass validation
- **AND** the error has no successful items and discloses neither input nor malformed fields

#### Scenario: Reject an ambiguous handshake

- **WHEN** the daemon receives an invalidly encoded or duplicate-key greeting or the client receives such a handshake reply
- **THEN** the daemon does not act on an ambiguous operation and the client does not send inspection data or switch to one-shot execution based on an ambiguous state

#### Scenario: Reject ambiguous replies and recover

- **WHEN** a one-shot, streamed or daemon reply repeats any field, including nested confirmed options, or uses an encoding other than UTF-8
- **THEN** inspection fails without successful items, replay or disclosure of input or provider output, even if the last value confirms the request
- **AND** the daemon discards an invalid worker stream and a later independent valid request can succeed
