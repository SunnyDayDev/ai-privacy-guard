## Why

Codex and Claude users currently see anonymous commands and have to read arguments to tell three privacy checks apart.

## What Changes

Give each agent check a concise name on installation. Support existing registrations and custom labels. Keep inspection, trust decisions, BB and Git hooks unchanged.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `installation` adds descriptive status messages and preserves registration on upgrades.

## Impact

CLI init and status for project and global agent configurations. Users may need to review changed hooks in the host.
