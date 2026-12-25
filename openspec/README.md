# Behavior index

Start with the capabilities affected by a change. A Finding records what
inspection detected. A Decision controls whether an operation can proceed.
A recorded exposure can require review even after dispatch was blocked.

## What belongs in a spec

Cover behavior delivered to users and client applications. This includes
product rules and Decisions, CLI inputs and outputs, plugin interactions
and adapter behavior such as validating responses and reporting failures.

Leave development processes, repository maintenance, scripts, tooling,
model weights, specific models and settings outside behavior specs.
Keep setup instructions and configuration details in documentation.
For example, specify what a client sees when inspection fails. Omit the
model choice and the steps for configuring the worker.

When a task reaches behavior that has no scenario, check the current
implementation and tests or reproduce it with synthetic input. Record the
existing behavior before changing it. Cover only the affected path and
adjacent cases needed to understand or protect it. Describe the intended
change separately so reviewers can see what should stay the same.

For example, when changing how a CLI handles a malformed adapter response,
capture how the CLI distinguishes a clean response from a failed inspection.
Other adapter operations can wait until a task touches them.

## Capabilities

| Capability | Behavior | Representative automated checks |
| --- | --- | --- |
| [Privacy gates](specs/privacy-gates/spec.md) | CLI outcomes, installation, agent hooks, BB dispatch and detector combinations | [CLI and hooks](../tests/guards.rs), [release pins](../tests/test_install.py), [BB dispatch](../integrations/bb/tests/dispatch.test.mjs) |
| [Credential detection](specs/credential-detection/spec.md) | English and Russian disclosures, code, exports and technical lookalikes | [Synthetic disclosures](../tests/guards.rs), [decoder tests](../tests/test_decoding.py) |
| [Detector policy](specs/detector-policy/spec.md) | Presets, profiles, shared settings and Gitleaks rules | [Policy tests](../tests/guards.rs), [worker filtering](../src/scanner.rs), [Gitleaks integration](../tests/test_git_reviews.py) |
| [Git review](specs/git-review/spec.md) | Added lines, policy trust, approvals, revocation and BB review tabs | [Git hooks](../tests/guards.rs), [disposable repositories](../tests/test_git_reviews.py), [review UI](../integrations/bb/tests/ui.test.mjs) |
| [BB exposure review](specs/bb-exposure/spec.md) | History, grouping, one-time sends, dismissal, mentions and Side Chat | [Audit](../integrations/bb/tests/dispatch.test.mjs), [masked context](../integrations/bb/tests/explain.test.mjs), [review UI](../integrations/bb/tests/ui.test.mjs) |
| [Local worker](specs/local-worker/spec.md) | Worker API v1, redaction, transports, daemon and model adapters | [Worker contract](../tests/test_contract.py), [daemon](../tests/test_daemon.py), [model API](../tests/test_model_api.py), [decoding](../tests/test_decoding.py) |

## Check current behavior

Run these commands from the repository root after installing development
dependencies with `npm ci --ignore-scripts`.

```sh
export OPENSPEC_TELEMETRY=0
npx --no-install openspec list --specs
npx --no-install openspec list
npm run spec:check
```

Check [active changes](changes/) for deltas under `<change>/specs/<capability>/`.
Completed tasks can precede synchronization. For example, the plugin
exception rules in `scope-bb-plugin-exceptions` target `privacy-gates`.
Their [integration tests](../integrations/bb/tests/exceptions.test.mjs)
exercise attribution, rechecks, diagnostics and preview.

## Coverage limits

Strict validation checks the structure of specs and changes. Run the
[project checks](../README.md#build-and-test) to exercise the software.
The links above identify relevant suites without claiming a test for
every scenario.

- The installer test checks version references. It does not simulate a
  corrupt download or exercise a live plugin installation.
- Hook tests exercise synthetic events. Actual prompt suppression and
  output replacement depend on the host and its version.
- [Worker documentation](../docs/worker.md) covers wire details and
  deployment. Synthetic adapter tests cannot measure detection quality
  with real model weights.
- The [Git review backlog](../docs/backlog.md) tracks stale requests and
  the limits of trusting the local account. Approval tests do not establish
  human presence.
