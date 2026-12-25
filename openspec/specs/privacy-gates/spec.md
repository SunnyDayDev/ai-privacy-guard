# Privacy gates Specification

## Purpose

Screen text locally, identify possible exposures and preserve developer control.

## Requirements

### Requirement: Inspect before forwarding

Enabled integrations MUST reject unapproved credentials and incomplete required scans.

#### Scenario: An outbound prompt contains a credential

- **WHEN** BB or an agent hook inspects a credential in outgoing text
- **THEN** it rejects the prompt with a safe explanation
- **AND** the explanation contains no original value

#### Scenario: Distinguish an assignment from a signed link

- **WHEN** a worker reports an otherwise actionable `SECURE_URL` span consisting of an ordinary assignment such as `token=CHANGE_ME` or the prefix `token=`
- **THEN** the CLI reports a `credential` finding at the original byte range with the same decision
- **AND** this classification grants no assignment or model exceptions
- **AND** signed links and sensitive parameters immediately following a query or fragment delimiter keep the `signed_url` category
- **AND** ordinary links without a sensitive marker remain outside agent findings

#### Scenario: An outgoing message includes an attachment

- **WHEN** a BB message contains an attachment without text or with clean text
- **THEN** the guard allows dispatch without reading the attachment
- **AND** if text is present, findings or incomplete text inspection still block dispatch

#### Scenario: A required detector fails

- **WHEN** a configured worker times out or returns incomplete coverage
- **THEN** automatic forwarding and automatic commit stop

#### Scenario: Safe credential use

- **WHEN** a secret tool stores a value and only returns destination metadata
- **THEN** the guard does not open the file or flag the destination alone

### Requirement: Separate exposure from prevention

BB MUST identify possible exposures by thread and event without duplicating sensitive text.

#### Scenario: A tool emits a key

- **WHEN** a recorded tool result contains a key
- **THEN** the session indicates a possible exposure
- **AND** a side panel links to the event without storing its contents

#### Scenario: Distinguish multiple findings in one event

- **WHEN** a reviewer opens the details of a finding
- **THEN** the panel shows the source and line with a masked snippet
- **AND** an explicit reveal uses the original event to show the likely field name and selected context temporarily
- **AND** no match text is stored in the report, notification, log or plugin RPC
- **AND** an unavailable or mismatched event cannot reveal a value

#### Scenario: Compare occurrences in the thread review

- **WHEN** a group appears in Active or Suppressed
- **THEN** it starts with the earliest retained occurrence and Show all lists the rest chronologically with separators
- **AND** only the code area expands, with compact event links and visibility controls, one heading and one set of group actions
- **AND** expanding or receiving another occurrence does not read or reveal its text
- **AND** a reviewer can reveal one snippet or all listed snippets in the expanded group for ten seconds
- **AND** each numbered snippet highlights the selected occurrence on its full line with up to two lines above and below within the same field
- **AND** hiding, leaving the tab, loss of focus or expiry clears revealed text and late replies cannot restore it
- **AND** the surrounding text stays out of plugin storage and RPC

#### Scenario: Recognize built-in formats while reviewing an exposure

- **WHEN** a finding matches one or more built-in presets, even if they are disabled
- **THEN** BB shows the matching preset names once per group in Active and Suppressed without requiring a reveal
- **AND** recognition uses the same range, assignment quotes and contextual markers as ignore matching
- **AND** labels contain only built-in names and change neither the decision nor the mention
- **AND** older reports and inspection failures need no labels

#### Scenario: Drag a finding into a BB draft

- **WHEN** a reviewer drags an active or suppressed finding, even during temporary reveal
- **THEN** the composer highlights the drop target and inserts a compact BB mention showing the category and event number inline with the question
- **AND** the drag, draft and resolved agent context contain no match text, field name, event excerpt or comparison tag
- **AND** cancellation leaves the draft unchanged and dropping never submits it
- **AND** inspection failures offer no secret actions

#### Scenario: Follow a finding mention

- **WHEN** a reviewer clicks the label of a finding mention in a draft or sent message
- **THEN** Privacy opens in the source thread and selects Active or Suppressed without changing group expansion
- **AND** the panel scrolls to the matching occurrence or its collapsed group and briefly highlights it without opening or revealing the original event
- **AND** a collapsed group identifies the linked occurrence during the highlight
- **AND** a mention outside the current report identifies a historical match or shows an unavailable notice without selecting a different finding

#### Scenario: Review every finding in a long thread

- **WHEN** a thread accumulates more than 200 findings, even within one event or beyond the size of one BB key-value entry
- **THEN** the current report keeps every occurrence and inspection failure across updates, reloads and history scans
- **AND** counts, Active, Suppressed, group actions and Explain all cover the full selection
- **AND** masked usage can page through every occurrence of a group
- **AND** the report and location decisions contain no matched values or excerpts

#### Scenario: Upgrade a potentially truncated report

- **WHEN** a report saved by the previous version reached its 200 flag limit
- **THEN** BB offers a history scan to recover earlier findings and withholds masked usage for the potentially partial first event even after new events arrive
- **AND** a history scan rebuilds the report from available events and restores normal masking checks

#### Scenario: Preserve chat links across rescans

