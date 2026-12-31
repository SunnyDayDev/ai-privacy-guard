# Security

Use a private GitHub vulnerability report if available. Otherwise open an
issue asking for a private channel without disclosing details. Do not include
credentials, transcripts, model inputs, private paths or unredacted logs.
Use synthetic examples. Revoke exposed credentials immediately.

The guard trusts the OS account, installed binaries, local BB host, configured
detectors and Docker daemon. Review changes to settings and hooks. Never
grant access to untrusted plugins or run setup inside untrusted repositories.
The first release targets accidental disclosure. It cannot contain an
adversarial process running with your account's permissions.

The owner also trusts every selected configuration, strategy, storage,
worker and model program and its destinations. Programs run with account
privileges. A worker or model bridge can send inspected text off the
machine. A strategy receives Finding metadata and can omit reviewable
matches. A changed program or remote service at the same path can change
behavior without invalidating Git approvals. Review and pin providers and
their settings. Cancellation cannot recall data already sent.

## Vault trust and recovery

Opt-in vault capture retains encrypted matches and limited surrounding
context by default. Context may contain additional undetected secrets. The inspecting
account can read operational metadata and sees input during inspection.
A database copy alone must not disclose the values. Keep a file reader's
private key away from the recording host for stronger separation. A local
file key is accessible to processes with the same permissions. Only approve
a new reader after independently comparing its fingerprint.

An explicitly initialized [plaintext store](docs/vault.md#selecting-history)
has no confidentiality at rest. The backend, anyone with file access and
backups can expose values and context. It has no reader key or BB access.
Switching stores does not migrate or erase old records. The following
reader recovery guidance applies to encrypted storage.

Every approved reader can access retained evidence. Arrange a second
trusted reader before losing the first. There is no recovery escrow.
Loss of all readers leaves only a destructive reset. Revocation and logical
cleanup cannot recall previous copies or erase backups, provider events or
Git objects. See [the decision record](docs/architecture.md#encrypted-finding-vault-decisions).
