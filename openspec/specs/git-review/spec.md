# Git review Specification

## Purpose

Inspect staged and outgoing additions and bind each approval to the reviewed operation.

## Requirements

### Requirement: Review staged content

In block mode, Git MUST inspect only added and replaced lines from the index or outgoing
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
- **AND** no input text or remote URL is stored in review state and only separately enabled vault capture can retain encrypted evidence from inspected additions

#### Scenario: A client restores its temporary index

- **WHEN** a client restores the index after a blocked commit
- **THEN** the recorded tree can still be approved while the tree exists and the branch and parents match
- **AND** listing requests is read-only and approval never stages files
- **AND** a different tree cannot use the approval
- **AND** the CLI accepts a unique request ID prefix of at least 12 hexadecimal characters

#### Scenario: Review in the active BB environment

- **WHEN** a visible thread's worktree has a pending Git request
- **THEN** its Git alert opens Privacy → Git with the current path, requests and access to project hooks
- **AND** exposure alerts and finding mentions open Privacy → Context with the thread report and access to submissions
- **AND** neither tab mixes Git requests with the exposure list
- **AND** a failed approval preserves the request for retry
- **AND** other environments with the same project name cannot receive the decision

#### Scenario: Follow a chat header alert

- **WHEN** a reviewer clicks a Git or exposure alert in the chat header
- **THEN** the Git alert brings current requests into view even from Project hooks
- **AND** the exposure alert selects Context and Active even from Submissions or Suppressed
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

### Requirement: Protect local review state

Git review commands MUST keep approvals scoped to the current worktree and
refuse unsafe or invalid stored decisions.

#### Scenario: Read a damaged or unsafe review store

- **WHEN** an existing review file is malformed, exceeds 768 KiB or grants group or other access
- **THEN** a review lookup fails without reporting an empty inbox or accepting an approval from that file

#### Scenario: Revoke or clear decisions

- **WHEN** the user rejects a listed request by its full ID
- **THEN** the CLI removes only that request or unused approval
- **AND** `git clear-reviews` clears all requests, unused approvals and pending post-commit transfers in that worktree
- **AND** neither command changes the index or authorizes a retry

### Requirement: Expose safe Git inspection and review commands

In block mode, the CLI MUST distinguish acceptance, a refused operation and incomplete
inspection, and reveal sensitive content only upon explicit selection.

#### Scenario: Inspect staged additions and outgoing updates

- **WHEN** a client invokes git without a subcommand or selects staged
- **THEN** both inspect the index and a clean check exits 0
- **AND** an added restricted path or a blocking Finding exits 1 without prompting for an override
- **AND** a new blob over 512 KiB, an invalid push update record or a required detector failure exits 2
- **AND** push ignores branch deletions and checks an introduced commit against each requested destination

#### Scenario: Distinguish restricted destinations

- **WHEN** the path contains a secrets or backups component, names a protected environment, private key, credentials or startup file, or has a protected key or certificate extension
- **THEN** adding that path or adding content there stops the operation, regardless of filename case
- **AND** .env.example and .env.template have no environment filename restriction but their additions still undergo inspection

#### Scenario: Respond in a terminal

- **WHEN** a reviewable operation reaches an interactive prompt
- **THEN** REVIEWED accepts that retry and REVIEWED PUSH with a valid destination can extend a commit to a single push
- **AND** an empty or unrecognized response grants nothing
- **AND** missing push endpoint metadata prevents a reusable local push approval and prompts a hook update

#### Scenario: List, approve and reject

- **WHEN** a client lists reviews or successfully edits one
- **THEN** the JSON array includes operation, revision, request ID, approval state, target and Finding coordinates without values or endpoint fingerprints
- **AND** approval refuses ambiguous or short prefixes, double approval and a second destination on a push request
- **AND** rejection requires the full ID and a missing store lists as an empty array

#### Scenario: Reveal an exact recorded excerpt

- **WHEN** the reviewer supplies a full listed ID and a valid one-based Finding number
- **THEN** the CLI returns the path, line, preceding text, matched value and following text without consuming a grant
- **AND** replacement refs and working tree edits cannot substitute content
- **AND** a restricted path, ambiguous blob, synthetic hunk gap, blob over 4 MiB or excerpt over 64 KiB prevents disclosure

### Requirement: Isolate Git capture from approval

Enabled vault capture MUST record Git Findings independently of the approval lifecycle in block and notify modes.

#### Scenario: Capture eligible additions

- **WHEN** staged or outgoing inspection produces Findings in an inspected unit
- **THEN** record the observed Findings once per unit within the Git invocation session using the stage, revision, blob and validated addition coordinates
- **AND** keep context within contiguous inspected additions and exclude unchanged lines, gaps, paths and remote endpoints
- **AND** a restricted path alone, post-commit transfer or reveal request creates no evidence and later uninspected additions are never inferred

#### Scenario: Fail or clear independently

- **WHEN** vault capture fails during Git inspection
- **THEN** show a safe storage warning while preserving the original exit status, review eligibility, chained input and approval consumption
- **AND** clearing the vault cannot approve, reject or revoke a Git request and `git clear-reviews` cannot remove vault history
- **AND** a historical Finding grants no access through Git reveal after an approval is consumed or revoked
