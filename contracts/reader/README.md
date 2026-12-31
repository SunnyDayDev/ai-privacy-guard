# Reader API v1

The Privacy Guard CLI maintainers own this authorization protocol. The
encrypted vault host provides `reader = 1`. A separately distributed client
requires `reader = 1` in its [component manifest](../installation/README.md).
The [JSON Schema](schema.json) describes the frames. The ordering, bindings,
failure handling and byte limits below are also required.

## Choose a reader

Install a trusted reader separately and run it when you want to enroll,
approve or view a Finding. Point its transport at the account's existing
`privacy-guard vault reader` command. No Guard rebuild, registration of
executable code, BB session or database access is needed. A different
client using an already approved key keeps its access. Each **new key**
needs enrollment and approval. Never move a device-bound key to do this.

Obtain the vault UUID and Finding UUID from the trusted owner. The host can
use `privacy-guard vault status` and `privacy-guard vault list` locally.
The file client can use the same vault from a private terminal.

```sh
privacy-guard vault enroll --vault VAULT_UUID --private-key second.key
privacy-guard vault approve REQUEST_UUID --confirm FINGERPRINT --vault VAULT_UUID --private-key owner.key
privacy-guard vault reveal FINDING_UUID --vault VAULT_UUID --private-key second.key
```

Generate a fresh reader pair beforehand and run approval on the existing
reader after independent fingerprint comparison. See the [operating
guide](../../docs/vault.md) for key generation, initial setup, verified SSH,
the experimental Apple app, recovery and local rotation. The CLI file client
uses the same actions locally and the wire protocol with `--host ALIAS`.
For a local file reveal without either connection option it can open the
selected evidence directly. A file key alone carries no biometric guarantee.

The host selects storage before each invocation. Keep both calls on the
same verified account and encrypted vault. A vault UUID identifies the
expected store and cannot select a backend, profile or program. Plaintext
stores do not support this protocol. The [Storage API](../storage/README.md)
operates on rows. A reader never implements it. Changing readers leaves
the stored format, backend, enforcement and capture settings alone.

## Transport and frames

Use a trusted local pipe or an authenticated confidential channel with a
pinned host identity. For SSH, restrict the account key to the fixed reader
command without a terminal, agent or forwarding. The reference remote
clients allow five seconds to connect and use a twenty-second exchange
timeout. Set deadlines and close the channel on cancellation. Never pass
frames or key material through arguments, environment variables, logs or BB.

One command invocation consumes **one** UTF-8 JSON object on stdin through
EOF. Send no second request on that channel. Limit each direction to
4,194,304 bytes including whitespace. Require exit 0 and exactly one
complete success object on stdout. A host refusal exits 2 without a success
frame. Treat every nonzero exit, timeout, malformed or missing reply as
failure. Discard diagnostics and any partial result.

| Object | Exact fields |
| --- | --- |
| Request | `version` integer 1, fresh `id`, `op` equal to `begin` or `finish`, `params` object |
| Success | `version` integer 1, same `id`, `outcome` equal to `ok`, `revision` positive unsigned 64-bit integer, `result` object matching that step |

Use canonical lowercase hyphenated non-nil UUIDs and standard padded Base64
for binary fields. Disallow duplicate names, extra fields, invalid Unicode,
non-integer number tokens for integers and booleans in place of numbers.
Enforce these rules and decoded lengths separately from JSON Schema.
Check correlation and the current action before using any result. A frame
ID correlates a reply. Only the challenge carries authorization state.
There is no remote status, listing, reset, rotation, ingestion, cleanup,
migration or general-purpose `vault request` operation.

## Authorize one action

For a public key use the uncompressed 65-byte P-256 point (04 prefix,
32-byte X and Y coordinates). Validate every point with your cryptographic
library. Its fingerprint is lowercase hexadecimal SHA-256 over those 65
bytes. On the wire `public`, `target` and `master` are Base64 points.
Keep all private operations local.

1. Send `begin` with `params = {vault, public, intent}`. Use one exact
   intent from the table. The result is `{challenge, generation, sealed,
   approval}`. Both IDs are UUIDs. Only approval gets a non-null
   `approval` object.
2. Open `sealed` with the selected reader key and the proof binding below.
   For approval, also verify the target and prepare its slot. Stop on any
   mismatch or cancellation.