- **WHEN** a rescan replaces a thread report
- **THEN** the plugin retains the occurrence UUID, category, event sequence and validated location in the source thread's history
- **AND** draft, sent and reply mentions can still resolve the original occurrence after a plugin reload, including links issued before history storage was enabled
- **AND** the history contains no event text, matched values, comparison tags or decisions
- **AND** historical occurrences alone never affect counts, dismissals, agent tools or the current review list
- **AND** only a local reveal reads the original event, and a missing event or a changed identity or invalid range cannot reveal a substitute
- **AND** a legacy mention keeps its original archived range if a later match starts at the same byte and ends elsewhere
- **AND** a failed history write leaves the previous report available and marks inspection incomplete
- **AND** deleting the source thread removes its history, report and decisions without changing other threads

#### Scenario: Reveal a finding from a mention

- **WHEN** a finding mention appears in the composer, a sent message or an agent explanation
- **THEN** the mention includes a small eye control
- **AND** activating the eye reveals only the current match in place for up to ten seconds without navigating or sending a message
- **AND** the draft, sent text and copied mention retain only the original reference during reveal
- **AND** no event is read before activation or for stale references
- **AND** hiding, losing focus or removing the mention discards the reveal and any late result

#### Scenario: Start an explanation in Side Chat

- **WHEN** a reviewer chooses Explain or Explain all
- **THEN** BB opens a hidden Side Chat fork at the current conversation tip with inherited history and immediately requests the explanation once
- **AND** only the clickable finding or All secrets mention appears in the sent message
- **AND** the agent-only instruction asks for the analysis and for replies in the language of the user's most recent substantive message in the inherited conversation
- **AND** the plugin leaves both composers untouched even on remount, reads no matched value and never submits a draft or retries automatically
- **AND** only the original plugin-attributed message consisting of that single mention can start the review
- **AND** the client selects the new Side Chat before waiting for it to be idle and sending the mention
- **AND** a failure to attach or select the tab prevents submission and a failed startup or send shows a visible error

#### Scenario: BB rechecks a pending explanation

- **WHEN** BB repeats dispatch before resolving an automatic Explain or Explain all mention, including after a provisioning wait
- **THEN** the same plugin-attributed user mention in the same fork can pass inspection again with the original selection until the review expires
- **AND** a queued recheck requires a single claimed inline message containing only that original mention, with the same queue identity on later checks
- **AND** edits, additional messages, send-once overrides and substituted selections never qualify for this recheck
- **AND** resolution consumes the approval once and no subsequent recheck can reuse it

#### Scenario: End a review on deletion

- **WHEN** BB deletes the review fork or source thread
- **THEN** the plugin forgets its pending and active reviews and ordinary mention grants
- **AND** an in-flight lookup cannot restart the deleted review
- **AND** a deleted fork cannot resolve historical reply links

#### Scenario: Explain a single value

- **WHEN** a reviewer chooses Explain
- **THEN** BB sends a clickable finding mention linking to the first occurrence just like a dragged mention
- **AND** the agent-only question asks what the finding is, where it is used and whether it is a real secret, supplies a UUID and instructs the agent to request masked usage with privacy_finding_context or the equivalent BB command, without reading the event or including its value in agent-only input
- **AND** the visible message and mention contain no attached value or serialized records
- **AND** the scoped mention cannot start a second review or grant context to another thread
- **AND** dispatch checks the structured mention and the visible message before BB resolves the attachment
- **AND** only a successful inspection of the original request authorizes one resolution of the original selection, with no exception for the same value pasted beside the mention
- **AND** an invalid or expired review gives an instruction to reopen Explain distinct from detector failure

#### Scenario: Ask the agent to list the findings

- **WHEN** a reviewer submits Explain all for Active or Suppressed, even for one group
- **THEN** a single All secrets mention without an eye instructs the agent to call privacy_list_findings without attaching individual findings or values again
- **AND** the entire question passes ordinary inspection with no review exemption
- **AND** only that side chat can request its groups by UUID from the selected list, with categories, presets and locations but no original event text or values
- **AND** the agent cannot select another thread or include inspection failures
- **AND** changed or expired groups cannot resolve to substitute findings

#### Scenario: Identify a reviewed finding independently of list order

- **WHEN** a finding is listed again or the same history is rescanned
- **THEN** the UUID is stable for the same source thread and first occurrence regardless of list order or suppression
- **AND** the UUID contains no value fingerprint and grants no access outside the current selection
- **AND** tool calls, commands and reply directives use UUIDs, while numbers serve as display labels only
- **AND** changed membership invalidates the old review even when the first occurrence remains

#### Scenario: Open the reviewed list from All secrets

- **WHEN** a reviewer clicks All secrets in a draft or sent message
- **THEN** Privacy opens the current Active or Suppressed list in the original thread, matching the choice at review creation
- **AND** navigation requires no active review session and neither sends a message nor reveals a value

#### Scenario: Review without native agent tools

- **WHEN** the provider does not expose the review tools to the Side Chat
- **THEN** the plugin supplies the BB command to list the same UUIDs and metadata in that review
- **AND** the command accepts no thread selector or value and fails closed outside an active review
- **AND** proposing UUIDs through the command requires the same validation, reviewer confirmation and recheck as the native tool

#### Scenario: Ask for usage context by finding UUID

- **WHEN** an agent requests usage context for one group by UUID in its current review
- **THEN** the tool or BB command returns a bounded page of excerpts at the reviewed locations, keeping each excerpt within its original field
- **AND** the selected value and nearby recorded matches including suppressed ones are masked before returning context
- **AND** masking includes overlapping ranges across the selected match and unquoted repetitions of quoted credentials before clipping the excerpt
- **AND** masking uses the inspected UTF-8 bytes even when encoding replaced an unpaired surrogate in the original event
- **AND** missing, changed, unsafe or expired locations cannot return event text
- **AND** a list request without a finding UUID returns metadata alone

