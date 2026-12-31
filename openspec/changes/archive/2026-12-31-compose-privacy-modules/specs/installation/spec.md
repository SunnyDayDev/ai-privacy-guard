## MODIFIED Requirements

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

## ADDED Requirements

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
