# Design

## Context

See [the proposal](proposal.md). The current CLI serializes Findings in `src/main.rs`. Agent hooks keep the first category. Git derives inspection text from additions and stores separate review marks. BB combines several CLI passes, attaches coordinates and groups occurrences, then saves thread state in KV or SQLite. Its eyes read original events. Neither the plugin nor the public CLI currently has a device key service. [Architecture](../../../docs/architecture.md) describes the existing account trust boundary.

## Goals / Non-Goals

**Goals**

- Keep a headless writer usable while all readers are locked or disconnected.
- Let a user read captured evidence after the source disappears, subject to explicit access and deletion rules.
- Keep BB as the adapter for events, presentation and BB authorization. Give the CLI sole ownership of durable state for enabled sessions.

**Non-Goals**

- No central upload, cross-host replication, background retrieval of provider history, remote execution of hooks, change to Git consent or claim of forensic erasure.
- No protection from a compromised inspector observing input, a hostile unlocked client, or independent copies in BB, agent logs and backups.

## Decisions

### One owner per host

Use a private account directory outside repositories, one redb database and a Rust vault service exposed through the executable. Open regular account-owned files without following links, restrict directories to 0700 and files to 0600, check sidecars and bound waits. Use [redb transactions](https://docs.rs/redb/) for atomic publication. Encrypt before writing to tables, including staging, indexes containing domain data and journals. Persist only opaque identifiers, schema and generation numbers, lengths, public enrollment material and ciphertext in the clear. The pure Rust adapter keeps musl release builds independent of a cross C toolchain for SQLite. Prefer this over extending BB's database, which would require BB for headless hooks.

A BB server uses its own CLI for recorded events. A separate host's hooks write to that host's vault. A connected reader selects a single verified host and account. Use local pipes or an authenticated, host-key-verified SSH channel to a fixed reader command with framed stdin/stdout. No listening service or forwarded agent credentials. No automatic transfer of evidence from remote hooks to BB. Keep remote reader operations separate from local ingestion and migration. Bind requests to the vault ID, operation, generation, selection and fresh challenge.

### Separate operational metadata and evidence

The CLI needs metadata for locked lists, badge counts, dismissal, expiry and deduplication. Use an independent random local metadata key kept outside the database in private account storage. This protects a copied database, while the host account can read operational metadata. Only opaque keyed indexes are searchable. Avoid a single full-database password, which would give background writers the same access to evidence as a reader.

Use maintained implementations of [HPKE](https://www.rfc-editor.org/rfc/rfc9180.html) and authenticated encryption. Generate a vault master encryption key pair on a trusted setup client. Keep its public half for unattended capture. Protect its private half separately for each approved recipient. Use a fresh data key per occurrence and seal that key to the master public key. Authenticate vault, generation, version, session, occurrence, field, category and range with each envelope. Bind metadata and sealed evidence together to reject substitution. Keep private material in scoped buffers, clear on release and never pass it through argv, environment, BB storage or logs. Follow [key lifecycle guidance](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html#key-management). Prefer a single master per vault to per-session enrollment costs. Access covers the whole vault, including history.

Provide a replaceable KeyProvider for recipient creation, possession checks, unwrap and authorization. Use a versioned P-256 recipient key format with validated public SPKI and local private PKCS#8 for the file option. A public key alone suffices to provision a writer. Verify the fingerprint independently and warn that capture can precede proof of readability. A device uses a non-exportable key protected by [Apple Keychain biometric access controls](https://developer.apple.com/documentation/localauthentication/accessing-keychain-items-with-face-id-or-touch-id). Require the current biometric set and fresh authorization. Use native macOS and iOS reader targets, with a small local viewer for BB handoff. A generic web prompt does not establish biometric key access. Keep the file provider usable on Linux and macOS. Qualify native key agreement and envelope interoperability with a real device before promoting that provider beyond experimental source (Beads apg-cxk).

A new reader proves possession on a time-limited challenge. An existing reader verifies the fingerprint, unlocks and seals the master for it. Validate the returned enrollment against the pending request before activation. A server login alone cannot add a recipient. Remote readers receive only scoped metadata and sealed evidence after the appropriate authorization. Render plaintext on the reader. BB passes an opaque reference to the viewer, never an unlock result or a private key. Where no viewer bridge exists, show the reference for use in the connected reader. Use a private, non-logging terminal view for file-key CLI access.

### Preserve inspection boundaries

Keep capture selection and scope rules pure. Adapters supply a validated view and field boundaries, never filenames to reopen. Extract the exact value using existing quote handling and trim adjacent context on UTF-8 boundaries. Mask known neighboring matches and repetitions before clipping. Omit context where boundaries or masking are ambiguous. A private-key marker authorizes only the marker. Never persist whole prompts, serialized events, blobs or unbounded model input. Evidence is the only intentional encrypted exception to the previous metadata-only history.

Use explicit `scan --record` for direct callers so ordinary BB detector subprocesses stay transient. Once enabled, agent and Git adapters capture final Findings from inspected units in both modes. Keep the first-category hook message and the existing Git approval pipeline. BB submits only final audited occurrences from the current in-memory event view via a local versioned stdin operation. No dispatch drafts, intermediate results or extra file reads. Validate sizes, ranges, attribution and event identity before encryption. Write a safe storage failure separately from the inspection Decision. Never queue plaintext for retry.

Derive a private session lookup from origin and a validated provider session ID, BB thread ID or a fresh invocation UUID when absent. CLI and Git default to one session per invocation. Public session handles are random UUIDs. Use stable event coordinates where available and independent occurrence IDs otherwise. Never correlate by secret value across sessions. Preserve BB occurrence UUID and legacy lookup semantics, comparison generations and suppression boundaries. Provider and BB observations may be distinct even for the same action. See Beads `apg-ahe` for future explicit session associations and external deletion reconciliation.

### Cleanup, key changes and races

Preview against one revision with a fixed UTC cutoff. Confirm by opaque single-use token. Delete matching evidence, report entries, historical coordinates, associated decisions and comparison state in one transaction. Rebuild derived counts. Invalidate affected views, grants and pending writes by generation. Keep minimal keyed ingestion watermarks to prevent automatic replay of cleared history. A deliberate historical import requires a fresh warning. Deleting a BB source thread also retires its session. Independent provider sessions survive.

For rotation, authenticate an existing reader and validate replacement recipients. Re-encrypt each retained record under fresh data keys and a new master on that reader. Replace the metadata key through a staged key slot. Stream bounded batches into a hidden generation. Verify all IDs, authenticated contents and counts before switching the active generation and recipient set in one commit. Serialize maintenance, check the base revision and abort on conflicting writes. A revoked recipient gets no new envelope. Rewrapping the old master alone would leave a previously learned master useful. On restart select the committed generation, discard abandoned staging and retry obsolete key cleanup. A cleanup failure after commit must report which generation is active. No export or recovery escrow. See Beads `apg-xbt` for alternatives and provider replacement criteria.

## Risks / Trade-offs

- A stolen key or saved ciphertext can outlive revocation → explain the limits and offer a second approved recovery device before loss. Losing every reader leaves only destructive reset.
- Other processes under the account can read metadata or replace binaries → distinguish this from biometric protection of the stored value. A file private key is only as private as its host.
- Context may include undetected sensitive data → use a small bound, mask known neighbors and apply the same authorization as the match.
- Rotation costs time and temporary disk space → stream and verify bounded batches, expose conflicts and disk errors, retain the previous generation until commit.
- Hardware, signing or native integration can be unavailable → expose an unavailable provider, require explicit selection of another configured reader and test supported devices separately.
- Cleanup can remove a group anchor while neighboring matches remain → invalidate old grants, recompute groups and withhold agent excerpts for partially deleted events.

## Migration Plan

1. Ship the CLI and reader protocol first. Verify compatibility before enabling capture. Keep existing installations off. Record the new trust model and the narrow encrypted evidence exception in the architecture and security guides.
2. On BB opt-in, freeze writes for the selected thread. Read the current large-state override or KV fallback plus history, decisions, cursor and legacy warnings. Validate and import bounded pages under an idempotent migration ID. Verify references and counts. Keep original state authoritative until commit.
3. Persist an ownership marker and retire old copies after committed import. Retry failed removal without ever reimporting stale rows, including after cleanup. Keep legacy rows metadata-only until explicit backfill. Surface incompatible clients or partial migration safely.
4. Before commit, keep legacy data intact and retry under the ownership marker without competing writers. After commit, pause capture and use a compatible CLI to recover. Do not downgrade into a second writer or copy evidence back into BB.
