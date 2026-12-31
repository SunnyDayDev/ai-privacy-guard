## ADDED Requirements

### Requirement: Inspect with a shared strategy

The CLI MUST offer the same inspection modes to BB and standalone clients.
Completed inspections MUST distinguish their actual detector coverage from
their Decision. A failed required check MUST never authorize forwarding.

#### Scenario: Submit one strategy inspection

- **WHEN** a caller supplies a version 1 JSON object with `text` to `privacy-guard strategy` on stdin
- **THEN** it defaults to `mode=configured`, `fallback=stop`, `keepStrong=true`, `interactive=false` and no excluded ranges
- **AND** configured coverage runs the normal context scan including any required worker, rules runs only built-ins and model runs only eligible predictions
- **AND** exit 0 returns version 1, status `complete`, mode, coverage, Decision and ordered Findings, including an empty array for allow
- **AND** single-pass coverage is `configured`, `rules` or `model`, and dual-pass coverage is `rules_model` or `model_rules` in execution order
- **AND** interactive requests give an isolated model transport two seconds and other requests give it six
- **AND** the scan label opt-in and optional BB eligibility metadata still work and this operation records no history

#### Scenario: Confirm in either order with the reference strategy

- **WHEN** `confirm` runs rules first
- **THEN** it skips the model for no rules or when all rules block and keepStrong is true
- **AND** `reverse` runs the model first and skips rules only after a negative result with keepStrong false
- **AND** after both passes only rule Findings overlapping at least one prediction survive, plus blocking rules when keepStrong is true
- **AND** overlap requires a shared byte, so adjacent half-open ranges do not confirm each other

#### Scenario: Combine independent evidence with the reference strategy

- **WHEN** `both` runs rules then model or `screen` runs model then rules
- **THEN** `both` retains all rules and `screen` retains only blocking rules regardless of keepStrong
- **AND** both modes append the model predictions that overlap no retained rule in their original order
- **AND** coverage identifies the completed passes in execution order, including short circuits

#### Scenario: Degrade only on explicit model failure policy

- **WHEN** an isolated model pass fails including timeout, absent worker or invalid predictions and fallback is `rules`
- **THEN** a successful rules pass supplies every rule Finding and coverage is `rules_fallback` even with no Findings
- **AND** no exception can apply to this result
- **AND** a failed rules pass, failed configured scan or isolated model failure with fallback stop is incomplete

#### Scenario: Reject invalid strategy input

- **WHEN** the request exceeds 4 MiB, has an unsupported version, unknown field or mode, invalid type or fallback, invalid UTF-8, NUL in text or more than 512 KiB of text
- **THEN** the CLI exits 2 with a bounded diagnostic and no complete reply, input text or provider diagnostics
- **AND** an incomplete inspection has the same failure contract and the next valid request can retry independently

### Requirement: Select an independent combination strategy

The account MAY supply an absolute executable path in `[inspection].strategy`
in personal modules.toml. The selected strategy MUST decide which original
Findings survive within the requested detector coverage and safety rules.

#### Scenario: Use a selected strategy

- **WHEN** a configured scan or strategy operation completes its required detector passes with a personal executable selected
- **THEN** the executable receives one version 1 JSON request on stdin with mode, keepStrong, actual coverage and at most 20,096 ordered Finding descriptors within 4 MiB
- **AND** each descriptor includes only category, half-open UTF-8 byte offsets, Decision and whether it is a model prediction
- **AND** the executable receives no inspected text, BB scope, exception eligibility or detector configuration in arguments or the request
- **AND** an exit 0 version 1 reply selects strictly increasing zero-based indexes, with rules before predictions for separate passes
- **AND** only the selected original Findings determine the Decision and any explicitly requested recording

#### Scenario: Signal an incomplete set of masking ranges

- **WHEN** either a built-in or selected strategy discards a candidate
- **THEN** the strategy command includes the optional boolean `withholdContext` set to true in its response, without sending the omitted ranges, categories or values
- **AND** when all candidates survive the field is absent
- **AND** the existing scan output shape remains unchanged

#### Scenario: Protect mandatory evidence

- **WHEN** a strategy omits a blocking Finding without an explicit confirmation mode and keepStrong false, or omits any Finding during rules fallback
- **THEN** the inspection fails without substituting a different strategy
- **AND** no strategy may create Findings, change a range, grant exceptions, claim additional coverage or recover a required detector failure

#### Scenario: Preserve the original eligibility limit

- **WHEN** an attributed scan or strategy request has more than 32 Findings before selection and an executable retains 32 or fewer
- **THEN** the CLI still reports no eligible BB exception indexes
- **AND** a smaller original pass can report only retained eligible predictions at their new indexes

#### Scenario: Reject an incompatible strategy

- **WHEN** configuration is invalid, the executable is unavailable, exceeds two seconds, exits unsuccessfully or returns more than 128 KiB, malformed data, unknown fields, wrong version, duplicate, reordered or invalid indexes
- **THEN** the operation exits 2 with no complete reply, no provider output and no fallback even when model fallback is enabled
- **AND** removing the selection restores the reference strategy for subsequent requests

#### Scenario: Preserve independent entry points

- **WHEN** a caller runs standalone scan without a selected strategy
- **THEN** the configured context scan retains its existing Finding order, JSON shape and exit codes
- **AND** isolated scan detector selection, agent and Git hooks, redaction and exception preview do not invoke the combination executable

#### Scenario: Exercise a replacement with synthetic inputs

- **WHEN** an implementor runs the published strategy checks against a compatible CLI with the reference strategy or a selected program
- **THEN** the checks exercise every mode, mandatory blocks, the maximum Finding count, oversized inputs, fallback, required failures and recovery without BB or installed models
- **AND** the example strategy keeps every mandatory Finding and the first review at each exact byte range, preserves all fallback Findings and rejects unsupported versions without echoing input
