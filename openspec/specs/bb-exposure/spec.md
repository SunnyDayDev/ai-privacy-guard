# BB exposure review Specification

## Purpose

Let reviewers locate, explain and dismiss possible exposures without duplicating sensitive text.

## Requirements

### Requirement: Separate exposure from prevention

BB MUST identify possible exposures by thread and event without copying evidence into BB state. Original-event reveal scenarios apply to unmigrated sessions. Migrated sessions MUST use protected reader access for every human reveal, including mentions and group actions.

#### Scenario: A tool emits a key

- **WHEN** a recorded tool result contains a key
- **THEN** the session indicates a possible exposure
- **AND** a side panel links to the event without storing its contents

#### Scenario: Distinguish multiple findings in one event

- **WHEN** a reviewer opens the details of a finding
- **THEN** the panel shows the source and line with a masked snippet
- **AND** before migration an explicit reveal uses the original event to show the likely field name and selected context temporarily
- **AND** no match text is stored in the report, notification, log or plugin RPC
- **AND** an unavailable or mismatched event cannot supply a value for original-event reveal

#### Scenario: Compare occurrences in the thread review

- **WHEN** a group appears in Active or Suppressed
- **THEN** it starts with the earliest retained occurrence and Show all lists the rest chronologically with separators
- **AND** only the code area expands, with compact event links and visibility controls, one heading and one set of group actions
- **AND** expanding or receiving another occurrence does not read or reveal its text
- **AND** a reviewer can reveal one snippet or all listed snippets in the expanded group for ten seconds
- **AND** before migration each numbered snippet highlights the selected occurrence on its full line with up to two lines above and below within the same field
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
- **AND** for unmigrated display only a local reveal reads the original event, and a missing event or a changed identity or invalid range cannot reveal a substitute
- **AND** a legacy mention keeps its original archived range if a later match starts at the same byte and ends elsewhere
- **AND** a failed history write leaves the previous report available and marks inspection incomplete
- **AND** deleting the source thread removes its history, report and decisions without changing other threads

#### Scenario: Reveal a finding from a mention

- **WHEN** a finding mention appears in the composer, a sent message or an agent explanation
- **THEN** the mention includes a small eye control
- **AND** before migration activating the eye reveals only the current match in place for up to ten seconds without navigating or sending a message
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
- **AND** before migration the reviewer can reveal the match in place for ten seconds without opening the panel or reading surrounding lines into the chat
- **AND** a reply can still display and locally reveal its exact original occurrence after the group changes, the review expires or the plugin reloads
- **AND** display recovery requires the original Privacy Guard fork and a matching UUID in the source report or its history and never renews agent access
- **AND** before migration only explicit display reveal reads the event for display, and invalid or missing locations show no value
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

### Requirement: Review BB false positives

The user MUST be able to override a single inspected submission in block mode and suppress or restore a recorded finding.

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

### Requirement: Inspect only the recorded event content

Audit MUST preserve the distinction between an observed field, an omitted
field and a failed inspection.

#### Scenario: A provider omits the MCP response

- **WHEN** a completed tool call contains arguments and status but no result
- **THEN** available text including arguments remains eligible for inspection
- **AND** the report cannot identify an exposure in an absent response or reconstruct that response on rescan
- **AND** a separate reported tool output with a Finding identifies the output field and its line

#### Scenario: Inspect different fields of a thread

- **WHEN** recorded turn starts, completed items, errors or turn diffs supply text
- **THEN** the report associates each located Finding with its original event, field and UTF-8 range
- **AND** common event IDs, image payload fields and top-level provider UUID metadata do not contribute their values
- **AND** attributed turn requests contribute their input text without duplicating the request envelope
- **AND** an oversized or failed inspection yields an incomplete entry while later events remain reviewable

### Requirement: Expose bounded review commands

BB MUST apply the same authorization and disclosure limits to native tools
and command-line review requests.

#### Scenario: Select an available tool

- **WHEN** a provider requests the plugin's tools
- **THEN** a Privacy review can list findings, request context and propose false positives
- **AND** other agents receive only the context tool subject to the original mention grant

#### Scenario: Run the BB command

- **WHEN** a caller requests help or invokes `bb privacy` without a command
- **THEN** it returns usage for findings, context and mark-not-secret with exit 0
- **AND** context requires a UUID and accepts one optional nonnegative decimal offset without leading zeros
- **AND** missing thread context, invalid arguments or refusal return exit 1 with a safe message and no underlying diagnostics

