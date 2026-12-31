# Behavior index

Specs cover the observable logic of every shipped artifact. A Finding records
an observation. A Decision controls whether an operation can proceed. An
exposure can require review even when a later send was blocked.

## Coverage by artifact

[Module composition](specs/module-composition/spec.md) covers per-request
selection and substitution. These checks exercise it across the related
capabilities. See the [provider contracts](../contracts/README.md) for
conformance commands and the [archived change](changes/archive/2026-12-31-compose-privacy-modules/proposal.md)
for scope.

| Boundary | Evidence |
| --- | --- |
| Application and composition | [Rust callers](../tests/application.rs), [profile isolation](../tests/composition.rs), [combined replacements](../tests/test_assembly.py) |
| Personal settings and detector validation | [Sources and Git binding](../tests/test_configuration.py), [injected detectors](../src/scanner/tests.rs) |
| Strategy, selection and BB coverage | [CLI modes](../tests/test_strategy.py), [wire validation](../integrations/bb/tests/strategy.test.mjs), [BB dispatch](../integrations/bb/tests/dispatch.test.mjs), [adoption](../integrations/bb/tests/vault.test.mjs) |
| Storage, protection and reader | [Lifecycle](../tests/test_storage.py), [transactions](../tests/test_storage_program.py), [reader interoperability](../tests/test_reader_contract.py) |
| Inference placement | [Model routes](../tests/test_model_transport.py), [worker batches](../tests/test_contract.py) |
| Independent versions and packages | [Manifest](../tests/test_distribution_contract.py), [package inventories](../tests/test_distribution.py), [installer](../tests/test_install.py) |

| Capability | User or caller contract | Evidence |
| --- | --- | --- |
| [Installation and hooks](specs/installation/spec.md) | Public installer, local and global CLI init and status, agent labels and upgrades, Git chaining, Codex and Claude lifecycle responses | [Installer](../tests/test_install.py), [hook events and registration](../tests/guards.rs) |
| [Privacy gates](specs/privacy-gates/spec.md) | Standalone scan, redact and mask, hook enforcement, asynchronous notifications, BB attribution, exceptions and preview | [CLI](../tests/guards.rs), [BB exceptions](../integrations/bb/tests/exceptions.test.mjs), [dispatch](../integrations/bb/tests/dispatch.test.mjs) |
| [Credential detection](specs/credential-detection/spec.md) | Strong and reviewable signals, English and Russian disclosures, structured data and lookalikes | [Synthetic disclosures](../tests/guards.rs), [built-in rules](../src/domain.rs) |
| [Detector policy](specs/detector-policy/spec.md) | Presets, profiles, trusted settings, weak evidence and Gitleaks | [Policy tests](../tests/guards.rs), [worker filtering](../src/scanner.rs), [Git integration](../tests/test_git_reviews.py) |
| [Git review](specs/git-review/spec.md) | CLI and BB review, staged and outgoing additions, policy trust, approvals, revocation and snippet controls | [Git hooks](../tests/guards.rs), [disposable repositories](../tests/test_git_reviews.py), [review tabs](../integrations/bb/tests/ui.test.mjs) |
| [BB plugin](specs/bb-plugin/spec.md) | Settings, dispatch and audit modes, Review, Submissions, Project hooks, Codex trust and Git inbox | [Dispatch](../integrations/bb/tests/dispatch.test.mjs), [Codex](../integrations/bb/tests/codex.test.mjs), [UI](../integrations/bb/tests/ui.test.mjs) |
| [BB exposure review](specs/bb-exposure/spec.md) | Event coverage, history, grouping, one-time sends, dismissal, temporary reveal, mentions and Side Chat | [Audit](../integrations/bb/tests/dispatch.test.mjs), [masked context](../integrations/bb/tests/explain.test.mjs), [review UI](../integrations/bb/tests/ui.test.mjs) |
| [Finding vault](specs/finding-vault/spec.md) | CLI capture, encrypted storage, cleanup, BB migration and review | [CLI](../tests/guards.rs), [vault](../tests/test_vault.py), [BB](../integrations/bb/tests/vault.test.mjs), [controls](../integrations/bb/tests/ui.test.mjs) |
| [Vault access](specs/vault-access/spec.md) | File keys, reader challenges, device source, revocation and reset | [Terminal and rotation](../tests/test_vault.py), [CryptoKit interop](../integrations/apple/Verification/Check.swift), [reader tests](../integrations/apple/Tests/ReaderTests/Interop.swift) |
| [Local worker](specs/local-worker/spec.md) | Worker API v1, reference client, mail, masking, transports and daemon commands | [Worker contract](../tests/test_contract.py), [daemon](../tests/test_daemon.py), [CLI](../tests/guards.rs) |
| [Model API](specs/model-api/spec.md) | Model API v1, adapter options, profiles, decoding, prediction ranges and failures | [Wire contract](../tests/test_model_api.py), [adapters](../tests/test_adapters.py), [decoding](../tests/test_decoding.py) |

A capability can span multiple artifacts. For example, a BB submission
uses the plugin's detector mode, the privacy gate's Decision and the
exposure review rules if the provider records an event. The Git inbox
and Git review tab share the same approval semantics as the CLI.

## Boundaries and evidence

Include defaults, user-visible configuration effects, UI states, actions,
error handling and data disclosure. Model contracts include accepted
inputs, supported options and output validation. Model weights and the
quality of individual predictions are outside this contract.

[Development](../docs/development.md) covers the workflow and checks.
[Architecture](../docs/architecture.md) records design decisions and trust
boundaries. [Worker documentation](../docs/worker.md) describes deployment,
model selection and protocol examples. [Active changes](changes/) contain
deltas that may already be implemented before synchronization.

The links identify relevant suites. Strict validation checks document
structure. Neither establishes that every scenario has an automated test.

- Installer tests simulate downloads and BB invocation. Live distribution,
  terminal prompts and platform compatibility need separate verification.
- Synthetic events and simulated BB hosts exercise handlers and rendered UI.
  Actual prompt suppression, output replacement and event availability
  depend on the host. A missing tool response cannot be checked on rescan.
- Worker tests use synthetic predictions and transports. They do not measure
  real model quality or exercise every container and hardware combination.
- Conformance checks cannot establish remote retention, cancellation beyond
  the selected process, storage durability on every filesystem or provider
  trustworthiness. Release checks use staged artifacts and simulated downloads.
- The [Git review backlog](../docs/backlog.md) tracks stale requests and
  limits of local account trust. Approval tests cannot prove human presence.

- Apple clients ship as experimental source. Physical Secure Enclave,
  Touch ID and Face ID checks, signed distribution, live SSH deployment
  and focus transitions on real devices remain unverified (Beads apg-cxk).
  Synthetic interoperability uses software keys and local pipes.
  The [Reader v1 limitations](../contracts/reader/README.md#history-and-known-gaps)
  include noncanonical inputs accepted by the current CLI and differences
  between client decoders.
