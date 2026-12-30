# Tasks

## 1. Establish the privacy boundary

- [x] 1.1 Compare the seven deltas with existing CLI, Git and BB behavior. Run `npm run spec:check` and record any verified pre-existing coverage gaps separately in the behavior index.
- [x] 1.2 Document the encrypted evidence exception, account-readable metadata, trusted readers, source limits and lost-key risks in the architecture and security guides. Verify the decision records link to the alternatives and replacement criteria in Beads apg-ahe and apg-xbt.
- [x] 1.3 Add synthetic characterization tests for ordinary scan, agent JSON, Git decisions and BB detector combination. Run the existing suites and confirm no capture by default.
- [x] 1.4 Write the first failing temporary-home integration test for public-key setup, recording and metadata-only listing. Confirm failure is due to the missing vault contract before implementation.

## 2. Build the local vault and file reader

- [x] 2.1 Add maintained crypto and transactional storage dependencies. Verify locked builds for macOS and Linux release targets and update dependency notices.
- [x] 2.2 Implement pure evidence selection and session identity after failing tests for multibyte boundaries, neighboring matches, quote handling, private-key markers, conflicting identities and oversized spans. Verify exact expected values using generated data.
- [x] 2.3 Implement the file KeyProvider, protected master, metadata key and authenticated record format. Verify public-only writing, private-reader round trips, mismatched keys, substitution rejection and absence of plaintext in database files and journals.
- [x] 2.4 Add private storage, atomic publication, status, enable, disable and paged listing. Exercise unsafe paths, permission errors, corrupted rows, missing keys, stale cursors and concurrent writers in disposable homes.
- [x] 2.5 Add version 1 local commands, strict frames and typed failures. Verify operation allowlists, size boundaries, mismatched IDs, unsupported versions and empty versus unavailable outcomes.
- [x] 2.6 Implement local terminal reveal and document setup and listing in README. Exercise the examples in a disposable terminal and verify timeout, redirection refusal and no secrets in captured streams or process arguments.

## 3. Connect inspection adapters

- [x] 3.1 Run failing tests in `tests/guards.rs` for explicit scan recording and missed writes. Wire `scan --record` after successful response validation and verify unchanged JSON and exit codes for all detector modes.
- [x] 3.2 Add failing Codex and Claude cases for all lifecycle events and both modes. Preserve validated field boundaries and every eligible Finding through the adapter. Verify structured fallback, no destination reads and unchanged host actions on storage failure.
- [x] 3.3 Add failing disposable Git cases for staged, outgoing, restricted, notify and approved checks. Capture eligible units before early return and verify no unrelated lines, review changes or duplicate destination records.
- [x] 3.4 Refactor common capture selection out of the adapters and document opt-in, origin and failure rules. Verify the first integration test and all adapter regressions pass with BB absent.

## 4. Support connected readers

- [x] 4.1 Add failing enrollment tests with synthetic recipients. Implement the authenticated reader channel and challenge lifecycle. Verify host binding, fingerprint confirmation, possession, expiration, replay refusal and no remote ingestion.
- [x] 4.2 Implement approval by an existing reader and scoped delivery. Verify a second reader can access past and future selections while an unapproved client cannot unwrap either.
- [x] 4.3 Build the experimental macOS reader with device-bound key access and fresh Touch ID policy. Verify envelope compatibility, selection and cancellation guards using synthetic records. Track physical authorization, biometric changes and background tests separately in apg-cxk.
- [x] 4.4 Include experimental iOS source with Face ID permission text, pinned host and no passcode fallback. Verify the unsigned simulator build and Swift tests once. Keep these checks manual outside routine GitHub CI. Leave physical enrollment and UI verification in apg-cxk before promoting the provider.
- [x] 4.5 Document experimental setup, supported OS and hardware, file alternative and recovery-device enrollment. Check software interoperability and record unverified configurations in the behavior index.

## 5. Implement retention and key changes

- [x] 5.1 Add failing fixed-clock tests for full, age and exact-session cleanup. Implement previews and single-use confirmation, then verify equality at the cutoff, invalid selectors, expiry, cancellation and concurrent writes.
- [x] 5.2 Implement atomic removal of evidence and dependent state with replay protection. Verify stale writes, partial failure, surviving groups, future events, unrelated approvals and independent provider sessions.
- [x] 5.3 Add failing rotation and revocation tests. Stage and authenticate fresh keys and encrypted batches, then verify retained identities, history, owner access, replacement file keys and revoked-reader denial.
- [x] 5.4 Inject crashes, full storage, conflicting writes and transport failure around publication. Verify restart selects exactly one complete generation, preserves acknowledged writes and retries obsolete key removal.
- [x] 5.5 Add last-reader protection and destructive reset with separate confirmation. Verify cancellation, absence of automatic recovery, disabled capture after reset and fresh setup. Document cleanup, rotation, backup limits and lost-key recovery with tested examples.

## 6. Move adopted BB review state to the CLI

- [x] 6.1 Extend BB synthetic tests for migration of KV, large-state overrides, historical UUIDs and legacy references. Confirm failures before adding a typed CLI adapter and idempotent transfer. Verify rollback and cleanup retry after interruption.
- [x] 6.2 Route adopted thread reports, cursors, decisions, group metadata and history through the CLI. Verify multi-page reports, mixed comparison generations, one-time sends, restoration, failed writes and no legacy fallback in dispatch and Explain suites.
- [x] 6.3 Submit validated final audit occurrences from delivered event fields. Verify detector combination and exceptions, metadata-only import, explicit backfill, pause and rescan without duplicate or reintroduced evidence.
- [x] 6.4 Handle source deletion and vault cleanup during active audit and review. Test offline retry, invalidated grants, removed group anchors, withheld partial context and independent sessions.
- [x] 6.5 Document the migration boundary and compatible rollback procedure in the BB guide. Rehearse interrupted import and version mismatch with fake hosts and verify original data remains recoverable before commitment.

## 7. Connect BB controls and verify the release surfaces

- [x] 7.1 Add failing UI tests for setup, target selection, adoption, historical capture and cleanup. Implement status and preview controls, then verify cancellation, disabled audit, target changes, errors, duplicate prevention and refresh.
- [x] 7.2 Route adopted panel, group and mention eyes through the authorized viewer. Test opaque handoff, manual fallback, hidden states, focus loss and stale replies. Verify agent commands cannot request decryption and unmigrated sessions retain their existing eyes.
- [x] 7.3 Add reader-management guidance and public fingerprint refresh. Verify rendered UI and update README, plugin documentation and behavior-index links to actual suites and remaining hardware gaps.
- [x] 7.4 Run `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings`, `cargo build --locked --release`, `npm run spec:check`, `npm test`, `npm --prefix integrations/bb run typecheck` and `bb plugin build integrations/bb`. Record results and any unavailable platform checks.
- [x] 7.5 Exercise a synthetic CLI, agent, Git and BB session on one host with a second connected reader. Verify rotation, all cleanup scopes, restart, absence of raw data in logs and BB state, and standalone operation after BB disconnects. Use only disposable repositories and test accounts.
