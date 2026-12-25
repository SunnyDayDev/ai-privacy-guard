## ADDED Requirements

### Requirement: Provide a common masking vocabulary

The reference worker MUST support the `mask` profile with the same
placeholder vocabulary and overlap priority as the CLI. Adapters MAY
recognize different subsets of the vocabulary.

#### Scenario: Keep all predicted categories with a single adapter

- **WHEN** a caller requests the mask profile
- **THEN** the reference worker invokes only the selected adapter with context inference for each item
- **AND** changing adapters can change coverage while preserving the meaning of each placeholder
- **AND** mask retains predicted personal data, including dates without birth markers and account numbers resembling order numbers
- **AND** ordinary context, Git and mail coverage remains unchanged

#### Scenario: Normalize a model's native labels

- **WHEN** an adapter recognizes a supported sensitive value
- **THEN** it maps the native class to a Worker API category before returning the original range
- **AND** an undifferentiated credential maps to `SECRET` and renders as `[SECRET]`
- **AND** only the following placeholders may be generated, in descending priority order
  - `[PASSWORD]`, `[OTP]`, `[LICENSE_KEY]`, `[SECURE_URL]`, `[TOKEN]`
  - `[DOCUMENT_ID]`, `[ACCOUNT_NUMBER]`, `[SECRET]`
  - `[EMAIL]`, `[PHONE]`, `[ADDRESS]`, `[PRIVATE_DATE]`, `[PERSON]`

#### Scenario: Resolve overlapping findings consistently

- **WHEN** the CLI or a direct worker request with `profile=mask` and `mode=redact` renders overlapping half-open UTF-8 byte ranges
- **THEN** each connected group is replaced once over its union with its highest-priority placeholder, independently of response order
- **AND** a password overlapping a generic secret renders as `[PASSWORD]`
- **AND** adjacent ranges remain separate

#### Scenario: Use the worker directly

- **WHEN** a direct client selects `profile=mask`
- **THEN** scan mode returns findings without text and redact mode also returns `redacted_text` computed from worker findings alone
- **AND** the reference client rejects a mismatch between the returned text and the validated findings
