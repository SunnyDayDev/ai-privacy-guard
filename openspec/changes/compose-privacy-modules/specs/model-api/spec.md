## ADDED Requirements

### Requirement: Select an inference destination independently of detection

The worker owner MUST be able to bind a Model API v1 name to a Unix socket or an executable bridge without a rebuild. A request can select only a name. Deployment details and worker policy MUST remain outside the prediction exchange.

#### Scenario: Preserve the reference deployment

- **WHEN** no routes are configured
- **THEN** the reference worker uses the selected model's socket under /models and defaults to privacy-guard-openai when no model is supplied
- **AND** the isolated Docker services still have networking and Docker logging disabled
- **AND** an explicitly supplied in-process adapter remains usable without a socket and rejects a different requested name

#### Scenario: Switch compatible deployments

- **WHEN** a worker starts with an owner-supplied absolute routes file containing integer version 1 and a nonempty models object
- **THEN** each valid model name selects exactly one absolute socket or program path from that file
- **AND** each batch uses one selection for all its items even if the file changes, and later or concurrent requests can select another name without changing the default
- **AND** each item sends only its original text, model, version, inference profile and remaining typed options to the selected destination
- **AND** using a bridge to another runtime or location leaves shared rules, masking and Finding identifiers unchanged for equivalent predictions

#### Scenario: Reject ambiguous placement

- **WHEN** the file is absent at the specified path, is not a regular file, is a symlink, exceeds 16 KiB, contains duplicate or unknown fields, or has invalid UTF-8, JSON, version, model names or routes
- **THEN** startup fails without sending any item or reporting deployment details
- **AND** with a valid file an unlisted model fails inspection even if a conventional model socket exists
- **AND** neither worker input nor options can supply an executable, address or configuration override to the worker

### Requirement: Exchange bounded predictions with a model program

An executable bridge MUST implement one Model API v1 exchange per invocation. The worker MUST validate executable and socket predictions against the same v1 contract before returning a successful batch.

#### Scenario: Complete a single exchange

- **WHEN** an executable is selected
- **THEN** it starts directly without arguments in / with only the account home and executable search path inherited when available
- **AND** it receives one UTF-8 JSON request of at most 4 MiB on stdin through EOF and returns one UTF-8 JSON response of at most 4 MiB on stdout through EOF with exit 0
- **AND** standard error is discarded and inputs, options and results stay out of process arguments and diagnostics

#### Scenario: Fail an entire inspection

- **WHEN** a program cannot start, exceeds five seconds including pipe I/O and exit, exits unsuccessfully, or exceeds its response limit
- **THEN** the worker aborts the exchange, terminates a still-running program and fails the whole batch without retrying or returning partial or rule-only results
- **AND** a later independent request can succeed after repair

#### Scenario: Reject ambiguous or invalid predictions

- **WHEN** a wire reply has invalid UTF-8, multiple JSON values, repeated fields, a changed option type, an incompatible envelope or even one invalid prediction
- **THEN** inspection fails without disclosing the reply or invoking another destination
- **AND** even repeated identical predictions count towards the 16,000 prediction limit before filtering or deduplication, including for in-process inference

#### Scenario: Verify an independent implementation

- **WHEN** a provider author runs the published model checks against a selected executable or Unix socket
- **THEN** synthetic valid, incompatible and boundary requests check v1 replies and rejection behavior without requiring specific model predictions, weights, a CLI or BB
- **AND** the checks use context and empty options by default, accept a supported inference profile and a bounded options object from stdin, and require a successful request after rejections
- **AND** the checks fail visibly without printing payloads or provider diagnostics

#### Scenario: Replace the demo runtime

- **WHEN** the owner selects the independent local-demo executable with the same model name, text, profile and options as the inline or socket demo
- **THEN** all three recognize standalone DEMO_VALUE markers with the same original UTF-8 ranges, including after multibyte text
- **AND** they match case by default, allow case_sensitive set to false, and reject unsupported options or a non-boolean value
- **AND** the executable runs locally without any network request
