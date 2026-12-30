# Model API Specification

## Purpose

Exchange typed, bounded predictions with a selected model adapter.

## Requirements

### Requirement: Isolate model inference

An adapter MUST return equivalent predictions for the same input and options
when called directly or through Model API v1.

#### Scenario: Switch models without changing the worker

- **WHEN** the model option changes between two inspections
- **THEN** the next request uses only the selected adapter
- **AND** the model returns predictions without applying shared rules or masking
- **AND** the worker validates model identity, options and UTF-8 byte ranges before combining predictions with independent rules

#### Scenario: Model failure

- **WHEN** the selected model is unavailable, has an invalid name, rejects a setting or returns an invalid response
- **THEN** inspection fails visibly without substituting a model or returning rule-only results

#### Scenario: Select a model decoder

- **WHEN** the general-purpose adapter receives neither a decoder nor sensitivity
- **THEN** it preserves legacy argmax grouping and direct mail requests retain their default behavior
- **AND** explicit Viterbi uses legal BIOES paths with adjacent boundaries and balanced, precise or sensitive presets
- **AND** the secret-only adapter defaults to balanced Viterbi and accepts only Viterbi for context and Git

#### Scenario: Preserve weak evidence in sensitive mode

- **WHEN** a complete candidate span has weak evidence distributed across several tokens
- **THEN** sensitive decoding discourages background tokens as well as rewarding span entry
- **AND** balanced and legacy decoding are unchanged

#### Scenario: Choose a supported decoding option

- **WHEN** a caller supplies only a sensitivity of precise, balanced or sensitive
- **THEN** the adapter selects constrained decoding and keeps adjacent spans distinct
- **AND** an explicit argmax combined with sensitivity, an unknown option or an unsupported profile fails inspection
- **AND** the secret-only adapter returns only SECRET predictions and rejects mail requests

### Requirement: Exchange Model API v1 predictions

A model service MUST accept one UTF-8 JSON request per connection and return
a complete prediction set for the selected item or a visible failure.

#### Scenario: Address a service

- **WHEN** a worker selects a model by name
- **THEN** the name starts with an ASCII letter or digit and uses at most 40 ASCII letters, digits, dots, underscores or hyphens
- **AND** the worker supplies exactly integer version 1, model, profile, options and text
- **AND** options exclude the routing field and preserve nested JSON types
- **AND** unsupported names and a request naming another model fail without a substitute

#### Scenario: Convert predictions at the boundary

- **WHEN** an adapter predicts a value after multibyte characters
- **THEN** its half-open character indices become half-open UTF-8 byte indices in each wire triple of start, end and category
- **AND** the response contains only version 1, model, status complete, the confirmed options and spans
- **AND** no predictions yields an empty spans array
- **AND** a tokenizer that cannot reproduce the original text fails inspection

#### Scenario: Reject an incompatible request or response

- **WHEN** a request exceeds 512 KiB of text or 16 KiB of encoded options, uses a boolean version or requests a profile outside context, git and mail
- **THEN** the service rejects the request
- **AND** the worker rejects a reply with extra fields, a changed identity or options, incomplete status or more than 16,000 spans
- **AND** even one unknown category, non-integer index, empty, reversed, out-of-bounds or split-character range invalidates the result
- **AND** an adapter error cannot turn an item into a clean result

#### Scenario: Probe and bound the reference socket

- **WHEN** a client sends a ping to an available service
- **THEN** the service responds ready without running inference
- **AND** a request over 4 MiB or response over 64 MiB produces a limit error
- **AND** a processing failure returns a safe error without model diagnostics or request text

#### Scenario: Exercise the example adapter

- **WHEN** the local demo adapter receives the standalone marker DEMO_VALUE
- **THEN** it predicts SECRET and respects a boolean case_sensitive option that defaults to true
- **AND** unsupported options and non-boolean settings fail without returning successful predictions
