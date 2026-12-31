# Installation and hooks Specification

## Purpose

Install the CLI and register selected integrations without changing unrelated handlers.

## Requirements

### Requirement: Respect installation boundaries

Installation MUST keep BB optional and leave project hook activation to the user.

#### Scenario: Install a release binary

- **WHEN** the installer downloads a supported release
- **THEN** it checks the binary against the release checksum and runs its version check before replacing the installed CLI
- **AND** a missing or mismatched checksum stops installation before the binary runs
- **AND** installing the CLI enables no project hooks and installs the BB plugin only on explicit opt-in

#### Scenario: Select a compatible release

- **WHEN** the installer runs on macOS or Linux with ARM64 or x86-64
- **THEN** it selects the corresponding release and without overrides pins the CLI and optional plugin to the existing v0.5.0 tag
- **AND** an unsupported platform, failed download or unsuccessful version command stops replacement

#### Scenario: Select separate CLI and BB releases

- **WHEN** the owner sets APG_CLI_VERSION or APG_BB_VERSION to a bare SemVer up to 100 ASCII characters including optional prerelease and build identifiers
- **THEN** the selected component uses cli-vVERSION or bb-vVERSION respectively and an unselected component retains its default tag
- **AND** the installer checks each selected release's component.json against its own SHA256SUMS, identity and requested version
- **AND** it verifies the selected CLI reports the requested version and provides cli v1
- **AND** only an affirmative answer with BB present selects a plugin and checks its requirements against the CLI before replacing the CLI
- **AND** declining or lacking BB skips its version checks, downloads and installation
- **AND** an override needs a local Python 3 interpreter while the default installation does not

#### Scenario: Reject an incompatible selection

- **WHEN** a selected version is invalid, metadata is absent, invalid or incompatible, a checksum is ambiguous or wrong, or an explicitly selected CLI reports a different version
- **THEN** the installer fails visibly without replacing the CLI, invoking plugin installation or trying another release
- **AND** a separate BB release requires cli, vault and strategy generation 1, so it cannot use the legacy CLI which lacks strategy
- **AND** an owner can retry with a compatible selection or skip BB
- **AND** a checksum list over 64 KiB, manifest over 16 KiB or binary over 128 MiB fails before execution

#### Scenario: Plugin installation fails after CLI replacement

- **WHEN** the BB installation command fails after all release checks succeeded
- **THEN** installation reports failure and leaves the verified CLI installed

#### Scenario: Inspect or initialize selected hooks

- **WHEN** a user runs `status` or selects specific targets with `init`
- **THEN** status reports hook states without installing anything and initialization writes only selected targets
- **AND** init without a target selects Git, Codex and Claude
- **AND** a symlink in a selected agent configuration path causes a conflict without writing through the link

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
- **AND** a failure of either check stops the push in block mode and notify preserves the chained hook’s own result

### Requirement: Respond to agent lifecycle events

Codex and Claude hooks MUST return host-specific JSON for the requested
event. An empty object indicates a completed check with no Findings. Stop, deny and replacement responses apply only in block mode.

#### Scenario: Inspect the event payload

- **WHEN** the hook receives a matching UserPromptSubmit, PreToolUse or PostToolUse event
- **THEN** inspection uses the prompt, tool input or tool response respectively
- **AND** the hook command exits 0 and communicates the host action in JSON even when inspection fails
- **AND** for structured tool data with no initial hits, inspection also checks decoded string values
- **AND** a missing required field, mismatched event or invalid JSON produces an incomplete inspection response distinct from a clean result

#### Scenario: Stop a prompt or tool invocation

- **WHEN** the hook finds a credential or cannot complete inspection before submission or tool execution
- **THEN** a prompt receives a block decision and Claude also receives a request to suppress the original prompt
- **AND** a PreToolUse response denies permission without including the input

#### Scenario: Handle a tool result after execution

- **WHEN** PostToolUse detects a credential or cannot complete inspection
- **THEN** Codex receives a block decision
- **AND** Claude receives replacement output for Bash and MCP tools and a stop request for other tools
- **AND** these responses cannot undo an exposure that already occurred

#### Scenario: Inspect structured MCP output

- **WHEN** a PostToolUse event contains a structured response with an escaped credential
- **THEN** a detected credential blocks the Codex response and Claude receives replacement output for an MCP tool
- **AND** a clean response produces an empty JSON object
- **AND** absent or null output is an incomplete inspection even when the arguments are available

### Requirement: Report local registration and conflicts

The CLI MUST distinguish registration from execution, trust and live daemon state.

#### Scenario: Query an uninitialized directory

- **WHEN** status runs without any installer
- **THEN** it reports Codex, Claude, pre-commit, post-commit and pre-push registration separately from daemon state and autostart
- **AND** an invalid personal configuration makes autostart unknown
- **AND** status does not install hooks or start the daemon

#### Scenario: Preserve a conflicting integration

