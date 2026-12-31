# Architecture and decisions

Follow the [architecture requirements](architecture-requirements.md) for
module ownership, substitution, compatibility and independent releases.

The domain has two different questions. Is an operation safe to proceed?
Was sensitive content already visible? A Finding is an observation with a
category and a half-open UTF-8 byte range. Policy turns findings into a
Decision. An Exposure links an observation to a BB event sequence. Preventing
one send cannot retroactively clean an exposure.

## Contract boundaries

[Profiles](modules.md) show how to change the reference assembly. The
[contract index](../contracts/README.md) links each interface to checks.

| Boundary | Ownership | How to substitute |
| --- | --- | --- |
| [Application library](../src/lib.rs) | Validated inspection, Decision, separate recording outcome and [strategy policy](../src/strategy.rs) | Link a different host and inject detectors or recording functions |
| [CLI](../src/main.rs) | Command and process lifetime, input, output and exit status | Use the library or call an individual contract directly |
| [Composition](../src/composition.rs) | Account and profile resolution, immutable selection per invocation | Select a profile and supply its own settings provider |
| [Detector adapters](../src/scanner.rs) | Bind rules, validated worker batches, Gitleaks and host policy | Supply a worker program or container, or inject test detectors |
| [Inspection adapter](../src/strategy_cli/mod.rs) | Translate a request, run required passes, validate selection and map exception indexes | Select a combination program independently of the detectors |
| [Worker](../engine/worker.py) | Model routing for the reference service | Change model or location with a route, or replace the worker |
| [Vault](../src/vault/mod.rs) | Capture, reader authorization, maintenance and history | Bind a backend and protection to a named store, choose a compatible reader independently |
| [BB](../integrations/bb/guard.ts) | Host events, scope, user settings, dispatch and presentation | Use the same CLI inspection contract from another host |

The CLI resolves one immutable module selection per invocation. It keeps
enforcement mode independent so a broken selection can still produce the
correct hook outcome. Each adapter decodes only its section. The reference
scanner composes detector functions. A shared [process adapter](../src/process.rs)
bounds one-shot exchanges, including the time spent waiting for inherited
pipes. Persistent workers and transaction protocols manage their own lifetime.

BB requests an inspection with its chosen mode. The Rust policy selects
pass order and mandatory evidence. A combination program receives only
validated Finding descriptors and returns indexes. The original prediction
determines eligibility for an exception even after narrowing. BB checks the
returned coverage and displays degraded outcomes. Standalone detector
probes, redaction, Git and agent hooks retain independent coverage rules.

Worker and model contracts are separate. A mail client can call Worker
API v1 directly. Clients can share validation and masking while individual
model services change independently. Users trust the programs and remote
destinations they select. Projects cannot install a route or change the
account's executables.

### Extension decisions and limits

- Bounded process messages allow providers written in different languages.
  Native plugins would couple the host to a binary interface. If measured
  startup costs become prohibitive, replace the transport after defining
  service cancellation, isolation and recovery (Beads apg-5qs).
- A small personal TOML document selects modules before a settings provider
  exists. A recursive provider registry would itself need bootstrapping.
  A different host can supply its dependencies directly. The CLI has no
  global provider catalogue or live code loader.
- The [release manifests](releases.md) separate component versions from
  wire generations. The published 0.5.0 CLI lacks the strategy command.
  Upgrade that CLI before using the new BB plugin. A missing command
  yields incomplete coverage. Existing clients can keep calling scan.
- Inspection and strategy policy are reusable Rust interfaces. Git review,
  vault management and hook lifecycles currently expose their public CLI
  operations. The linked rule set, fixed bootstrap schema and two bundled
  protection modes still ship with the CLI. A new on-disk protection format
  needs a compatible implementation and a reviewed state transition
  (Beads apg-awt). Alternative unlock methods are tracked in apg-qia.
  A new store, external row engine, reader, model, configuration provider
  or Finding selector requires no host rebuild.

## Detector and deployment decisions

