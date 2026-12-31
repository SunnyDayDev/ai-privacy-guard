# Local Finding history

Capture is off until you configure a vault. Use a private directory on
the reading machine, outside any project. The CLI works without BB.
Encryption is the default. These initial instructions apply to both the
original vault and newly selected encrypted stores.

```sh
privacy-guard vault keygen --private-key reader.key --public-key reader.pub
privacy-guard vault fingerprint --public-key reader.pub
```

Generate files only at new paths. Copy **only** the public file to the
recording host. Compare its fingerprint with the one displayed on the
reader through an independent channel. The fingerprint is the lowercase
SHA-256 digest of the uncompressed P-256 point. The public file is SPKI
PEM and the private file is PKCS#8 PEM. On the recording host use the
verified fingerprint in place of the placeholder.

```sh
privacy-guard vault init --public-key reader.pub --confirm FINGERPRINT
privacy-guard vault status
privacy-guard scan --record < sample.txt
privacy-guard vault list --limit 20
privacy-guard vault list --session SESSION_UUID
privacy-guard vault disable
privacy-guard vault enable
```

Pass a returned continuation unchanged to `vault list --cursor`. A write
invalidates older cursors. Refresh the first page when that happens.
When the reader and vault share a machine you can use the following in
an interactive private terminal.

```sh
privacy-guard vault reveal FINDING_UUID --private-key reader.key
```

The terminal displays the match with limited context for ten seconds.
Do not use a recorded terminal, screen share or shared machine. A crash
or external interruption can leave visible text. An owner-only private
file has no separate biometric check. A public-only setup remains
unverified until a reader proves possession. Test with synthetic data
before relying on access. See [the security boundaries](../SECURITY.md).

## Selecting history

Without a `[storage]` section in the selected personal `modules.toml`, the
CLI uses the existing encrypted `~/.config/ai-privacy-guard/vault` unchanged.
To keep another history, put the following in
`~/.config/ai-privacy-guard/modules.toml` or in a personal profile's
`profiles/NAME/modules.toml` under the same account directory.

```toml
[storage]
store = "work"
backend = "redb"
protection = "encrypted"
```

Only `store` is required. The example shows both defaults. Use 1 to 64
lowercase ASCII letters, digits, hyphens or underscores, starting with a
letter or digit. The name selects `stores/STORE` under the account directory.
Different profiles with the same selection share that store. For example,
`privacy-guard --profile lab vault status` selects the lab profile for one
command. Apply the same profile to setup, recording and maintenance.
The original vault has no selectable name. A missing section in a named
profile also selects that original vault.

For independent storage use a new name and the absolute path of a
trusted [Storage API v1](../contracts/storage/README.md) executable.
The path must contain no control characters and fit within 4096 UTF-8
bytes. Only the program backend accepts this setting. Replace the path
below with your installation of the [SQLite example](../examples/storage/sqlite.py)
or another compatible program.

```toml
[storage]
store = "archive"
backend = "program"
program = "/absolute/path/to/provider"
```

Check status before initialization. Selecting a name creates nothing.
Initialize encrypted stores with the public key and verified fingerprint
as above. Each store has its own UUID, history, capture switch, reader
state and cleanup confirmations. Switching never transfers records.
Restore the previous settings to return to the previous store. Changing
the protection, backend or program path for an existing name fails. Keep
the entire private directory, including its binding, lock, metadata keys
and provider files, together. Do not rename or edit its files to migrate it.

On a provider failure, restore the compatible executable at the configured
path, check permissions, then check status and list history. A failed
commit acknowledgement can mean a complete write already took effect.
There is no automatic replay or fallback. A provider update at the same
path runs with the account's permissions. Verify its origin and compatibility
independently. The CLI cannot detect every omitted row or rollback by an
untrustworthy backend. Capture can miss writes under contention.

### Deliberate plaintext storage

**Anyone able to read a plaintext store or its backups can read the retained
evidence.** Both backends support this choice for a new named store.
A local program receives readable storage rows on its private stream.
An account key authenticates rows against corruption and provides no
confidentiality. Journal files and deleted pages may retain old data.

```toml
[storage]
store = "local-demo"
protection = "plaintext"
```

Confirm the exact name explicitly. Use the same private terminal precautions
as for encrypted reveal. Lists remain metadata-only.

```sh
privacy-guard vault init --plaintext --confirm local-demo
privacy-guard vault status
privacy-guard vault list
privacy-guard vault reveal FINDING_UUID --plaintext
privacy-guard vault reveal match:FINDING_UUID --plaintext
```

