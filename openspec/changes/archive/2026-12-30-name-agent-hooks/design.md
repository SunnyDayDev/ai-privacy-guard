## Context

The setup adapter previously compared entire hook groups. A new display field alone could cause duplicate execution.

## Goals / Non-Goals

Identify checks at a glance while retaining their event IDs, order and commands. No changes to host permissions or inspection policy.

## Decisions

Use the shared statusMessage field. Match the managed group independently of the optional label. Preserve user labels. Shell aliases would change the command identity and the trust query.

## Risks / Trade-offs

Hosts decide when to display labels and may require review after registration changes. A label alone cannot establish trust. Older CLIs may fail to recognize named handlers.