Model predictions use character coordinates inside an adapter and bytes
on the wire. One span validator checks half-open ranges and vocabulary in
the caller's units. Each byte boundary also verifies character alignment.
This avoids a shared assumption that a character occupies one byte.

An agent hook and BB audit are independent observers. PostToolUse receives
the tool response at execution time. BB can later inspect only fields the
provider included in the recorded event. A successful scan of arguments
cannot certify an omitted result. Reading a destination file to reconstruct
a missing result would cross the original inspection boundary.

The BB adapter invokes the same executable as the agent hooks. Installation
never depends on BB being present. A user-level configuration can require
additional detectors. A repository cannot set an executable in that file.
Protect the local account and review hook files when trusting a checkout.
A process with the user's filesystem rights can change local policies.
Offline detection is best effort. It cannot revoke credentials, see an
entire hosted context or guarantee that another tool did not store input.

The CLI selects either a trusted local program or a container from
personal configuration. Both speak [Worker API v1](worker.md#worker-api-v1).
An explicit program runs once per request with the user's permissions.
For containers the local client consumes the container name and pins
the inspected ID after checking the Docker endpoint, network mode and
log driver. The daemon keeps one `docker exec` stream open. It validates
the next target when the worker container changes or the stream reconnects.
Updates to a running container may go unnoticed until reconnection.

The host passes the other settings as typed options. The reference worker
consumes the model name and forwards remaining options to a
[ModelAdapter](../engine/adapters.py). It can call an in-process Python
implementation, a versioned Unix socket service or a configured program.
The latter can bridge to a rented server. Text then leaves the machine
under that adapter’s retention and cancellation policy. In the reference
Docker deployment each model service
owns one model. Only its socket volume is shared read-only with the worker.
The model has no access to the Docker daemon. Changing a model does not
replace the worker stream. Each adapter owns its decoding settings.
Model API and Worker API ranges use UTF-8 bytes. The internal adapter
uses character indices. The worker validates spans and applies shared
rules and masking. The CLI validates the final response before policy.

Explicit CLI redaction uses the worker's `mask` profile in scan mode.
It needs the original ranges so it can merge built-in findings with worker
findings before replacing any bytes. Filtering for a Decision would discard
personal data and apply inspection exceptions. Instead, the CLI renders the
union directly, using the same [category order](../engine/categories.json)
as the worker. Adapter-specific labels are translated at the adapter boundary.
No replacement map is persisted.

Clients use a user-owned socket in `~/.config/ai-privacy-guard/run` with
no group or other access. A file lock serializes startup. Control requests
stay available during inference. Only one batch is in flight on the stream,
and results undergo v1 validation before delivery. No payload cache is
maintained. Requests can exist in process memory while queued or executing.
Processes under the same account are inside the trust boundary.

Git inspection compares immutable trees and maps added lines back to blob
line numbers. The detector input omits prior context, with blank lines
between unrelated hunks. The Git adapter resolves personal policy by
worktree root, then reads the tracked policy from the inspected tree.
The shared schema accepts `git.weak`, ignore lists, detector profiles and
declarative Gitleaks rules.
Snapshot mode applies the stricter weak setting and keeps personal tuning
unless the user trusted that exact blob in the clone's Git configuration.
Explicit worktree mode reads the regular root file without following symlinks
and lets the current setting win. The source selector lives exclusively in
personal configuration. Weak signals are classified by worker source,
category and rule identifier, independent of file extension.

Interactive inspection at a Git root uses the indexed policy with the same
trust rules. BB resolves ready primary-host environments on the server
and masks provider UUID metadata in its own event adapter. No message
text crosses a host RPC for policy lookup. Detector profiles govern
processing of validated worker results and arguments to Gitleaks. They
leave worker v1 transport profiles and BB mode selection independent.
Ignore matching is confined to individual eligible byte ranges. Git review
identity binds the personal ignore configuration, selected profiles and
shared policy file ID plus effective Gitleaks rules without storing
expressions in the review store.

The Gitleaks adapter passes validated rule IDs to the native selector.
For custom rules and scoped exceptions it serializes a narrow TOML schema
into a private temporary file and keeps the file alive for the subprocess.
No input text is written there. Native allowlists run before the aggregate
Gitleaks exit status. An unsupported version or configuration failure leaves
inspection incomplete. An explicitly restricted rule list reduces coverage.

### Enforcement and notification

The personal mode and detector policy have different failure semantics.
Keeping the mode in a small account-owned file lets hooks distinguish
incomplete inspection from a configuration failure that prevents choosing
a mode. A project cannot opt the account into notification mode. The hook
adapter maps a Finding or failure to a safe host message. Advisory Git
checks reuse the diff and scanner but skip the approval lifecycle entirely.
The standalone scan contract remains useful to other consumers.

BB chooses independently because a server can manage several hosts.
Ordinary sends can return before project lookup and detection. Four
background checks can run concurrently. Saturation yields an incomplete
notice. Per-thread tickets discard stale completions and the most recent
256 nonempty statuses remain in memory. There is no durable dispatch queue.
Deletion and disposal invalidate tickets. The recorded-event audit remains
the source for location-based review and duplicate grouping. An advisory
send never grants permission to read additional event content.

### Git approval lifecycle

The CLI owns the review state. BB is another client of the same host CLI.
No review depends on an active editor session or running model daemon.
An unapproved inspection produces a request per commit and destination.
Retries run the detectors again. A request identity covers the inspected
revision, policy, configured detector paths, CLI version and finding locations.
Commit requests also bind the parent IDs and local branch. Hard blocks
and incomplete inspections stop before any approvals are consumed.

The approval command checks the recorded tree object, branch and parents.
A temporary index can disappear as soon as a hook blocks Git. Only the
retry checks the actual index against the approved snapshot. Reading reviews
uses the atomically replaced file directly, including in read-only clients.
BB resolves the visible environment by ID and revalidates its path on
mutation. Requests belong to the worktree and can surface in several
threads. The header and panel query visible environments on focus and
every 15 seconds. The host skips CLI review queries in ordinary repositories
that have no review store.

One fixed Privacy panel owns navigation to Context, Submissions and Git.
Switching sections unmounts the previous view, including temporary reveals.
The selected section survives consumption of BB's transient target. A thread
change resets the selection. Header alerts and finding links choose a
section before resolving the list, occurrence or pending requests.

Project hooks takes the thread ID and resolves its project on the server.
Environment lookup filters by project and readiness before any host probe.
Binding the host, environment, path and thread on each action prevents a
stale row from redirecting installation or trust checks to another project.
A project can own several worktrees. Only environments attached to the
thread support opening a Codex terminal.

Review opens an action tab keyed by environment and request IDs. The tab reloads
the request or unused approval and hook status from its environment. Restored tabs start
hidden. The list stores visibility in memory and requests snippets as
revealed rows enter the viewport. Hidden rows use blurred placeholders
with no source text. Hiding unmounts the snippet even during an outstanding
request. The header uses the inbox approval or revocation command and closes the matching
tab instance after success.

Git snippet requests carry the full request ID and a one-based finding
number. The CLI verifies the record identity and commit binding, rebuilds
the additions without replacement refs and checks the selected byte range
against the unique changed blob. Only an explicit reveal reads surrounding
lines for display. They never enter inspection. The host returns a compact
JWE encrypted to a fresh public key from the panel. This keeps plaintext
out of the RPC payload and review store. The host, client and local account
remain trusted. The key does not establish human presence.

Inspection leaves unused grants intact. The staged request ID predates
any combined approval and excludes its optional push destination. The
resulting push request ID includes the destination and endpoint fingerprint.
For a combined approval the commit gate consumes the reviewed request and
records an expected commit. Post-commit verifies the tree, parents and
branch before carrying approval forward to the resulting commit ID.
The next pre-commit clears an abandoned expectation. A push checks each
commit against its destination branch and a fingerprint of the push endpoint.
All matching grants are consumed together before the hook returns success.
The transport may still fail. No wall clock is involved. An unchanged
request may remain valid until consumed or explicitly revoked.

The local metadata store uses the worktree Git directory, a private directory
(0700), a file lock and atomic replacement of a 0600 JSON file. Invalid or
oversized records fail closed. The 768 KiB limit bounds the review store.
These controls do not establish human identity. See the [security backlog](backlog.md).

Use short decision records here for irreversible design choices. Use OpenSpec
for externally observable changes and exercise failure cases in tests.

### Codex trust in BB

Agent setup uses the host's optional `statusMessage` for display. The CLI
recognizes the same registration with or without a label and checks the
full command and execution options. Adding a name in place preserves the
position of other handlers. The agent decides if a change requires review.

The CLI checks registration on disk. A separate, user-initiated BB request
asks the selected host's Codex app-server for `hooks/list` in one canonical
directory. The server verifies the environment ID, host and path before
dispatch and again on return. Git polling never starts Codex.

The host runs the query from a neutral directory and bounds the process,
messages and response. It matches the project source file, event and exact
synchronous Guard command. Only the three event labels and their trust
and enabled states or fixed absence and ambiguity labels cross back to BB.
A failed query discards the snapshot. Commands, hashes, diagnostics and
other handlers stay on the host. The plugin keeps no persistent trust cache.

The local account and its installed binaries are trusted. A fresh query
describes that account's configuration. A running provider may have loaded
different settings. A snapshot cannot establish that an inspection occurred
or recover a tool result omitted from recorded history.

### BB exposure review

The report groups equal values within one thread and comparison generation.
Manual dismissals carry the report cursor so earlier active locations remain
active on replay. The adapter keeps all location decisions including
individual restores and one-time submission receipts. Only comparable
dismissals can hide later matches. No value allowlist is kept.

The live report retains all findings and inspection failures. Reports and
location decisions start in BB key-value storage. Each moves independently
to the plugin's SQLite database before exceeding BB's 256 KB per-value
limit. The SQLite row takes precedence and is written before the old entry
is deleted. These records grow with the thread. Loading and rendering a
full report costs more memory for long threads.

Before replacing the report on rescan, the server writes validated
coordinates to a separate SQLite history table. Inserts are
idempotent by source thread and occurrence UUID. A failed write keeps the
last saved report and marks it incomplete. History excludes values, text,
comparison tags and decisions. It grows with distinct locations and is
cleared along with the report and decisions on the source thread's deletion
event. Archiving a thread leaves its links intact.

New mentions include the UUID derived from the source thread, sequence,
category, event ID and both byte offsets. Older references without a UUID
resolve to the first archived range for their start position, falling back
to the live report. Coordinates lost before migration require rediscovery.
Only display and ordinary location references consult history. Counts,
grouping, dismissals and agent tools continue to use the live report.

Explain and Explain all create a hidden fork at the source tip.
After appending BB's built-in Side Chat tab with a revision check, the
client selects the new tab and waits up to one minute for its fork to
become idle. It sends a single plugin-attributed mention in start mode.
No composer draft is submitted or seeded. A failed tab update or selection
prevents the send. A send failure is surfaced without an automatic second send.
Only the mention is visible. The question and language guidance travel
as agent-only context. The inherited conversation can include prior
exposures. Remounting a composer neither reads history nor edits its draft.

A random single-use suffix distinguishes review mentions from ordinary
dragged references. In an existing fork BB dispatches the visible mention
before resolving it. Dispatch checks the fork, sender, resource, source
group and visible text. Edited messages and Send once cannot start a review.

BB may rerun dispatch when status changes or when a queued message is
claimed. Only an unchanged automatic mention from the same user-initiated
plugin request can renew the 30-second approval within the review lifetime.
A queued recheck must match a single claimed inline row in that fork.
The first recheck binds its row ID. Each pass rechecks the original group
snapshot and repeats inspection. The resolver receives only an item ID,
consumes the approval once and rechecks membership before returning instructions.
For ordinary mentions and single Explain reviews the instructions contain
a UUID for the masked context tool. Resolving a mention reads no event
and adds no raw match to BB's agent-only input. Older events may contain
values, including agent-only input from previous versions.

Ordinary mentions use a separate cache of up to 64 read-only grants for
30 minutes, keyed by receiving thread and occurrence UUID. Dispatch checks
the visible user resource, its label and range. It snapshots the live
group and remembers the latest request or rejection sequence. Before and
after reading source events, the tool requires exactly one new request
with that mention and the corresponding agent-only instruction. Any
intervening request or rejection invalidates the grant.
Selection checks and masking are shared with Side Chat. Listing and marking
require a distinct Side Chat review. Deleting either thread drops the grant.

The All secrets mention carries the source thread and list for navigation.
It resolves to instructions with no inspection exception. At dispatch the
server snapshots group membership. The server retains up to 64 pending
requests and 64 active reviews in memory for 30 minutes each. Deleting
either thread invalidates both kinds of review, including a request in
the middle of resolution. A group's UUIDv5 name combines the source
thread with the first occurrence key.
The UUID is independent of list order, suppression and comparison tags.
A new first occurrence produces a new UUID. Every lookup checks the full
ordered group against the snapshot, including after reviewer confirmation.

The native tools and `bb privacy` commands share list, context and proposal
handlers. They accept no source thread selector. CLI dispatch relies on the
BB thread context supplied by the local client within the trusted BB account.
The UUID is public metadata and conveys no authorization. Context reads up to
five occurrences per page. It uses the same event, size, field and UTF-8
checks as a reveal. Masking covers the entire event before cropping to
the excerpt so overlapping matches, suppressed neighbors and unquoted
repetitions of quoted credentials stay hidden.
It withholds context for private key markers and the first event of legacy
reports saved at the old 200 flag limit. New events preserve this warning
until a history scan rebuilds the report. Unrecognized sensitive text can
still occur in excerpts.
BB and the provider may retain these excerpts.

BB owns the composer and sent mention elements. The plugin attaches
a small eye button using a portal into a shadow root so the editor's
text and serialized mention HTML never include the revealed value.
It checks the source location on activation and discards the control when
the mention changes or disappears. This integration depends on BB's
mention markup. If BB removes the control, use Privacy → Context.

The assistant Markdown directive `::privacy-finding{id="UUID"}` uses the
message's thread and one finding UUID. The renderer resolves location
metadata over RPC and uses the same BB mention identity, icon and styles
as the composer and sent message. All three use the same eye button
and shadow root for temporary text. A reply links to the original occurrence
independently of later grouping decisions. After a reload the viewer
verifies the plugin fork and matches the occurrence UUID against the source
thread's report or history.
This read-only lookup cannot restore a tool session.
In an adopted session the eye displays an opaque reader reference.
Before adoption a reveal click revalidates the location
before the viewer reads the original event through its BB session. The
viewer renders just the match and clears it on blur, hide or timeout.
This operates within the trusted local BB account.

### BB plugin exceptions

BB derives attribution for each plain message from dispatch metadata or the
recorded request itself. It sends a versioned scope containing IDs and enum
values in `APG_BB_CONTEXT`. Text stays on stdin. The optional CLI response
annotates the existing scan with eligible Finding indexes. Only Rust sees
worker provenance, the effective model profile and unfiltered built-ins.
The scan Decision and exit code remain unchanged. BB checks indexes and
applies exceptions to surviving Finding objects after detector combination.
This preserves evidence used in confirmation modes. A different rule on the
same bytes cannot inherit a model prediction's eligibility.

Plugin attribution is a scope filter within the local account trust boundary.
A plugin update can reuse the same ID. The server reads personal exceptions
on each scoped check. Diagnostics are bounded, transient and independent
of recorded exposure reports.


## Encrypted Finding vault decisions

The vault application owns its key lifecycle and all mutations. BB can
present an action, supply an already inspected event or render an outcome.
It cannot approve a reader, access key files or use SQL against the vault.
A registered reader performs local private operations. Detection and
enforcement remain independent of recording and authorization.

| Decision | Selection criterion and alternative | Replacement boundary |
| --- | --- | --- |
| Per-account vault on the inspecting machine | Works offline without BB. Central replication would couple hooks to network availability and copy evidence across accounts. | Keep versioned operations separate from storage. Add an explicit replication protocol only after defining ownership and deletion across machines. |
| Separate metadata and evidence protection | The host needs counts, review and cleanup while readers are locked. One shared database password would also unlock values for background workers. | Replace metadata key storage independently of the recipient provider. A hosted credential service would require a headless availability policy. |
| Per-vault recipient enrollment | One enrollment covers history and new writes. Per-session keys would narrow grants at the cost of more confirmations. | Keep wrapping and local authorization behind a provider. Version envelopes before changing key scope or adding hardware. |
| Full rotation | A master retained by a former reader must become useless for the active database. Rewrapping alone cannot retire a copied master. | Keep generation publication transactional. An incremental scheme must pass the same crash, revocation and concurrent writer tests. |
| Explicit cleanup by first recording time | Avoid surprising automatic expiry and avoid extending retention on rescan. | Keep selection independent of deletion so a scheduled policy could use the same snapshot and scope checks. |

Beads apg-azw tracks delivery. See apg-ahe for session identity, independent
provider deletion and future cross-host reconciliation. See apg-xbt for
device authorization, recovery and revocation alternatives.

With capture enabled, the narrow exception to metadata-only history is a
validated matched value and bounded, field-local context encrypted at the
inspection boundary. Full events, additional file reads and plaintext
spooling are prohibited. The account can read operational metadata.
A separate reader key gates stored evidence. An attacker controlling
inspection can still observe new inputs. Current BB events and Git objects
have their own lifetime and access controls.

A [transaction interface](../src/vault/database.rs) isolates persistence
from [row and evidence protection](../src/vault/protection.rs). The default
adapter uses redb with application-encrypted rows. The executable adapter
exchanges opaque rows with a separate program, such as the SQLite example.
Named stores bind the backend, program path and protection on initialization.
Selecting another name never reads or rewrites the previous store.
Plaintext is an explicit choice on a separate store. It authenticates
rows without confidentiality and has no encrypted reader or BB operations.
The encrypted vault decisions above apply to the default protection mode.

The initial alternative, bundled SQLite, would add a C cross toolchain for
both Linux musl builds. Redb keeps those builds on Rust targets and rust-lld.
Carrying history to another engine would require a separate versioned
copy with counts, authentication and crash-recovery checks before cutover. The CLI wire protocol is independent
of redb. The choice and replacement criteria are tracked in apg-azw.

| Boundary | Decision and reason | Alternative and replacement conditions |
| --- | --- | --- |
| Reader transport | A fixed command over pinned SSH or a local pipe reuses host authentication. The remote allowlist excludes ingestion and cleanup. | A service could replace the transport after defining pairing, replay, availability and firewall policy. |
| File and experimental device providers | P-256 HPKE envelopes interoperate with CryptoKit. Local files work without Apple hardware. Private operations stay on the selected reader. | A separate hardware or OS provider can implement the same challenge and wrapping contract. Physical qualification is tracked in apg-cxk. Device-only rotation would require a resumable remote maintenance protocol with authenticated publication. |
| BB adoption | A per-thread marker blocks competing writers. Versioned pages, encrypted staging and one commit retain occurrence UUIDs. A high-water mark prevents rescan from silently refilling a cleared or paused gap. | Dual writes would complicate crash recovery and deletion. Replace snapshot transfer with incremental updates only after preserving ordered history, decisions, cleanup fencing and retry tests. |
| BB viewer | An opaque reference works without distributing a native bridge or sending evidence through the plugin. | A signed viewer bridge can replace manual handoff after authenticating the caller, binding the vault and selection and testing cancellation. |

The SDK reports a thread tip through the latest event. Adoption discards
the payload and uses only the sequence. A committed session remains with
the CLI while recording is disabled. See [the operating guide](vault.md)
for transfer, retirement, rollback and lost-key limitations.