- **WHEN** initialization encounters malformed agent configuration or an incompatible existing Git hook
- **THEN** it reports a conflict without replacing that file and exits 2 for a selected conflict
- **AND** an unselected conflict alone does not fail installation of a different target

### Requirement: Identify agent checks by purpose

Project and global setup MUST provide a descriptive status message for each Guard handler in Codex and Claude.

#### Scenario: Install named checks

- **WHEN** a user initializes Codex or Claude
- **THEN** UserPromptSubmit, PreToolUse and PostToolUse show the respective status messages `Privacy Guard · Checking prompt`, `Privacy Guard · Checking tool input` and `Privacy Guard · Checking tool output` on hosts that display them
- **AND** the messages contain no inspected data

#### Scenario: Upgrade an existing registration

- **WHEN** a registered Guard handler has no status message
- **THEN** status reports it as installed without editing the configuration
- **AND** init adds the message in place, preserving the command, options, other handlers and their order
- **AND** repeated init leaves the registration unchanged and never grants trust

#### Scenario: Keep a custom name

- **WHEN** a user changes only the status message of a registered handler
- **THEN** status still reports it as installed and init preserves its name without adding a second handler
- **AND** copying that name onto an unrelated command does not register Guard

### Requirement: Capture Findings at agent boundaries

Enabled vault capture MUST observe the same delivered data as agent inspection without changing hook registration, mode or host action.

#### Scenario: Capture in notify or block mode

- **WHEN** a Codex or Claude prompt, pre-tool input or post-tool response yields several Findings
- **THEN** record each eligible Finding once for that inspection with its host, event kind and valid supplied session identity
- **AND** keep the normal first-category message, exit zero and preserve any denial, suppression, stop or replacement
- **AND** report an attempted prompt or tool input separately from a potential exposure in a returned result

#### Scenario: Preserve structured input boundaries

- **WHEN** structured data yields a match during initial inspection or the decoded string pass
- **THEN** capture only the validated match and bounded context from its own inspected field
- **AND** reject evidence spanning concatenated fields and never open a destination file or infer an omitted response
- **AND** a clean event still returns an empty object, while incomplete inspection remains distinct and contributes no invented Finding

#### Scenario: Keep a hook usable while locked

- **WHEN** a reader is locked or disconnected
- **THEN** background capture with a valid writer key requires no interaction or BB process
- **AND** a write failure adds a bounded storage warning to the Finding response without weakening a block or adding enforcement to notify mode

### Requirement: Distribute independent components

The CLI, BB plugin, worker with direct client, OpenAI and Kordon model services, installer and Apple reader MUST each support an independent SemVer, source package and release tag. Contract generations are independent of package versions and stored formats.

#### Scenario: Package one release locally

- **WHEN** a maintainer packages one component with its sources and declared dependencies
- **THEN** the result includes a source archive preserving its public paths, a versioned component manifest and SHA256SUMS under COMPONENT-vVERSION
- **AND** the installer includes the standalone script and requested CLI builds retain the platform-specific binary names
- **AND** the operation needs no sibling release, installed model or BB host and neither publishes nor tags anything
- **AND** packages exclude model weights, installed dependencies and private deployment settings
- **AND** local source packages have stable contents and ordering across unchanged builds on the same toolchain

#### Scenario: Fail an invalid build

- **WHEN** the component, version or target is invalid, required sources are missing, build fails or the output release already exists
- **THEN** packaging fails without replacing a prior release or presenting a partial release as complete

#### Scenario: Require every source individually

- **WHEN** even one required file is absent, a symlink or a non-regular file while neighboring modules remain available
- **THEN** packaging fails without producing a release directory, archive or checksums, including for a source-only build
- **AND** restoring the required file allows a retry with the same version
- **AND** unrelated local files cannot substitute for a missing file or enter the archive through a wildcard

### Requirement: Validate component contracts

A consumer MUST be able to check a local assembly by the provided, required and optional contract generations declared in component.json before relying on the selected components.

#### Scenario: Mix compatible releases

- **WHEN** a caller supplies 1 to 64 local manifests, each required contract has a matching provider and each supplied optional contract matches
- **THEN** compatibility succeeds even for different package versions and third-party component names
- **AND** the standalone CLI needs no optional worker, configuration, storage or selection provider
- **AND** a worker can use a separate model service providing model v1 and an Apple reader can use a CLI providing reader v1 independently of the BB vault contract
- **AND** several providers can offer the same generation

#### Scenario: Reject malformed or incompatible contracts

- **WHEN** a required contract is missing, a selected generation disagrees, a component identity is duplicated or the manifest count is outside the limit
- **THEN** compatibility reports failure without running a component
- **AND** a symlink or non-regular file, manifest over 16 KiB, invalid UTF-8 or JSON, unknown schema or fields, duplicate keys or a contract both required and optional cannot establish compatibility
- **AND** schema 1 accepts only a component ID and contract IDs matching `[a-z][a-z0-9-]{0,62}`, a bare SemVer up to 100 ASCII characters and integer generations from 1 to 65535
