# Backlog

## Reconcile pending push reviews after a successful push

Status — open. A push that completes outside the original review flow can
leave requests visible in the CLI and BB after the destination already
contains the commits.

- Match the remote endpoint and destination ref before retiring a request.
  Keep other destinations and unresolved requests intact.
- Keep listing read-only. Distinguish stale tracking refs, failed pushes,
  rewritten history and commits that need review again.
- Cover terminal and BB clients with a disposable bare remote.

## Harden local Git approval storage and confirmation

Status — open. The first implementation trusts the local OS account.
A process with the user's permissions can edit approvals or call the same
CLI and BB APIs as a human. Encrypting the file alone cannot prove consent.

- Evaluate a separate approval broker with OS-backed user presence and
  protected storage on macOS and Linux. Keep CLI clients independent of BB.
- Bind explicit user consent to the same content, findings, destination
  and policy displayed during review. Prevent silent grants by client processes.
- Test direct file modification, replay after consumption, concurrent clients,
  broker unavailability and migration of existing local state.
- Document residual limits of client-side hooks and independent server checks.
