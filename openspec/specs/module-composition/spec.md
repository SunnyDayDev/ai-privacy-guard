# module-composition Specification

## Purpose

Let an owner switch compatible implementations for an invocation without rebuilding the guard.

## Requirements

### Requirement: Select an independent personal profile

A caller MUST be able to select a named personal configuration for one inspection or vault command without changing another caller's selection, the personal hook mode or the default configuration.

#### Scenario: Preserve the default installation

- **WHEN** no profile or module configuration has been selected
- **THEN** the CLI uses the existing personal settings, detectors and opt-in encrypted vault
- **AND** standalone commands continue to work without BB or any model

#### Scenario: Select a named profile for a request

- **WHEN** the owner uses the global --profile NAME option
- **THEN** the CLI reads the selected personal profiles/NAME directory, including its modules.toml and detector settings
- **AND** the same executable can use a different profile concurrently
- **AND** subsequent commands without the option retain their original selection

#### Scenario: Resolve one module selection

- **WHEN** a caller supplies a profile of 1 through 64 ASCII letters, digits, underscores or hyphens starting with a letter or digit
- **THEN** the CLI uses that profile's settings for this invocation only
- **AND** the optional modules.toml accepts at most 64 KiB of UTF-8 with integer version 1 by default and optional configuration, storage and inspection tables
- **AND** account controls and hook enforcement remain independent of profile selection
- **AND** an omitted storage table selects the account's existing encrypted vault, including in a named profile

#### Scenario: Reject invalid or unsupported selections

- **WHEN** the caller supplies more than one profile selection, the profile name is unsafe or missing on disk, its directory is a symlink, or its module configuration is malformed, oversized or requests an unknown module
- **THEN** the affected operation fails visibly without using another profile, exposing settings or mutating previous state
- **AND** a project cannot select executables, storage, protection or a personal profile

### Requirement: Replace personal configuration sources

The CLI MUST accept equivalent personal detector settings through interchangeable bounded providers and apply the same validation, project trust and Git review rules.

#### Scenario: Read equivalent configuration

- **WHEN** an owner explicitly selects JSON or an independent executable provider with the same settings as personal TOML
- **THEN** the effective detector selection, option types and inspection outcomes agree
- **AND** a changed selection or options cannot reuse an unrelated Git approval

#### Scenario: Provider is incompatible

- **WHEN** the selected provider fails, times out or supplies malformed, unsupported or excessive settings
- **THEN** inspection reports incomplete without substituting defaults or including inputs in diagnostics
- **AND** updates to read-only sources fail without overwriting another configuration

#### Scenario: Resolve one personal source

- **WHEN** the selected personal modules.toml omits `configuration` or sets `[configuration]` with only `provider = "toml"` or `provider = "json"`
- **THEN** inspection reads config.toml for omission or TOML and config.json for JSON in that same directory
- **AND** only an omitted source in the default profile permits a missing file and yields built-in defaults
- **AND** an empty TOML document or empty JSON object explicitly selects defaults, including in a named profile
- **AND** a missing required file, unknown provider, missing selector, extra key, non-regular file, final symlink, invalid UTF-8 or file over 262144 bytes fails inspection

#### Scenario: Require literal provider names

- **WHEN** the configuration provider selector in modules.toml is a table, array or another non-string value, even if it encodes a known provider name
- **THEN** inspection fails without consulting that provider or a default
- **AND** status reports unknown autostart and autostart changes fail without writing any settings

#### Scenario: Request Configuration API v1

- **WHEN** the owner selects only `provider = "program"` and an absolute executable `program` in the configuration section
- **THEN** the CLI runs it directly once for the inspection, without arguments or a shell, from / with only HOME and a system PATH
- **AND** stdin carries only the UTF-8 JSON object `{"version":1,"operation":"load"}` and EOF, without inspected data, repository metadata or the profile
- **AND** the CLI requires exit zero and one UTF-8 JSON object with only integer version 1 and a settings object on stdout, at most 262144 bytes including whitespace
- **AND** a relative or unavailable program, invalid response, nonzero exit or failure to finish including pipe closure within two seconds fails the request, discards diagnostics and permits a fresh attempt on the next invocation

#### Scenario: Reject unsupported provider calls

- **WHEN** a program receives a request over 1024 bytes or anything other than a single UTF-8 JSON object with exactly integer version 1 and operation load
- **THEN** it exits nonzero without returning settings or echoing the request
- **AND** duplicate fields, a boolean version, unknown operations, extra keys and trailing messages are invalid

#### Scenario: Validate one settings vocabulary

- **WHEN** JSON files or program responses supply personal settings
- **THEN** they accept the same daemon flag, worker and Git worker, Gitleaks path and rules, git defaults and project overrides, profiles and ignore lists as personal TOML
- **AND** unknown settings, malformed types, duplicate JSON keys, nulls, invalid targets, invalid expressions and unsupported presets or profiles fail before inspection
- **AND** worker tables select exactly one absolute program or valid container, preserving all other options as JSON with signed 64-bit integers, finite floats, strings, booleans, arrays and objects, up to eight levels and 16384 compact encoded bytes
- **AND** results still require matching worker options, valid versions, complete coverage and valid UTF-8 byte ranges before filtering or redaction
- **AND** every worker rule ID must consist of 1–64 ASCII letters, digits, dots, underscores or hyphens, including in evidence a detector profile would omit