#### Scenario: Show a finding inside a side chat reply

- **WHEN** the explaining agent includes a finding UUID in its reply
- **THEN** the hidden finding uses the same BB mention style, icon, category and event number as in the draft and sent message
- **AND** opening the eye keeps the pill, icon and label in place and shows the value beside the eye inside the same pill
- **AND** copying the revealed mention still copies only the reference
- **AND** the mention is built from scoped review metadata and never contains the value
- **AND** the reviewer can reveal the match in place for ten seconds without opening the panel or reading surrounding lines into the chat
- **AND** a reply can still display and locally reveal its exact original occurrence after the group changes, the review expires or the plugin reloads
- **AND** display recovery requires the original Privacy Guard fork and a matching UUID in the source report or its history and never renews agent access
- **AND** only explicit reveal reads the event, and invalid or missing locations show no value
- **AND** hiding, loss of focus or expiry clears the value including late results
- **AND** ordinary dragged mentions use the same masked context tool without authorizing a dismissal

#### Scenario: Resolve false positives after explanation

- **WHEN** the explaining agent proposes finding UUIDs from its active selection as false positives
- **THEN** the reviewer can confirm the proposed groups in the side chat
- **AND** only still-current selected occurrences move to Suppressed under the usual repeat policy
- **AND** cancellation, unrelated threads, expired reviews, invalid UUIDs and changed selections cannot dismiss findings

#### Scenario: Discuss a finding without counting another exposure

- **WHEN** a finding mention is sent
- **THEN** the agent receives a UUID and instructions to request masked usage through the same tool or command as Explain
- **AND** the mention resolves from report metadata alone and a stale or invalid reference cannot resolve
- **AND** dispatch and history inspection see `[SECRET]` in place of the finding label
- **AND** the reference itself increases neither unique nor repeat counts, including after a rescan
- **AND** other text, including an actual credential next to the reference, remains subject to inspection at its original byte positions

#### Scenario: Request masked context from an ordinary mention

- **WHEN** a user sends a structured finding mention in an ordinary chat
- **THEN** only the receiving thread can request masked excerpts for that selected group after the turn is recorded
- **AND** multiple mentions can refer to distinct source threads or occurrences in the same message
- **AND** the grant requires a new user turn recorded after dispatch inspection with that mention and resolved instruction and no later request or rejection, expires after 30 minutes or plugin reload and fails if the group changes or leaves the live report
- **AND** a rejected attempt cannot authorize a later identical request without a fresh inspection
- **AND** a typed label, a UUID alone, a rejected draft, another sender or a display-only history lookup grants no access
- **AND** ordinary mentions do not grant list or dismissal access or override context access from a valid Side Chat review

#### Scenario: Review repeated exposures in one thread

- **WHEN** the same matched value appears three times and another value appears once
- **THEN** the header reports two unique values and two repeats
- **AND** the panel groups the three occurrences with a count and keeps each event link, detail and dismissal available
- **AND** multiple detectors flagging the same value at the same position count as one occurrence
- **AND** suppressed occurrences are grouped separately and excluded from alerts
- **AND** inspection failures remain separate alerts and never count as secrets
- **AND** grouping discloses neither values nor reusable value fingerprints through plugin RPC

#### Scenario: An expanded group receives another occurrence

- **WHEN** a live report adds a match to an expanded group
- **THEN** the panel keeps the group expanded and updates its count and individual actions
- **AND** other groups keep their expansion state even when groups move or a rescan removes the oldest match

#### Scenario: Compare matches from separate inspection sessions

- **WHEN** a report contains older matches without comparison tags or matches from different plugin runs
- **THEN** the panel offers a history scan and avoids claiming an exact unique count
- **AND** the scan preserves dismissals for matching finding locations

### Requirement: Tune noisy findings and detector profiles

The CLI MUST combine personal defaults with explicitly trusted project settings.

#### Scenario: Apply a fallback when no preset list is specified

- **WHEN** neither personal policy nor an active project policy defines `ignore.presets`
- **THEN** eligible findings use `git_short_hash`, `git_ref`, `checksum`, `docker_digest`, `env_ref_extended`, `ci_ref`, `env_ref`, `redacted`, `unix_permissions` and `git_hash`
- **AND** custom regexes, unrelated settings and untrusted project lists leave the fallback in place
- **AND** paths, UUIDs, ULIDs, unmarked short hashes, templates and placeholders stay outside this fallback
- **AND** Git policy reports the active fallback names and binds them to review identity

#### Scenario: Use explicit preset lists instead of the fallback

- **WHEN** either active policy specifies `ignore.presets`, including an empty array
- **THEN** the guard combines only the explicit lists for preset exceptions
- **AND** an empty project list keeps explicit personal exceptions and takes effect under the usual trust rules
- **AND** independent detector profiles, built-in exclusions, mandatory blocks and failure handling still apply

#### Scenario: Ignore a known format

- **WHEN** a reviewable assignment, weak heuristic or model secret matches an enabled preset or Rust regex in full
- **THEN** only that finding is removed, with one pair of assignment quotes excluded from matching
- **AND** overlapping blocks, stronger worker rules, signed links, Gitleaks and inspection failures survive
- **AND** unknown presets and invalid or excessive expressions fail inspection without echoing policy values

#### Scenario: Filter findings made entirely of invisible characters