Status shows `"protection":"plaintext"` and no recipients. The second
reveal form omits context. Plaintext stores support local capture,
pause, resume, listing, cleanup and confirmed reset. They reject
`vault request`, `vault reader`, enrollment, approval, rotation,
revocation and key-based reveal. BB adoption and review require an
encrypted vault. If BB has already adopted sessions, keep its original
encrypted selection and use a separate profile for standalone history.

## Capture scope

After setup, enabled agent and Git hooks record Findings automatically.
Both notify and block modes keep their normal action. A blocked attempt
does not by itself establish an exposure. A returned tool result can
already be visible. Git records only inspected additions and the vault
does not grant approvals. Plain scan, masking, BB dispatch checks and
detector passes remain transient. Direct scans require `--record`.
A storage warning does not turn a failed inspection into a clean result.
A missed write is never queued for automatic retry.

A configured scan records only the Findings retained by its strategy.
It still masks all detected neighbors and repetitions in each excerpt.
BB receives only the final selection. If selection or an exception drops
a candidate, new BB evidence from that event has no surrounding context
and masked usage is unavailable for that event.

An encrypted vault protects metadata under a separate account key so normal
lists can run without the reader. Each match has a separate encryption key protected by
the current vault public key. An excerpt contains at most 256 bytes on
each side from the same field. Ambiguous context can be omitted. Other
unrecognized sensitive text may be present. No destination is reopened.

For encrypted stores use `vault request` for one version 1 JSON request
on stdin. The fields are `version`, a fresh UUID `id`, `op` and an object `params`. For
`status` use empty parameters. For `list` pass an optional session UUID,
limit (1 to 100, default 50) and cursor. Check exit zero, version,
matching request ID, revision, outcome `ok` and result schema before
use. Reject frames above 4 MiB. Failures exit 2 with a fixed reason.

## Connect a second reader

Independent clients can implement [Reader API v1](../contracts/reader/README.md).
Changing clients leaves the vault format unchanged. A new key requires
enrollment and approval.

Use an already authenticated SSH account and an independently verified SSH
host key. Configure a simple alias in your SSH configuration. The remote
non-interactive PATH must include the installed CLI. For a restricted SSH
key, the forced command is `privacy-guard vault reader` with forwarding
disabled. This command accepts only challenge and proof frames, with no
ingestion, history cleanup or generic key management endpoints. The
ordinary host account remains trusted.

Get the vault ID from `vault status` on the recording machine. Generate a
separate pair on the new machine and request enrollment there.

```sh
privacy-guard vault enroll --host ALIAS --vault VAULT_UUID --private-key second.key
```

Check the fingerprint on both devices independently. Within five minutes
approve the request on an already authorized reader.

```sh
privacy-guard vault approve REQUEST_UUID --confirm FINGERPRINT --host ALIAS --vault VAULT_UUID --private-key reader.key
privacy-guard vault reveal FINDING_UUID --host ALIAS --vault VAULT_UUID --private-key second.key
```

Omit `--host` for the local vault. Requests expire after five minutes.
Registration covers retained and future records on this vault. A vault
supports up to 32 recipients and 64 outstanding challenges. No private key
or decrypted evidence travels over SSH. The CLI restricts remote operations
to versioned `begin` and `finish` frames bound to the vault, generation,
challenge and requested action.

## Remove records

Preview exactly one scope. A day here is 24 hours. Age is measured from
first recording in UTC. The cutoff is exclusive. No automatic expiry is
enabled.

```sh
privacy-guard vault clear --session SESSION_UUID
privacy-guard vault clear --older-than 30
privacy-guard vault clear --all
```

Check the vault, cutoff and counts, including records from other adapters.
An empty selection changes nothing. To proceed run
`privacy-guard vault clear --confirm TOKEN` with the latest preview token
within five minutes. Any intervening write requires a fresh preview.
To cancel, discard the token. Clear retains recipients and configuration.
This is logical deletion. Source events, Git objects, backups and Git
approval state have separate lifetimes.

## Rotate, revoke and recover

Use an authorized local reader and the UUID from `vault status`. A full
rotation stages a new metadata key and re-encrypts retained evidence in
a transaction. Plan free space for both generations. During maintenance
writers can report missed recordings. On interruption check status and
retry against the committed generation.

```sh
privacy-guard vault rotate --private-key reader.key --confirm VAULT_UUID
privacy-guard vault revoke LOST_FINGERPRINT --private-key reader.key --confirm VAULT_UUID
```

To replace the current file key in one step, generate a fresh pair and
confirm its independently verified fingerprint. Both matching private
keys must be available locally for this operation. For separate machines,
enroll the replacement first and revoke the old key from the survivor.

```sh
privacy-guard vault rotate --private-key reader.key --replace-with next.pub --replacement-key next.key --confirm NEW_FINGERPRINT
```

