## Context

The fixed Privacy tab already resolves thread links. Reusing its ID keeps
mention navigation compatible. A single target routes Git requests before
the selected section consumes the target.

## Decisions

See [architecture](../../../../docs/architecture.md) for navigation, project
validation and model boundaries. Filtering after probing all hosts would
still access unrelated folders. The server narrows its query first and
rechecks returned IDs before host calls.

## Risks

Existing fixed Git tab references cannot select the removed entry.
Individual review tabs retain their IDs. Refreshing a folder list clears
transient confirmations. A stale client may need to reload after upgrade.
