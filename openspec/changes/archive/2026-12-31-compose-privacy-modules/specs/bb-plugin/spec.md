## ADDED Requirements

### Requirement: Use the shared inspection result

BB MUST request inspection with the selected dispatch or audit mode and
handle unsupported replies as incomplete. Off MUST skip inspection.

#### Scenario: Preserve masked references and exception eligibility

- **WHEN** BB supplies a masked inspection view and excluded spans to a strategy inspection
- **THEN** each pass omits Findings wholly inside an excluded span before combination and retains matches extending outside it
- **AND** the CLI rejects more than 32,768 spans, overlapping or empty spans, invalid UTF-8 byte boundaries, spans outside the view, unmasked text in a span or a simultaneous exception scope
- **AND** with an unmodified attributed message eligibility is computed on the original passes before strategy selection and indexes refer only to surviving eligible predictions
- **AND** exceptions apply after combination, never to a confirming rule, degraded coverage or invalid exception settings

#### Scenario: Preserve the inspected byte view

- **WHEN** a BB string includes an unpaired UTF-16 surrogate
- **THEN** inspection uses the same replacement character as the event's UTF-8 byte view
- **AND** adjacent Findings retain the byte ranges used for reporting and masking

#### Scenario: Validate early completion before applying exceptions

- **WHEN** a strategy reply claims `model` coverage for `reverse`
- **THEN** BB accepts it only with keepStrong false and no returned Findings
- **AND** `confirm` with `rules` coverage requires no Findings or keepStrong true with only blocking Findings
- **AND** `confirm` with `rules_fallback` requires at least one rule that needed confirmation, including a reviewable Finding when keepStrong is true
- **AND** a complete two-pass inspection may return no Findings and other model modes may report an empty rules fallback
- **AND** short-circuited confirmation and rules fallback cannot report discarded candidates because they must retain every original Finding
- **AND** any contradiction means incomplete inspection even if the claimed Decision is allow or an exception would remove all Findings

#### Scenario: Validate the response against the requested scope

- **WHEN** BB receives a strategy reply for a scoped inspection, including rules fallback
- **THEN** it requires versioned BB metadata for that scope and rejects unsolicited metadata on unscoped inspections
- **AND** only strictly increasing in-range indexes into at most 32 returned Findings can exempt reviewable model secrets
- **AND** when the strategy discarded any candidate, 32 surviving Findings already exceed the original eligibility limit
- **AND** rules-first confirmation never permits an exception because reaching the model requires a built-in Finding
- **AND** invalid exception settings, rules-only coverage and degraded coverage require an empty index list
- **AND** rules fallback requires the explicit rules failure policy and cannot contain model-only Findings
- **AND** duplicate JSON fields, a failed process or contradictory metadata make the result incomplete without applying exceptions or allowing a one-time override

#### Scenario: Withhold context after selection or exceptions

- **WHEN** a valid strategy reply includes `withholdContext`
- **THEN** the only accepted value is literal true and BB carries that restriction through inspection even for zero remaining Findings
- **AND** removing any eligible prediction in BB also withholds context regardless of the returned flag
- **AND** absence of the flag with no removed predictions leaves context unchanged, as does skipping inspection in off mode
- **AND** withholding context alone changes neither coverage nor dispatch decisions

#### Scenario: Surface strategy failures and actual coverage

- **WHEN** the selected executable fails, the CLI lacks the strategy operation or its reply has incompatible version, mode, coverage, Decision, ranges or eligibility metadata
- **THEN** block stops dispatch, notify reports incomplete and audit records inspection failure without substituting another provider or granting an exception
- **AND** the same failure handling applies to replies larger than 1 MiB or exceeding the CLI budget of 1.2 seconds for interactive rules or configured, 3.2 seconds for other interactive modes and ten seconds in the background
- **AND** a later valid inspection can succeed without restarting the plugin
- **AND** a successful rules fallback remains visible independently on dispatch and audit, even for an empty result