- **WHEN** a validated model secret spans only Unicode whitespace, default-ignorable code points or the blank braille character
- **THEN** the standard, contextual and code profiles omit that prediction and strict retains it
- **AND** the `invisible_chars` preset labels remaining matches and allows explicit exceptions for reviewable assignments and non-blocking weak rules
- **AND** any character outside this set prevents a match and the guard never removes characters from a mixed value
- **AND** invalid ranges still fail inspection and neighboring findings retain their byte positions

#### Scenario: Recognize placeholder names

- **WHEN** a finding is `CHANGE_ME` or a name beginning with `YOUR_` or `REPLACE_` followed by one or more uppercase ASCII words separated by single underscores
- **THEN** the guard labels it `placeholder` and also recognizes the prefixed names enclosed in one pair of angle brackets
- **AND** empty words, unpaired brackets, digits, mixed case and extra text do not match
- **AND** ignoring these values requires explicit opt-in and never removes an authorization block or signed URL finding

#### Scenario: Recognize Unix file permissions

- **WHEN** a finding consists of an `ls -l` file type and nine valid permission characters, optionally followed by one `@`
- **THEN** the guard labels it `unix_permissions` and ignores eligible findings only when the preset is enabled
- **AND** setuid, setgid and sticky flags match only in their respective execute positions
- **AND** malformed modes and modes with extra text do not match

#### Scenario: Recognize common file paths

- **WHEN** the complete finding is a simple path under a supported temporary, home or system directory such as `/private/tmp/`, `/Users/demo/`, `/users/demo/` or `/home/demo/`
- **THEN** both `simple_file_path` and `full_file_path` recognize it without accessing the filesystem
- **AND** existing `file_path` settings select only `simple_file_path`
- **AND** a finding that includes a URL, query string, empty username or parent traversal does not match
- **AND** ignoring eligible path findings requires explicit opt-in

#### Scenario: Recognize a path in a shell assignment

- **WHEN** a finding includes a supported path with an optional ASCII shell variable name and `=` before it or a single `;` after it
- **THEN** the same path presets apply to the entire finding for labeling and opt-in ignoring
- **AND** a path containing spaces in a shell assignment must have matching quotes
- **AND** invalid variable names, additional assignments, commands and trailing credentials in the finding prevent a match
- **AND** the reported range stays unchanged and other presets still see the original value

#### Scenario: Recognize one file argument

- **WHEN** a finding consists of one short or long option and a single supported path, as in `-x /tmp/demo` or `--full=/tmp/demo`
- **THEN** the same path labels and opt-in exceptions apply as for the path alone
- **AND** a short name is one ASCII letter and a long name starts with an ASCII letter followed by up to 63 ASCII letters, digits, underscores or hyphens
- **AND** either form requires an equals sign or one or more spaces or tabs before the path
- **AND** spaces inside the path require matching quotes around the path argument
- **AND** another argument, assignment, command or trailing credential in the finding prevents a match
- **AND** the original finding range and independent credential detections are preserved

#### Scenario: Recognize directories with spaces and explicit path roots