If no reader survives, `privacy-guard vault reset` shows a permanent
loss warning. Only `vault reset --confirm VAULT_UUID` discards the vault
and enrollment. Keep the UUID private from untrusted tools. This command
trusts the local OS account and disables recording until fresh setup.

## Experimental Apple reader source

The CLI and BB release includes [reader source](../integrations/apple/).
There is no signed Apple app in the release. Physical Touch ID and Face ID
qualification is pending in Beads apg-cxk. Use synthetic data for evaluation
and retain an independently verified file reader for recovery and rotation.

Build on macOS 14 or newer with a compatible Xcode and Swift toolchain.
A Mac needs a Secure Enclave and enrolled Touch ID. An iPhone needs iOS 17
or newer, a Secure Enclave and enrolled Face ID. The simulator checks
compilation only.

```sh
cargo build --locked
bin/check-apple-reader
swift test --package-path integrations/apple
swift run --package-path integrations/apple PrivacyReaderApp
```

For iOS, install XcodeGen, run `xcodegen generate` in
`integrations/apple`, open PrivacyReader.xcodeproj and select your own
signing team and a unique bundle identifier before running on a test phone.
The application requests Face ID and local network access. No provisioning
credentials belong in the repository.

1. Choose **Create protected device keys**. The app retains local Secure
   Enclave references for a biometric agreement key and a separate SSH
   signing key. Changing the enrolled biometrics can invalidate access.
   Never assume restoring the app or its preferences recovers a reader.
2. On the Mac, leave the host blank to use the installed local CLI. For a
   remote reader, restrict the displayed SSH public key on the server to
   the reader command with no forwarding or terminal. Enter host, account
   and the independently verified OpenSSH host public key. SSH uses port 22.
3. Enter the server vault UUID. Choose **Request registration**, authorize
   on this device and compare both the request ID and public fingerprint
   with the approving reader. Use the CLI approval above or the registered
   device's **Review registration** action. For an initial test vault you
   can instead transfer the displayed public PEM to the writer and run
   `vault init` with its verified fingerprint. Enroll a file reader before
   storing anything important. Rotation and revocation require a surviving
   local file key in this release.
4. Enter a Finding UUID or paste up to 16 selected IDs separated by commas.
   A mention uses `match:UUID` for the value alone. The terminal command
   accepts that same reference in place of a single UUID. Confirm on the
   device for each selection. Missing evidence, a denied prompt or a
   changed host should leave the view hidden. Hide it manually, switch
   away or wait ten seconds. A failed operation requires explicit retry.

Reader registration covers the entire vault. A selection controls the
view, not the scope of the recipient's key. Already obtained plaintext,
old keys and ciphertext copies cannot be recalled by revocation.

## BB migration and rollback

Open **Privacy → Context → Finding vault** on the BB server. Verify the
server vault UUID and recipients before adopting a thread. Other hosts
have independent vaults. CLI setup alone never adopts any BB thread.
An adopted thread stays bound to its original vault UUID. Selecting another
store on the server cannot move ownership or authorize cleanup through
that thread, even with a valid token from the second store. Return to the
original selection and refresh to continue. With plaintext selected, the
panel disables vault actions even before initialization. The standalone
CLI identifies the selection with `"protection":"plaintext"` in status.

Pausing capture leaves review metadata, including decisions, with its
existing owner. A normal rescan cannot restore cleared records or fill
old evidence gaps. **Capture history** requires enabled audit and explicit
confirmation. It can store cleared occurrences again.

The adapter checks the current thread tip through a single descending SDK
query and uses only its sequence. It imports the authoritative large-state
override or KV report, history and decisions as metadata. CLI operations
`bb.stage` and `bb.commit` transfer a versioned snapshot in pages of 256
entries per collection. A retry replaces unpublished staging. The CLI
seals live selections before staging them. BB retains only the server
identity and migration phase for routing. Failed writes leave the previous
snapshot available. After a successful commit, BB verifies the snapshot
before retiring its previous copies. Refresh and retry interrupted adoption
with the same CLI and vault. An ownership marker prevents a second writer.
Deleting a thread queues an offline deletion for retry against its own
store on refresh or within one minute while the plugin runs.

Before commitment, keep the old state and repair or reinstall the matching
CLI and plugin. After commitment, pause capture and roll back only to a
pair that understands the vault protocol and ownership marker. Never
restore old BB tables over the migrated session. A reset destroys that
vault identity. Adopted threads then fail closed and need the original
vault restored from an independently protected backup to recover history.
Treat original BB events, backups and Git data as independent sources.

A protected eye displays a temporary opaque reader reference. The BB
adapter has no direct viewer bridge or key access. Transfer the reference
to the registered reader manually. For groups, select the displayed IDs
in batches. Unmigrated eyes retain the original event behavior. Agent
review remains limited to masked usage derived from available events.
