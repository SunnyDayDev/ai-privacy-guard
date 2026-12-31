# AI Privacy Guard

Follow the [architecture requirements](docs/architecture-requirements.md).
Read [architecture](docs/architecture.md) and the [behavior index](openspec/README.md).
Read the affected specs and check active changes before editing behavior.
Use English in the repository. Keep the public CLI usable without BB.
For policy changes, update OpenSpec scenarios first. Write a failing synthetic test,
then implement, refactor and verify. Keep changes small and focused.

## Specification coverage

- Follow [the development workflow](docs/development.md). Cover observable
  logic in every published artifact, including the installer, CLI, hooks,
  plugins, UI components, adapters and worker and model APIs.
- Specify defaults, successful outcomes, failures and boundary cases.
  Include UI actions, state transitions and recovery. Cover model contracts
  and supported options. Exclude weights and prediction quality.
- Verify and record missing current behavior separately from intended changes.
  Keep the behavior index linked to actual checks and known gaps.
- Keep processes in docs and AGENTS.md. Record architecture, alternatives
  and decisions in docs. Keep behavior specs independent of implementation.

- Track unresolved design trade-offs in Beads. Record the alternatives,
  decision criteria and how a future change can replace the selected option.

## Git workflow

- Keep `main` protected. Start each feature on a separate branch from the
  latest `main`. Bring changes into `main` only through a GitHub pull request.
- Run the relevant checks and describe the behavior, tests and remaining
  risks in the PR. Never push directly to `main` or bypass its protection.
- For updates confined to `openspec/`, run `npm run spec:check` and skip
  application tests. This includes syncing and archiving a tested change.
- Take the task, write the change spec and tests, then implement and open
  the PR. After successful implementation CI, sync and archive the change.
  Push that OpenSpec-only commit to the same PR, verify CI and then merge.
- Keep pushes and releases explicit. Opening a PR does not authorize merging
  it or publishing a release.

## Engineering

- Use the domain terms Finding, Decision, inspection and exposure consistently.
  Keep policy pure. Put process, filesystem and SDK access in adapters.
- Only inspect data intentionally delivered to a boundary. Never open a target
  secret file to verify a write. No telemetry, raw inputs in argv, logs, errors,
  fixtures, issue reports or BB state. Never commit weights or deployment paths.
- Treat external data as untrusted. Validate sizes, versions, identifiers and
  UTF-8 byte ranges. A scanner failure must remain visibly different from clean.
- Use strict TypeScript and narrow types at SDK boundaries. Format Rust with
  cargo fmt. Document public behavior changes and residual risks.
- Run the checks in README before release. Use disposable repositories for
  init and synthetic events for integration tests. Never enable hooks on a
  developer's projects as part of testing.