- **WHEN** a finding covers a supported Unix path, a Windows drive path or an explicit current-directory path beginning with `./` or `.\`
- **THEN** only `full_file_path` adds Windows and current-directory paths and accepts single spaces inside one directory name followed by a separator
- **AND** mixed separators, parent traversal and spaces in a final filename remain ineligible

#### Scenario: Evaluate path findings independently of their surroundings

- **WHEN** a detector flags just the path following a digest in checksum output or before other text
- **THEN** both labeling and opt-in ignoring use only the reported value, even if the detector stopped at a space
- **AND** a finding spanning both the path and an extra trailing word stays visible
- **AND** a separate credential finding on the same line keeps its own decision

#### Scenario: Audit BB metadata

- **WHEN** the model flags the top-level provider thread UUID or the exact short blob ID in a Privacy Guard diagnostic
- **THEN** default inspection omits that finding while preserving offsets and inspecting the same values elsewhere
- **AND** ignoring arbitrary UUIDs requires opt-in

#### Scenario: Distinguish references from arbitrary identifiers

- **WHEN** a short lowercase hexadecimal identifier follows a Git commit, blob or checkout marker, or a digest follows a matching checksum label
- **THEN** the contextual preset can ignore the exact identifier without exempting bare short strings, assignments or mixed-case hashes
- **AND** Git hash presets accept only ASCII `[0-9a-f]`, with 40 or 64 digits for full hashes and 7–12 for marked short hashes
- **AND** default preset matching ignores full lowercase Git hashes even without a marker, unless a stronger rule or strict model policy applies
- **AND** with an explicitly empty preset list, contextual model mode recognizes marked references and leaves bare UUIDs and full hashes visible
- **AND** code mode additionally recognizes UUIDs and full lowercase Git hashes

#### Scenario: Extend Gitleaks and select rules

- **WHEN** personal or trusted shared policy defines custom Gitleaks rules or allowlists
- **THEN** Gitleaks extends its built-in rules and evaluates allowlist expressions against whole secrets, optionally scoped to specific rule IDs
- **AND** project rules and allowlists append to personal entries while an explicit project enable list replaces the personal rule selection
- **AND** the active selection applies only to Gitleaks and leaves independent checks intact
- **AND** untrusted changes cannot affect the active rules and approval identity binds the effective configuration
- **AND** malformed policy, unknown requested IDs, unsupported allowlist versions and detector errors stop inspection without disclosing patterns or findings

#### Scenario: Select detector profiles

- **WHEN** a user configures model and Gitleaks profiles globally or in a trusted project
- **THEN** each selected project profile overrides its personal default independently and ignore lists combine
- **AND** model code mode recognizes common identifiers, strict mode retains model predictions and blocks them in Git
- **AND** Gitleaks strict and deep modes disregard inline exceptions and deep mode increases decoding depth
- **AND** detector installation, executable paths and required coverage remain personal

#### Scenario: Apply a shared policy to interactive checks

- **WHEN** scanning in a Git worktree or checking a BB message or history in a ready local project
- **THEN** the CLI uses the trusted index policy or explicitly selected worktree policy
- **AND** an edited untrusted snapshot cannot introduce exceptions or replace personal detector profiles
- **AND** BB uses personal defaults without an available local project

### Requirement: Review staged content

Git MUST inspect only added and replaced lines from the index or outgoing
commits. New content remains subject to hard prohibitions.

#### Scenario: Existing content

- **WHEN** a file contains an unchanged credential or is renamed without edits
- **THEN** the unchanged text is never submitted to any detector
- **AND** deletions and mode changes alone require no content review
- **AND** moving a file into a restricted path is still blocked

#### Scenario: Outgoing history

- **WHEN** a push introduces commits
- **THEN** each commit is checked for additions relative to its parents, including intermediate additions later removed
- **AND** a new branch excludes history already tracked for the destination remote when known
- **AND** merge resolutions are inspected only for lines introduced relative to all parents

#### Scenario: Weak Git signals

- **WHEN** only a broad worker heuristic flags an addition
- **THEN** the default is review
- **AND** the user can choose report, review or block globally or for an individual project
- **AND** repository files cannot silently relax the personal policy, suppress stronger findings or override incomplete inspections

#### Scenario: Share a Git policy with the team

- **WHEN** a repository tracks a regular `.ai-privacy-guard.toml` at its root
- **THEN** by default pre-commit reads the policy in the index and pre-push reads the policy in each outgoing commit
- **AND** unstaged changes have no effect
- **AND** only Git weak-signal policy, ignore rules, detector profiles and declarative Gitleaks rules are allowed
- **AND** a stricter setting applies immediately
- **AND** a less strict setting requires explicit local trust in that exact policy blob
- **AND** invalid, oversized or non-regular policy entries stop inspection without disclosing their contents

#### Scenario: Explicit worktree policy

- **WHEN** the user's global or per-project Git configuration selects the worktree
- **THEN** both Git checks use the current on-disk policy, including temporary edits
- **AND** only personal configuration can select this mode
- **AND** the scanned content still comes from immutable Git objects
- **AND** invalid files and symlinks stop inspection

#### Scenario: Review and trust a shared policy

- **WHEN** the developer queries the staged policy
- **THEN** the CLI shows the personal, shared and effective settings and the blob ID
- **AND** trust for a different blob ID is refused
- **AND** local trust is revocable and is not included in the repository tree

#### Scenario: Index differs from disk

- **WHEN** the developer removes a staged secret only in the working tree
- **THEN** the staged secret still stops the commit

#### Scenario: Ambiguous finding

- **WHEN** interactive review is unavailable
- **THEN** an unapproved finding stops the commit and produces a local review request

#### Scenario: Review outside the initiating client

- **WHEN** a terminal, GUI or agent encounters an ambiguous Git finding
- **THEN** the CLI and BB can list and approve or reject the same local request
- **AND** a retry repeats inspection and consumes approval only for matching content, policy, findings and operation
- **AND** hard blocks and incomplete scans cannot be approved
- **AND** no input text or remote URL is stored

#### Scenario: A client restores its temporary index

- **WHEN** a client restores the index after a blocked commit
- **THEN** the recorded tree can still be approved while the tree exists and the branch and parents match
- **AND** listing requests is read-only and approval never stages files
- **AND** a different tree cannot use the approval
- **AND** the CLI accepts a unique request ID prefix of at least 12 hexadecimal characters

#### Scenario: Review in the active BB environment

- **WHEN** a visible thread's worktree has a pending Git request
- **THEN** its Git alert opens the dedicated Privacy · Git tab with the current path, requests and access to project hooks
- **AND** exposure alerts and finding mentions open Privacy · Context with the thread report and access to submissions
- **AND** neither tab mixes Git requests with the exposure list
- **AND** a failed approval preserves the request for retry
- **AND** other environments with the same project name cannot receive the decision

#### Scenario: Follow a chat header alert

- **WHEN** a reviewer clicks a Git or exposure alert in the chat header
- **THEN** the Git alert brings current requests into view even from Project hooks
- **AND** the exposure alert selects Review and Active even from Submissions or Suppressed
- **AND** navigation never reveals a snippet or changes a decision

#### Scenario: Inspect a pending or approved Git finding

- **WHEN** a reviewer explicitly requests a snippet by request ID and finding number
- **THEN** the CLI uses the recorded tree or outgoing commit to locate the exact UTF-8 match, path and up to two adjacent lines on each side, even after a temporary index disappears
- **AND** Review opens a separate closable tab listing every finding with numbered lines and highlighted matches
- **AND** no snippet or path is persisted in tab parameters
- **AND** listings, stored reviews, logs and plugin RPC contain no plaintext snippet and viewing never changes approval
- **AND** unavailable, ambiguous, stale or invalid locations fail without showing substitute text

#### Scenario: Control visibility while reviewing multiple Git findings

- **WHEN** a reviewer opens or restores a Git review
- **THEN** every snippet starts hidden, with a blurred placeholder for the full text including surrounding lines
- **AND** each eye toggles only its own snippet without a timer or changing the cell size or list position
- **AND** the fixed header keeps the title, approval, shared line wrapping and visibility controls accessible as the findings scroll
- **AND** the shared visibility button distinguishes none, some and all shown
- **AND** if any snippets are visible, Hide all hides them without requesting the others
- **AND** Show all is available only when all snippets are hidden
- **AND** hiding, leaving the tab or losing focus clears revealed text and late replies cannot restore it

#### Scenario: Approve inside the Git review tab

- **WHEN** a reviewer allows a pending commit or push in its review tab
- **THEN** the decision uses the same worktree and request as the Git inbox and closes only that review tab on success
- **AND** a commit can include a single push to an explicitly entered destination when the required hooks are installed
- **AND** a failed approval keeps the tab open for retry and never runs Git on the reviewer's behalf

#### Scenario: Revisit an unused Git approval

- **WHEN** a commit, combined commit and push, or push approval is still listed
- **THEN** Review remains available with the same hidden findings and the approved destination when applicable
- **AND** opening and revealing a finding does not modify or consume the approval
- **AND** the reviewer can revoke the approval from the tab without approving it again
- **AND** a consumed or revoked approval no longer provides access to its snippet

#### Scenario: Commit and one push

- **WHEN** the reviewer also names the push destination and branch
- **THEN** post-commit verifies the tree, parents and branch before binding approval to the actual commit ID
- **AND** only that commit at that destination can reuse approval once, without a time limit
- **AND** other commits, changed findings and other destinations still require review
- **AND** approvals are revocable and isolated per worktree

### Requirement: Independent integrations

Setup MUST be idempotent and preserve unrelated hooks.

#### Scenario: Repeat installation

- **WHEN** a user initializes the same project twice
- **THEN** only one managed entry per event runs
- **AND** unrelated hook entries survive
- **AND** newly installed handlers follow existing handlers so their trust positions are preserved

#### Scenario: Old managed push hook

- **WHEN** a managed push hook lacks destination metadata
- **THEN** status identifies the hook as outdated without rewriting it
- **AND** BB offers an explicit update before a combined approval can be used
- **AND** the update preserves the existing chained hook

#### Scenario: An existing shell pre-push reads the ref updates

- **WHEN** a managed check accepts the push
- **THEN** the existing executable POSIX shell hook receives the original arguments and the full Git ref stream exactly once
- **AND** a failure of either check stops the push

### Requirement: Scope expensive detectors

A Git-only worker MUST apply to staged and outgoing additions without affecting interactive scans.

#### Scenario: Git inference unavailable

- **WHEN** only the Git worker is configured and it cannot be reached
- **THEN** Git inspection is incomplete
- **AND** a clean prompt can still pass built-in checks

### Requirement: Select BB detectors independently

BB MUST allow separate policies and failure handling for dispatch and audit without changing Git, mail or agent hooks.

#### Scenario: Confirm a rule with the local model

- **WHEN** a reviewable rule fires in rules-first confirmation mode
- **THEN** only an overlapping model prediction confirms that finding
- **AND** a complete negative prediction clears it even if the worker repeats the rule
- **AND** the strong rule setting preserves mandatory blocks unless explicitly overridden

#### Scenario: Optional model fails

- **WHEN** model inspection fails with rules fallback selected
- **THEN** built-in rules decide and degraded coverage is visible
- **AND** with strict failure handling the send stops or the event is marked incomplete

#### Scenario: Check every message with the model and strong rules

- **WHEN** a BB surface uses model screening with strong rules
- **THEN** the model checks even text without rule hits
- **AND** a model miss clears reviewable matches but never clears strong rules
- **AND** a model-only match remains visible

### Requirement: Review BB false positives

The user MUST be able to override a single inspected submission and suppress or restore a recorded finding.

#### Scenario: User explicitly sends a benign example

- **WHEN** the user submits a draft through this plugin's one-time send action
- **THEN** the BB guard permits this submission only and suppresses matching user input when recorded
- **AND** the same text in a tool result or a later ordinary send has no exemption
- **AND** an incomplete required inspection cannot be overridden

#### Scenario: Keep one-time sends separate from automatic reviews

- **WHEN** a reviewer sends an ordinary finding mention with a one-time override
- **THEN** the normal inspection and one-time send rules apply
- **AND** the override cannot authorize a scoped Explain or Explain all request or dismiss the source finding

#### Scenario: Dismiss a recorded finding

- **WHEN** the user marks a finding as not secret
- **THEN** it remains in Suppressed across scans and contributes no badge or header alert
- **AND** restoring it returns it to the active list

#### Scenario: Dismiss or restore a group of repeated findings

- **WHEN** a reviewer acts on a collapsed group of repeated findings
- **THEN** the button shows the number of occurrences and changes only those in that group in the selected tab
- **AND** expanding the code keeps the group action with individual dismissal or restoration available through a compact menu

#### Scenario: Repeat a dismissed value

- **WHEN** a new occurrence matches a value marked as not secret in the same thread
- **THEN** it joins Suppressed without an alert while a matching dismissal remains in the report
- **AND** existing active occurrences and individual restores stay active across history scans
- **AND** restoring the last matching dismissal returns future occurrences to normal review
- **AND** one-time submissions, failed inspections and findings without comparable values cannot suppress repeats
- **AND** dispatch checks and other threads remain independent

### Requirement: Optional persistent model connection

The CLI MUST support a per-user daemon without making a running daemon a
prerequisite for one-shot checks. Model policy and the v1 response contract
MUST be identical across transports.

#### Scenario: Explicit lifecycle

- **WHEN** the user starts the daemon twice
- **THEN** only one local connection to the isolated container is kept
- **AND** status reports its live state without starting it
- **AND** stopping or killing it releases the connection without stopping the model

#### Scenario: Opt-in on demand

- **WHEN** automatic startup is configured and a model request arrives
- **THEN** concurrent callers share the same daemon
- **AND** rules-only checks never start a daemon

#### Scenario: Configure autostart from the CLI

- **WHEN** the user enables or disables on-demand startup
- **THEN** the CLI persists the setting without changing the running state
- **AND** status reports the setting separately from the live daemon state
- **AND** existing settings and comments are preserved
- **AND** invalid configuration is never overwritten

#### Scenario: Isolated and bounded transport

- **WHEN** an interactive request and a Git request wait behind a running inspection
- **THEN** the interactive request has priority
- **AND** only the matching worker uses the private local socket
- **AND** a failed transaction never becomes a clean response
- **AND** every new connection verifies Docker isolation before receiving input

### Requirement: Select a worker transport

Personal worker and Git-only worker tables MUST select exactly one
local program or isolated container. The host MUST treat all remaining
fields as opaque options.

#### Scenario: Call an executable directly

- **WHEN** a personal worker table specifies an absolute program path
- **THEN** the CLI sends a v1 request with options on stdin and checks the response without using Docker, a shell or the daemon
- **AND** missing targets, ambiguous selection, relative paths and failed programs are errors
- **AND** both transports bind their options and target to Git approvals

#### Scenario: Pass typed options to an independent worker

- **WHEN** the user supplies a container with arbitrary bounded JSON-compatible options
- **THEN** the one-shot and persistent transports deliver those options as a v1 object
- **AND** the container name selects only the isolated local target and is omitted from the worker payload
- **AND** text and options stay out of process arguments
- **AND** a missing or different options confirmation, unknown target or failed inspection cannot yield a clean result

#### Scenario: Bind inspection to configuration

- **WHEN** the effective container or any option changes
- **THEN** an earlier Git approval cannot authorize the new configuration
- **AND** a shared policy cannot change these settings
- **AND** existing executable-path configurations preserve the original wire format and approval identity

### Requirement: Isolate model inference

The reference worker MUST support both an in-process adapter and an
independent model service using a versioned local Unix socket protocol.

#### Scenario: Switch models without changing the worker

- **WHEN** the model option changes between two inspections
- **THEN** the next request uses only the selected adapter and can reuse the same worker stream
- **AND** the model returns predictions without applying shared rules or masking
- **AND** the worker validates model identity, options and UTF-8 byte ranges before combining predictions with independent rules
- **AND** the containers communicate without a network or mounted Docker daemon socket

#### Scenario: Model failure

- **WHEN** the selected model is unavailable, has an invalid name, rejects a setting or returns an invalid response
- **THEN** inspection fails visibly without substituting a model or returning rule-only results

#### Scenario: Select a model decoder

- **WHEN** OpenAI receives no decoder option
- **THEN** it preserves legacy argmax grouping and direct mail requests retain their default behavior
- **AND** explicit Viterbi uses legal BIOES paths with adjacent boundaries and balanced, precise or sensitive presets
- **AND** Kordon defaults to balanced Viterbi and accepts only Viterbi for context and Git

### Requirement: Recognize explicit credential disclosures

Built-in inspection MUST identify the value in unambiguous authentication
contexts even when the local model misses it.

#### Scenario: Describe access in conversation

- **WHEN** a Russian or English message provides an assigned Wi-Fi password, an access key, a quoted password phrase or a value explicitly designated as a password or signing secret
- **THEN** the rules request review and cover the value including interior spaces in a quoted phrase
- **AND** a request to change a password without supplying it does not match these rules
- **AND** the worker masks the supplied Wi-Fi password even when Russian prepositions separate it from the label

#### Scenario: Detect authentication codes

- **WHEN** a four to eight digit code, optionally split into groups, precedes or follows a verification, sign-in or one-time code marker
- **THEN** built-in rules mark the code for review
- **AND** an HTTP status or error code alone does not match

#### Scenario: Recognize explicit session and client credentials

- **WHEN** a session cookie assignment, curl user and password pair, credential option or Wi-Fi QR payload contains a value
- **THEN** built-in rules request review of the value
- **AND** unrelated cookie preferences and environment references remain outside these new findings
- **AND** a password in URL user info still blocks even with an empty username

#### Scenario: Preserve weak evidence in sensitive mode

- **WHEN** a complete candidate span has weak evidence distributed across several tokens
- **THEN** sensitive decoding discourages background tokens as well as rewarding span entry
- **AND** balanced and legacy decoding are unchanged

### Requirement: Improve coverage in bilingual messages

Inspection MUST recognize supplied authentication values in short Russian
and English messages while keeping lookalike metadata and syntax distinct.

#### Scenario: An authentication value is separated from its label

- **WHEN** a user supplies a multiword passphrase in quotes or a mixed letter-and-digit value directly in a credential disclosure
- **THEN** a built-in review finding covers the complete supplied value, including spaces in quoted phrases
- **AND** an ordinary question about credentials without a value does not trigger the additional rules

#### Scenario: A user supplies verification codes

- **WHEN** a short numeric value is accompanied by a clear authentication, PIN or card verification marker in English or Russian
- **THEN** built-in rules review the value
- **AND** unrelated order numbers, postal codes, HTTP status codes and countdowns remain outside those rules

#### Scenario: A session or command carries credentials

- **WHEN** a session cookie, explicitly named secret option or supported client-specific password flag contains a credential
- **THEN** built-in rules review its value
- **AND** the same short flag on an unrelated executable does not suffice

#### Scenario: Discuss code and credential requirements

- **WHEN** the apparent scalar is a function parameter type, a call to a secret store or a statement that a password is required for a task
- **THEN** the assignment rule skips that syntax
- **AND** a literal assignment of the same word and independent detections still count

#### Scenario: Opt in to filtering technical model noise

- **WHEN** the technical model profile is selected and the complete prediction is a recognized metadata identifier, a labeled network name, a build reference or a reference to an environment variable
- **THEN** only an eligible model SECRET prediction may be removed
- **AND** credentials in assignments, mandatory blocks, other model categories and incomplete inspection remain independent
- **AND** standard and strict profiles keep their current model filtering behavior

#### Scenario: Preserve context around short and punctuated values

- **WHEN** a user supplies a dotted access token, a specifically named session cookie in structured data, a quoted unlock phrase, a shared key or an issued verification code
- **THEN** review covers the whole value, including internal token punctuation
- **AND** code examples that only name a login field or a password reset button do not trigger the additional rules

#### Scenario: Authentication language around codes and phrases

- **WHEN** a confirmation code, one-time password or card verification value is separated from its label by short explanatory text or supplied immediately before the label
- **THEN** built-in inspection reviews the numeric value in authentication context, without interpreting a generic status or build number as one
- **AND** lock and unlock phrases in quotes preserve interior whitespace
- **AND** longer mixed tokens supplied around a credential marker retain punctuation between their components

#### Scenario: Recognize references in code

- **WHEN** a credential assignment contains a complete single-argument environment lookup in a nested call
- **THEN** the assignment finding spans the lookup so that the configured reference preset can match it
- **AND** the same name followed by a fallback or concatenation does not qualify as a simple lookup
- **AND** the technical profile may filter a complete model prediction for an identified trace UUID or checksum with a plain artifact filename, without exempting bare short strings or a credential assigned next to them
- **AND** errors reporting a required password do not imply a password disclosure

#### Scenario: Review additional standalone provider formats

- **WHEN** a standalone token has a supported npm, GitLab or Google API key prefix and matching length and alphabet
- **THEN** it requires review without requiring a nearby assignment
- **AND** describing a prefix alone remains outside the rule

#### Scenario: Preserve authentication values across common interchange formats

- **WHEN** a secret is provided in a password XML element, a password-manager table, a named cookie record, an API header setter, an HTTP authorization token or an attached database client password option
- **THEN** built-in rules review the supplied value including a hexadecimal session credential
- **AND** an unrelated command or a table header without a row does not suffice

#### Scenario: Interpret a value in surrounding authentication context

- **WHEN** a user supplies a mixed password before or after a short description of the account, quotes an unlock phrase, or supplies a grouped login or recovery code
- **THEN** built-in inspection covers the complete value
- **AND** a description of a password requirement, typed parameter or single secret-store lookup is insufficient
- **AND** overlapping quoted and unquoted interpretations of the same assignment do not duplicate the same value

#### Scenario: Recognize masked and indirect scalar values

- **WHEN** the extended environment preset matches a PowerShell environment variable or an exact shell required-variable reference with a simple error marker, or the redacted preset matches a bullet mask or bracketed hidden marker
- **THEN** ignore only the matching eligible finding
- **AND** references with default values, concatenation and independent detections remain visible

#### Scenario: Reduce false alarms from structured technical output

- **WHEN** a model SECRET prediction represents a labeled SSID, an open-network QR record, a labeled device identifier, a non-sensitive metadata record, a recognized trace, a build artifact, a file path or a Git object and path
- **THEN** the technical profile may filter the prediction in a bounded context
- **AND** a supplied password or secret adjacent to that metadata, a protected provider format, or an unexpected field inside the prediction must still be inspected

#### Scenario: Preserve complete values and column alignment

- **WHEN** a recognized export header has a password column and multiple simple rows
- **THEN** inspect the corresponding field in every row of matching width without consuming other columns
- **AND** an additional conversational pattern must not produce a partial finding inside a complete assignment covered by its configured exception
- **AND** attaching a fallback or concatenating a value after a store lookup keeps it reviewable

#### Scenario: Review a disclosure in a short narrative

- **WHEN** a user describes an authentication value with intervening words, including wireless keys, quoted unlock instructions, recovery phrases and codes to log in
- **THEN** a short credential context plus a plausible value can trigger review in either language
- **AND** a nearby unrelated device name, UI label, status code or version is insufficient
- **AND** a literal passed to a credential setter or sshpass requires review

#### Scenario: Distinguish references and diagnostics from values

- **WHEN** code asserts a Python null identity or awaits an empty password prompt
- **THEN** the expression alone does not count as a supplied secret
- **AND** literal assignments and prompt arguments remain inspectable
- **AND** the opt-in placeholder preset can match a complete bracketed English or Russian password instruction
- **AND** the technical profile can remove a model prediction of a local connection URL without authentication or parameters, or a labeled job or boot UUID, but keeps credentials and signed URLs