### Requirement: Transfer ownership of BB history

After explicit vault adoption, BB MUST use the server account's CLI as the sole durable authority for each migrated thread's report, review decisions and occurrence history.

#### Scenario: Import an existing thread

- **WHEN** the owner adopts a thread with existing small or large reports, decisions and historical links
- **THEN** preserve the authoritative copy, cursor, truncation warnings, inspection failures, grouping generation, one-time receipts, suppression and restore semantics, occurrence UUIDs and legacy references
- **AND** label imported coordinates metadata-only without inspecting old event contents or inventing evidence
- **AND** verify the transfer before retiring previous copies and resume failed removal without duplicate import
- **AND** a newly adopted empty thread starts at the current tip for automatic evidence capture

#### Scenario: Interrupt the transfer

- **WHEN** validation, transfer or verification fails before commitment
- **THEN** retain the prior state, indicate migration incomplete and allow retry without competing writers
- **AND** after commitment an unavailable or incompatible CLI cannot cause fallback to stale plugin state, a false empty report or unprotected display

#### Scenario: Audit or rescan an adopted thread

- **WHEN** recorded event inspection finishes detector combination, exceptions and location validation
- **THEN** submit only the surviving occurrences and their review metadata to the CLI, including suppressed occurrences
- **AND** a rescan preserves compatible identities, initial recording times and decisions and never silently adds evidence for historical gaps or cleared events
- **AND** a separately confirmed history capture can populate available older events while audit is enabled
- **AND** failure to persist a batch leaves the previous committed report available, shows incomplete storage and permits idempotent retry

### Requirement: Respect protected evidence in BB

Every adopted thread MUST separate human access to encrypted evidence from masked agent review and ordinary navigation.

#### Scenario: Open a protected eye

- **WHEN** a reviewer activates an eye on a row, expanded group, draft, sent mention or reply in an adopted session
- **THEN** request the exact authorized selection on the reader, with only the match for a mention and bounded context for a panel selection
- **AND** absence of the original event does not prevent an authorized reveal of retained evidence
- **AND** a metadata-only location, missing reader, cancellation, denial or stale identity shows no plaintext and never falls back to original-event display

#### Scenario: Request agent context

- **WHEN** an agent requests context, listing or dismissal by tool or BB command
- **THEN** retain existing review grants and masking limits without access to vault decryption or enrollment
- **AND** absent source events, incomplete neighboring coverage after cleanup and expired grants withhold context even if encrypted evidence exists

#### Scenario: Remove a source or a subset

- **WHEN** the source thread is deleted
- **THEN** remove only its BB session, including history, decisions, evidence and pending grants, and prevent late audit completion from recreating it
- **AND** if the vault is unavailable, retain a pending deletion without evidence, deny access through BB and retry when available
- **AND** archiving preserves the session and neither action deletes separately observed provider sessions
- **AND** partial vault cleanup invalidates removed references without redirecting them to surviving occurrences and recomputes remaining groups

### Requirement: Withhold context without all neighboring ranges

BB MUST keep the selected occurrence available for review without sharing surrounding content when the masking set is incomplete.

#### Scenario: A strategy or exception removed neighbors

- **WHEN** a strategy indicates withheld context or a scoped exception removes a Finding and another Finding remains on that event
- **THEN** retain only the surviving occurrences in the report and mark the event unavailable for masked usage
- **AND** adopted capture of new evidence includes the matched value with no surrounding text
- **AND** preserve this restriction on adoption and on updates to adopted reports, including when a page omits previous restrictions
- **AND** never use report updates to undo a restriction established by cleanup

### Requirement: Bind BB management to the adopted store

BB MUST verify the current encrypted vault against the thread owner before acting on that thread and keep ownership across changes of selection.

#### Scenario: Another store becomes active

- **WHEN** a thread belongs to vault A and the server selects encrypted vault B
- **THEN** reject adoption, backfill, cleanup preview and confirmation for the thread before acting, even with B's valid cleanup token
- **AND** keep the owner and both histories unchanged, without reverting to an event-based report
- **AND** a refresh after selecting A again can read the thread's original report
- **AND** a pending deletion stays bound to its original vault until that vault can accept it

#### Scenario: Select a plaintext store in BB

- **WHEN** the server selects a plaintext store, including one that has not been initialized
- **THEN** the vault panel explains that BB requires encrypted storage, offers refresh and shows no adoption, backfill, cleanup or reader actions
- **AND** no automatic fallback or transfer changes an adopted thread's ownership
