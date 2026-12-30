## Why

Two indistinguishable panel entries made navigation ambiguous. Checking one
project's hooks queried all other ready environments, including remote hosts.

## What Changes

Unify Context, Submissions and Git under one shield. Limit hook operations
to the current project and preserve direct links to reviews and Findings.
Fill baseline contract gaps for the other shipped artifacts and separate
process and architecture guidance from behavioral requirements.

## Capabilities

### Modified Capabilities

- bb-plugin
- git-review

## Impact

The project operations in the plugin RPC contract require thread identity.
Clients and server ship together. Independent CLI and worker contracts stay
compatible. Model weights, account policies and stored reports are unchanged.
