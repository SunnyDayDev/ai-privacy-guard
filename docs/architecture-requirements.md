# Architecture requirements

Privacy Guard ships a reference assembly. A user must be able to keep the
domain rules, replace our choices and continue taking compatible updates.
This document sets the design target. [Architecture and decisions](architecture.md)
describes the implementation and remaining differences. The [behavior
index](../openspec/README.md) and active changes describe shipped outcomes.

## Ownership and dependencies

- The domain owns the meaning of a Finding, a Decision, an inspection and
  an exposure. It defines what evidence is admissible and which safety
  conditions every strategy must preserve. Given the same validated facts
  and policy it returns the same result without I/O.
- Application code coordinates use cases, including inspection, recording,
  review, authorization and cleanup. It calls narrow contracts. It can run
  with synthetic dependencies without a CLI, installed model, Git or BB.
- Inbound adapters translate commands, hooks, UI actions and host events.
  Outbound adapters own files, processes, protocols, model runtimes, storage
  engines, credentials and SDKs. Keep each decision in one place. A UI can
  select a strategy and present coverage without implementing the strategy.
  Keep the standalone CLI usable without BB.
- Each executable has a composition root that selects compatible providers,
  constructs and connects them, and manages their lifetime. Only assembly
  code needs concrete implementations. It makes no policy decisions.
- A module's entire view of another module is its published contract.
  Private imports, database reads, parsing diagnostics, shared mutable
  globals and branching on another provider's name create hidden contracts.
  Pass the minimum data and capabilities required for each operation.
  Apply the same rules inside a subsystem. A function or a type can express
  a local boundary without a separate process or a plugin framework.

## Substitution and deployment

The acceptance test for an extension point is that an independent developer
can implement it from its contract, run the same checks we use and select it
in an installed application without a fork, a registration patch or approval
from this project. Reference and third-party providers follow the same rules
for data, validation, errors and authority. Internal helpers can be linked
statically. Dynamic boundaries must allow independent installation and
selection without rebuilding the host.

| Choice | Must be possible to vary independently | What remains stable |
| --- | --- | --- |
| Inspection | Detector, combination strategy, model, model options | Evidence semantics, range validation and failure reporting |
| Deployment | Inference runtime, hardware, process isolation, transport and location | Model predictions or worker batch contract, as appropriate |
| Configuration | Format, provider, per-request selection | Typed settings, source authority and validation |
| History | Store identity, persistence backend, protection, reader authorization | Selection, lifecycle, disclosure and transaction semantics |
| Client | Terminal, Git or agent hooks, BB, another application | Use case outcomes for the same inputs and effective policy |

A local model and an adapter to a rented server may implement the same
prediction contract. A whole worker can also be replaced. Neither choice
requires moving the vault or the decision logic. Users trust the tools and
destinations they select, including how they handle the data they receive.
The first version has no trust tiers or destination policy. Input data,
repository settings and replies still require validation. A project cannot
select executable code on the user's behalf.

Resolve a request's selection once. Allow concurrent requests to use different
settings without changing the default or interrupting in-flight work. Restarting
a particular provider is acceptable. Live code replacement is optional.
Do not answer a failed request from a different provider. Where an explicit
strategy permits a degraded check, report actual coverage. A failed required
inspection can never be presented as clean.

## State and protection

A store owns its state. Selecting B after A leaves A untouched, even when B
is empty or unavailable. Returning to A exposes only A's history. Switching
never copies, merges, erases, re-encrypts or implicitly retries against A.
Migration is a separate, deliberate operation with its own validation and
recovery guarantees. Compatible updates must respect the same ownership.

Separate persistence from protection and reader authorization. A storage
consumer need not know which database, cipher or unlock method is in use.
Key lifecycle operations are a separate capability. Selecting a different
reader need not change the stored format. Encrypted recording remains the
default when configured. Plaintext requires an explicit owner choice for
a distinct store and exposes its retained evidence to anyone who can read
the data. A failed unlock, missing provider or unsupported format must never
enable plaintext. Recording remains optional and independent of enforcement.

## Contracts and compatibility

Treat each published contract as a versioned artifact. Give it a responsible
owner, a specification, data definitions, examples, a change history and
a reusable conformance suite. Include defaults, units, supported capabilities,
limits, ordering, concurrency, error outcomes, cancellation, recovery,
side effects, state ownership and disclosure wherever applicable.
Tests must exercise success, failure and boundaries against replacements
as well as the reference provider. Model quality and weights vary separately.

Version each independently distributed component with SemVer. Internal code
travels with its package. Declare the contracts provided and required.
Distinguish package release, protocol compatibility and stored format.
An application bundle may pin a tested combination without forcing all
components to release together. A compatible replacement needs no unrelated
release. Check compatibility by contract before relying on a result.

For stable APIs a bug fix preserving guarantees is a patch, a compatible
extension is a minor release and a breaking change requires a major release.
Changing a default, error, permission or meaning can break compatibility
even when all fields are unchanged. Strict decoders may reject added fields.
A protocol or format may use a simple generation number.

Prefer a clear, justified break when preserving a contract would obscure
ownership, weaken safety or force clients to imitate provider internals.
Describe the benefit, affected consumers, failure on mixed versions, upgrade
order, state migration and rollback limits. Test that incompatible combinations
fail visibly. Retire temporary compatibility code when its stated scope ends.