3. Send `finish` with a **new frame ID** and `params = {vault, challenge,
   proof}`. Encode the 32 bytes from step 2 directly as Base64 `proof`.
   Add `wrapped` for approval. Otherwise omit it or send null. Verify the
   corresponding result before reporting success.

| Intent object | Exact label for proof binding | Who can begin |
| --- | --- | --- |
| `{"action":"enroll"}` | `enroll` | New key |
| `{"action":"approve","request":"R","confirm":"T"}` | `approve/R/T` | Registered key approving proven request R and independently verified target fingerprint T |
| `{"action":"reveal","id":"I"}` | `reveal/I` | Registered key requesting occurrence I |

Use existing RFC 9180 HPKE **base mode**, DHKEM(P-256, HKDF-SHA256),
HKDF-SHA256 and ChaCha20-Poly1305. Use a fresh single-shot context for
each envelope with UTF-8 info `ai-privacy-guard/vault/v1`. A 113-byte
envelope is the 65-byte encapsulated point followed by 32 encrypted bytes
and the 16-byte tag. Use these exact UTF-8 associated data strings with
no trailing newline. Substitute vault UUID V, generation UUID G, challenge
UUID C, reader fingerprint F and the label above.

```text
proof/v1/V/G/C/F/LABEL
slot/v1/V/G/F
```

### Enrollment and approval

Enrollment finish returns `{request, fingerprint, expires}`. Check that
`request` equals C and the fingerprint equals F. Expiry is the host's
begin time plus 300 seconds, expressed as whole Unix seconds. This is
pending access. Compare vault, request and fingerprint on both readers.
A request UUID or an authenticated connection alone grants nothing.

For approval the begin result includes `approval = {target, slot, master}`.
Require the target fingerprint to equal T. Open the slot with the approver
key and its slot binding. The plaintext is a 32-byte big-endian P-256
private scalar. Check its public point against `master`. Only after explicit
approval seal that same scalar to the target using `slot/v1/V/G/T`. Send
the resulting Base64 envelope in `wrapped`.

The approval finish result is `{version, id, generation, revision, status,
recipients}`. Require version 1, vault V, generation G, the reply revision,
status `enabled` or `paused` and an array of `{fingerprint, verified}`
including T with `verified: true`. The host checks envelope length and
possession, but cannot open the new slot. Verify actual access before
retiring any working key. Approval covers **all retained and future
evidence** in this vault until revocation.

### Reveal

Require exactly `{slot, record, aad, blob}`. Open the slot as above.
Base64-decode `aad` and parse its UTF-8 JSON as `[1,V,G,record]`. Check
the version, expected vault, challenge generation, exact record equality,
selected occurrence ID and `evidence: true`. Use the original decoded
bytes for both authentication steps. Re-encoding JSON can change them.

