# Proposal

## Why

Users need to change detectors, configuration, deployment and storage
without rebuilding the guard or adopting the reference installation's
choices. Maintainers need to ship a compatible provider independently.

## What Changes

- Allow personal, request-scoped composition and external providers.
- Separate policy from CLI, BB, configuration, model and database details.
- Keep existing defaults and require an explicit choice of a separate
  unencrypted store. Switching leaves prior state alone.
- Expose versioned contracts, reusable checks and independent packaging.

## Capabilities

### New Capabilities

- `module-composition` covers selection, configuration and compatibility.

### Modified Capabilities

- `finding-vault` covers independent backends, state and protection.
- `vault-access` covers explicit unencrypted access and reader capabilities.
- `privacy-gates` covers independently selectable inspection strategies.
- `bb-exposure` covers withholding context after partial selection.
- `bb-plugin` covers shared strategy requests and mixed-version failures.
- `model-api` covers alternative inference transports.
- `local-worker` covers selection and failure of model routes.
- `installation` covers independent component selection and versions.

## Impact

Standalone CLI users, hook and BB clients, direct worker consumers and
provider authors keep the existing default entry points. No automatic
migration, live code replacement, remote provisioning, weights, production
deployment or release is included.
