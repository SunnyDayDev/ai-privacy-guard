# Storage API v1

The Privacy Guard CLI maintainers own this local transaction protocol.
A program provides `storage = 1`. The CLI optionally consumes generation 1.
The [SQLite example](../../examples/storage/sqlite.py) is an independent
Python 3 standard-library provider, version 1.0.0, with SQLite schema 1.
Its package version, its private schema, the CLI's stored row format and
the wire generation can change independently. Providers own compatibility
with their previously committed state.

## Running a provider

Install a trusted executable outside projects. Select its absolute path
and a fresh store ID in the account's [modules.toml](../../docs/vault.md#selecting-history).
Run the usual vault initialization. No service, registration or CLI rebuild
is required. To upgrade in place, keep the configured path and preserve
the provider schema or support it directly. Test against a disposable store
before using production history. A different path needs a new store.

The CLI starts one process per transaction with no arguments, a clean
environment with `PATH=/usr/bin:/bin`, and the selected store's private
backend directory as its working directory. Use an absolute interpreter
when necessary. Keep **all** durable and temporary state in that directory.
It is initially empty, can be renamed between transactions, and is retired
as a unit on confirmed reset. Do not retain a path, run background writers,
share data between directories, follow symlinks or read parent files.
Use account-only permissions. Do not emit logs, telemetry or diagnostics.
The CLI discards stderr. Programs execute with account permissions.
The OS does not enforce this data boundary.

The only channel is a local full-duplex stream on stdin and stdout.
The account lock serializes operations per store, waiting up to 750 ms
for contention. Different stores can run concurrently. A provider must
serialize access including recovery from a disconnected predecessor.

## Frames

Exchange one UTF-8 JSON object per line, terminated by LF and at most
12 MiB (12,582,912 bytes) including LF in each direction. No banners,
duplicate fields or additional fields. The host writes one request, then
waits for exactly one flushed reply before sending another. There is a
five-second I/O deadline per exchange and a five-second exit deadline
after the last reply. Invalid or incompatible frames are failures.

Every request has integer `version` equal to 1, a fresh non-nil canonical
lowercase UUID string `id`, a string `op` and precisely the fields in the
table. Each successful reply has exactly `version`, the same `id`, and
`result`. The first request negotiates generation 1 before any rows flow.

| op | Additional request fields | result and effect |
| --- | --- | --- |
| `begin` | `create` boolean | `true` after opening an isolated transaction. True requires a new database. False requires an existing compatible database. |
| `get` | `key` | Base64 string of the current bytes or JSON `null` for an absent key only |
| `put` | `key`, `value` | `true` after staging insertion or replacement |
| `remove` | `key` | `true` after staging removal, including for an absent key |
| `keys` | `prefix`, `after` | Array of the next matching keys, in increasing unsigned ASCII byte order |
| `commit` | none | `true` after durable atomic publication, then exit 0 |
| `abort` | none | `true` after rollback, then exit 0 |

Keys are opaque strings of 1–128 bytes in ASCII 0x21–0x7e. Prefixes use
the same alphabet and may be empty. Values are 0–8,388,608 bytes encoded
as canonical standard padded Base64 (RFC 4648). No type interpretation,
case folding, normalization or value-based deduplication is allowed.

For `keys`, `after` is null initially, then the previous page's last key
with the same prefix. Return exactly the first 256 matching keys strictly
after that key, or all remaining matches when fewer exist. A short page
ends enumeration, so exact multiples need one more empty page. The host
rejects more than 1,000,000 keys for any one external enumeration.
Reads and enumeration include all preceding writes in the transaction.

The following example shows alternating requests and replies for a new
database. The illustrative value is a single byte.

```jsonl
{"version":1,"id":"e1c4fce2-e589-42a4-9d4c-9c63595c41c0","op":"begin","create":true}
{"version":1,"id":"e1c4fce2-e589-42a4-9d4c-9c63595c41c0","result":true}
{"version":1,"id":"c4e7caf0-52ec-4487-a132-394cba66af09","op":"put","key":"k","value":"YQ=="}
{"version":1,"id":"c4e7caf0-52ec-4487-a132-394cba66af09","result":true}
{"version":1,"id":"d5f86f25-2b29-43ad-8625-09ada05fa1bb","op":"commit"}
{"version":1,"id":"d5f86f25-2b29-43ad-8625-09ada05fa1bb","result":true}
```

## Failure and recovery

Reject invalid requests, unavailable databases, unsupported formats and
storage failures by rolling back and exiting nonzero without a success
reply for the failed operation. A read-only transaction normally ends
with `abort`. EOF, cancellation, process death or host failure before
commit must leave no published writes. The host may kill the process
without sending abort. Staging during initialization is published by a
directory rename only after a successful transaction.

After receipt of commit, recovery must show one complete state, even on
power loss. Exit failure, timeout, malformed output or missing acknowledgement
causes a visible failure even if publication succeeded. The host does
not retry. Query status and history before deciding whether to repeat
the operation. A malformed response must never stand for an absent row.

Encrypted stores supply encrypted rows plus opaque keys, generation ID,
sizes and access patterns. Plaintext stores deliberately supply readable
metadata, bounded evidence and index material. The CLI keeps row
authentication keys and reader keys outside the protocol. A malicious
provider running as the account could still read other files, omit records,
replay old state or retain deleted data. Row authentication cannot prove
storage completeness, freshness, physical erasure or durability.

## Conformance and history

Run from the checkout with a built CLI. The first suite tests the wire
directly and includes malformed requests, cancellation, bounds and
pagination. The second runs the same lifecycle assertions on redb and
the chosen program. Both use disposable directories and synthetic data.

```sh
export APG_STORAGE_PROGRAM="$PWD/examples/storage/sqlite.py"
export APG_STORAGE_CLI="$PWD/target/debug/privacy-guard"
python3 -m unittest discover -s tests -p test_storage_program.py -k Protocol
python3 -m unittest discover -s tests -p test_storage.py
```

Set the variables to your own executables to test a replacement. Run
`python3 -m unittest discover -s tests -p 'test_storage*.py'` to include
host failure injection with the supplied example. Terminal checks require
permission to open a disposable controlling terminal. These checks cannot
establish crash durability on every filesystem or verify a program's
trustworthiness.

- Generation 1 introduces transactions, ordered prefix enumeration and
  explicit create and rollback. Changes to required fields, limits, failure
  semantics or permissions need a new generation when incompatible.