#### Scenario: Preserve project authority and review identity

- **WHEN** any personal provider participates in a Git or interactive inspection
- **THEN** the regular project TOML policy remains limited to 16384 bytes and the existing shared keys and trust rules, even for trusted blobs and explicit worktree mode
- **AND** a project cannot select the source, set worker options or change executable paths
- **AND** a change to the personal profile, provider, provider program or effective Git detector settings requires fresh approval while the default personal TOML retains its original binding

#### Scenario: Update only writable detector settings

- **WHEN** the owner enables or disables daemon autostart
- **THEN** only valid selected TOML can be edited, preserving other settings and comments and respecting the same size limit, with creation allowed only for the implicit default
- **AND** JSON and program selections reject updates even if the requested flag already matches, without invoking the program or writing a file
- **AND** status shows the selected autostart flag, or null on configuration failure, independently of live daemon state
- **AND** an invalid detector source leaves personal hook mode unchanged and notify still reports incomplete inspection

### Requirement: Keep a single composition during inspection

A request MUST keep its selected providers through recording and MUST distinguish an incomplete check from a recording failure.

#### Scenario: Change selection during a request

- **WHEN** a module selection file changes during a successful inspection with recording enabled
- **THEN** the originally selected store receives only the final Findings
- **AND** the next invocation uses the updated selection without changing previous history
- **AND** a missing or incompatible selected store yields a recording warning while the original Decision stands

#### Scenario: Reject a failed provider before recording

- **WHEN** the selected model or strategy gives an incompatible reply during a required inspection
- **THEN** the CLI reports incomplete, writes no Findings and never retries against another provider
- **AND** a later valid invocation can succeed without rebuilding the CLI

#### Scenario: Preserve enforcement if a profile is unavailable

- **WHEN** a hook checks an event or Git inspects additions with an unavailable or malformed personal profile
- **THEN** the existing incomplete-inspection outcome follows the account's enforcement mode
- **AND** notification mode reports incomplete without blocking the operation or creating a review

### Requirement: Run an inspection outside the CLI

A caller MUST be able to run the same policy with supplied detection, strategy and recording functions without configuring a host.

#### Scenario: Validate a result and keep its Decision

- **WHEN** detection returns nonempty half-open UTF-8 byte ranges for an input free of NUL up to 512 KiB
- **THEN** inspection preserves their order, applies block before review before allow and permits separate recording of the final Findings
- **AND** no Findings means allow without a recording attempt
- **AND** failed detection, invalid input or an invalid range yields an incomplete inspection without a Decision
- **AND** failed recording cannot change a Decision

#### Scenario: Preserve strategy semantics across callers

- **WHEN** a caller supplies the same validated passes, detector policy, coverage and selected indexes
- **THEN** the application and CLI enforce the same detector order, fallback and constraints on required evidence
- **AND** an incompatible selection yields incomplete

### Requirement: Preserve worker selection and the interactive deadline

An inspection MUST use only its selected worker and MUST count transport negotiation against the interactive model pass budget.

#### Scenario: Different workers race to start the account daemon

- **WHEN** concurrent profiles with autostart enabled select different worker paths and one starts the daemon
- **THEN** a matching request uses the daemon and a caller told that the daemon is different invokes its own worker once before sending any inspection data to the daemon
- **AND** the same selection applies if the daemon was already running, without stopping or replacing it
- **AND** an explicit daemon start for a different worker fails and the winning daemon remains usable

#### Scenario: Refuse ambiguous daemon controls

- **WHEN** a CLI control reply is not a single UTF-8 object with exactly one state string, including a duplicate state or an array
- **THEN** reject it before sending a batch or invoking a one-shot worker
- **AND** a malformed status reply reports unavailable and a malformed stop acknowledgement fails

#### Scenario: Fail without replay

- **WHEN** the daemon handshake fails or a matching daemon fails after accepting input
- **THEN** the worker pass fails without submitting the batch again or invoking a substitute
- **AND** a later independent inspection can succeed

#### Scenario: Bound interactive model transport across startup and exchange

- **WHEN** an interactive strategy requests an isolated model pass
- **THEN** its two seconds cover daemon startup, connection and handshake, request writes, queueing and the complete response, including any one-shot invocation selected before submission
- **AND** partial progress or a change of transport cannot restart the budget
- **AND** on expiration a successful explicit rules fallback returns exit 0 with coverage `rules_fallback` within the 3.2-second BB budget when other steps are prompt
- **AND** with fallback stop the CLI exits 2 without a complete result, and a late reply cannot complete another inspection

#### Scenario: Preserve the regular model scan window

- **WHEN** a non-interactive model scan waits for a successful daemon startup
- **THEN** startup retains its five-second limit and the subsequent worker exchange retains its six-second budget
- **AND** Git worker exchanges retain their separate 170-second budget
