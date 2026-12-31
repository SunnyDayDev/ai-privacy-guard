# Maintaining shipped behavior

Start from [AGENTS.md](../AGENTS.md), the [behavior index](../openspec/README.md)
and [architecture decisions](architecture.md). Work in a branch based on
the latest main. Keep the public CLI usable on a machine without BB.

## Determine the scope

List the shipped entry points a change reaches, including callers outside
BB. For a worker option, trace CLI selection, direct application requests,
worker validation, model adaptation and the result shown by each affected
UI. For a review action, trace selection, confirmation, permission checks,
side effects, cancellation and recovery.

After installing development dependencies as described in the
[build instructions](../README.md#build-and-test), inspect current behavior
and work in progress from the repository root.

```sh
export OPENSPEC_TELEMETRY=0
npx --no-install openspec list --specs
npx --no-install openspec list
npm run spec:check
```

Check active deltas even when every task is complete. Compare scenarios
with public outputs and synthetic tests. Capture missing current behavior
in the relevant capability and link evidence in the index. Keep proposed
changes separate. Describe compatibility and trust decisions in
[architecture](architecture.md), setup in the relevant user guide and
contributor procedures here or in [CONTRIBUTING](../CONTRIBUTING.md).

## Change and verify

1. Claim the task and write its change spec. Specify each affected outcome, including negative and boundary cases.
   For UI, describe what the user sees, can do and can recover from. For
   APIs, include versioning, limits, failure signals and disclosure.
2. Before changing policy, run a synthetic regression test and confirm it
   fails for the expected reason. For refactoring, establish passing
   characterization tests before moving logic.
3. Implement and simplify. Use temporary homes, disposable repositories,
   fake hosts and synthetic predictions. Never install test hooks in a
   developer checkout or put sensitive examples in snapshots or logs.
4. Run the relevant [checks](../README.md#build-and-test). For changes
   confined to openspec/ run only `npm run spec:check`. Compare each delta
   with the implementation and test evidence before syncing. Track
   remaining gaps in the index.
5. Open a pull request describing behavior, checks and residual risks.
   Wait for successful application CI. Sync the delta into the capability,
   archive the completed change and run the strict spec check. Push the
   OpenSpec-only update to the same PR. Verify CI again before merging.
   Push, merge and release each require explicit authorization.

The [CI scope check](../.github/test-scope.sh) validates specs on every run.
A PR that changes only openspec/ needs no application checks. After an
implementation push, a specs-only follow-up can reuse a successful PR run
for its previous head and the same base. A changed base, failed check,
unavailable result or intervening code change requires full tests.
[Scope tests](../tests/test_ci_scope.py) exercise these cases.

Record unresolved design trade-offs with `bd create` in the local Beads
workspace. Include alternatives, selection criteria, a replacement boundary
and acceptance checks. Keep generally useful reasoning in the architecture
document so it remains accessible from a fresh checkout.

## Changing a module

Identify the [contract](../contracts/README.md) and its consumers. Exercise
the replacement through that boundary, including an incompatible provider
and a retry. Verify that changing one selection leaves the others usable.
Test stateful providers with separate stores and a return to the original.
Document any change in defaults, ordering, error handling or disclosure.

For a new runtime file, update the affected [source inventories](../distribution/)
and build the package from an extracted archive. Follow the [release
guide](releases.md) for version authorities and compatibility checks.
Run `python3 -m unittest discover -s tests -p 'test_distribution*.py'`
to check the manifests and local packages without publishing them.