The [record schema](schema.json#/$defs/record) includes occurrence and
session UUIDs, first recording time in Unix seconds, origin, event and
field coordinates, category, Decision, exposure and evidence flags.
Treat producer coordinates as opaque metadata. The range is half-open
in the original inspection's UTF-8 bytes with
`0 <= start < end <= 524288`. The original text is unavailable to the
reader. Never fetch it to check a boundary or reconstruct missing evidence.

In the decoded `blob`, open the first 113 bytes with the master key and
`aad` to obtain the 32-byte data key. The remaining bytes are a 12-byte
nonce followed by ChaCha20-Poly1305 ciphertext and 16-byte tag. Open with
that data key and the same `aad`. Only after authentication decode the
UTF-8 JSON object `{before, value, after}`. Require a nonempty value of at
most 524,288 UTF-8 bytes and at most 256 bytes per context string.

Authorize and display only the explicit selection, locally for at most
ten seconds. A GUI must hide on dismissal, loss of focus or selection
change. A terminal reader must refuse redirected input or output and
require a private controlling terminal. Discard late results and sensitive
state. A `match:UUID` view omits both context
strings locally. The wire always requests one UUID and delivers the same
protected evidence. The Apple client accepts up to 16 distinct IDs for
one selection and performs individual calls. There is no batch operation.

## State, failures and limits

Each successful step commits separately and advances the vault revision.
Independent clients may interleave. Do not require adjacent revisions.
Challenges are single-use, bound to a generation and valid for elapsed
host time in `[0, 300)` seconds. There are at most 64 live pending entries,
including proven enrollments, and 32 active recipients. A proven enrollment
prevents another begin for that key until approval or expiry. Rotation
invalidates outstanding challenges. Pausing capture retains reader access.

There is no cancel operation. Stop before finish and let the challenge
expire. A failed proof need not consume a challenge. A dropped response
can follow a committed operation. Check local status before explicitly
retrying with a fresh challenge. Never substitute another key, host, store
or source event. Missing evidence can fail at finish even after a valid
begin. Revocation cannot recall copies already obtained.

## Check an implementation

Use Python 3.11+ on Linux or macOS with a trusted CLI. [check.py](check.py)
uses only the standard library, disposable homes, software keys and
synthetic input. The first command checks the host, file client and a
replaceable byte transport. The second additionally checks your reader.

```sh
python3 contracts/reader/check.py --cli /absolute/path/to/privacy-guard
python3 contracts/reader/check.py --cli /absolute/path/to/privacy-guard --client /absolute/path/to/test-adapter
```

The [test adapter](Probe.swift) shows how to inject a channel into the
existing Apple client without a device. On macOS build it from source
with the same compiler and target used by the [integration tests](../../tests/test_reader_contract.py).

```sh
swiftc -target "$(uname -m)-apple-macosx14.0" \
  integrations/apple/Sources/Reader/VaultReader.swift contracts/reader/Probe.swift \
  -o target/reader-probe
python3 contracts/reader/check.py --cli target/debug/privacy-guard --client target/reader-probe
```

The repository suite runs with `python3 tests/test_reader_contract.py`.
Override its default debug CLI with `APG_READER_CLI` and supply a built
adapter with `APG_READER_CLIENT`. Without an adapter, the suite builds
the software-key example on macOS and skips the positive client case
elsewhere. The host checks run on both platforms.

For another language wrap your client in a **test-only** executable. It
runs with no arguments, a separate temporary HOME and a system PATH.
Each test uses a new process and ephemeral key. The harness writes one
JSON line to stdin containing `vault`, `request`, `confirm`, `finding` and
the synthetic expected match `expected`. Have your client perform these
operations in order.

1. Enroll the fresh key. The harness approves it with the original file
   reader after a successful enrollment.
2. Approve the supplied pending request using the supplied fingerprint.
3. Reveal the supplied Finding and compare its value to `expected` in
   memory. Emit no evidence or other test output.

For each exchange write only the compact request followed by LF to stdout,
flush, and read one reply line from stdin. This framing is confined to the
test pipes. The harness uses a new CLI invocation per actual frame.
Exit 0 only on complete success. Exit 2 immediately on refusal, EOF or
invalid data. Expect disconnect, wrong version or ID, changed generation,
wrong target or master, corrupted ciphertext and a clean run. The harness
also verifies that the approved file reader can use its slot. Allow twenty
seconds per adapter session and per CLI command. The checker exits 0 on
success or 1 on failed checks, suppressing payloads and diagnostics.

To test a transport alone, call `probe(exchange, vault, public)` from
[check.py](check.py) with a fresh test point as bytes. Supply a function
that sends one bytes object and returns bounded reply bytes only after
successful exit. The probe checks the challenge and stops before proof.
It consumes a pending slot until expiry. Use a disposable vault. Run
only trusted executables. Temporary homes do not isolate processes from
the rest of the account.

## History and known gaps

- Generation 1 documents the existing 0.5.0 encrypted reader exchange.
  This publication adds a schema and checks without changing the wire or
  migrating state. Package SemVer, reader generation, vault key generation
  UUID and stored format evolve separately. An incompatible binding,
  permission, mandatory field or outcome requires a new protocol generation.
- The current CLI accepts some noncanonical inputs, including uppercase
  UUIDs, duplicate nested keys and extra fields in the enrollment intent.
  A challenge can be issued before the selected record is looked up.
  Emit only the canonical schema. The reference clients also check
  different subsets of result fields. For example, the Apple client relies
  on the authenticated record inside `aad` and ignores the outer record.
- Trust the selected client and host account. Readers can retain a master
  or evidence, context may contain undetected text and a terminal crash can
  leave text visible. Software checks cannot establish physical biometric
  behavior, secure erasure, live SSH pinning, UI focus handling or human
  presence. BB hands off opaque references manually. No BB viewer bridge
  or authorization cache is part of this contract.
