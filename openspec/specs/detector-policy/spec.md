# Detector policy Specification

## Purpose

Select detector profiles and apply scoped exceptions without weakening independent checks.

## Requirements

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

### Requirement: Keep Git detector outcomes distinct

Git inspection MUST retain the origin of weak signals when applying policy.

#### Scenario: Apply weak policy to a worker rule

- **WHEN** a worker rule identifies TOKEN via entropy or key_value, or OTP via code, code_alpha or reverse
- **THEN** report permits the weak Finding with a diagnostic, review requires authorization and block prohibits it
- **AND** a model prediction with the same category does not inherit weak status
- **AND** an independent block takes precedence over review or report

#### Scenario: Interpret the configured Gitleaks response

- **WHEN** Gitleaks receives additions on stdin
- **THEN** exit 0 adds no Finding, the configured detection exit 42 blocks the operation and any other exit makes inspection incomplete
- **AND** allowlists require a supported 8.x version starting at 8.25 and unsupported versions stop inspection
- **AND** policy inspection reports counts without disclosing custom expressions
