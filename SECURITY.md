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
