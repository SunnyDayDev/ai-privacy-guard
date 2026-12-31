# Independent component releases

A release has the tag name `COMPONENT-vVERSION`. The tag identifies one
package. The [manifest](../contracts/installation/README.md) records the
contract generations it offers and consumes.

| Component | Version authority | Provides | Requires | Optional dependencies |
| --- | --- | --- | --- | --- |
| `cli` | Cargo.toml and Cargo.lock | cli, strategy, vault, reader | none | configuration, selection, storage, worker |
| `bb` | integrations/bb/package.json and its lock | bb | cli, strategy, vault | none |
| `worker` | [worker.toml](../distribution/worker.toml) | worker | model | none |
| `model-openai` | [model-openai.toml](../distribution/model-openai.toml) | model | none | none |
| `model-kordon` | [model-kordon.toml](../distribution/model-kordon.toml) | model | none | none |
| `installer` | [installer.toml](../distribution/installer.toml) | installer | cli | bb |
| `apple-reader` | [apple-reader.toml](../distribution/apple-reader.toml) | apple-reader | reader | none |

Every contract in the table currently uses generation 1. `cli` covers the
existing public commands, including inspection, hook setup and Git review.
`strategy` is the CLI command BB calls. `selection` is the optional strategy
program invoked by the CLI. `configuration` and `storage` cover optional
personal settings and vault backend programs. `vault` is the BB vault
interface. `reader` is the separate encrypted reader challenge interface.
`worker` and `model` denote the batch and prediction protocols. The other
IDs identify the BB plugin, installer and Apple client surfaces.

Change one component's version at its authority. Keep its own lock in
sync. The CLI and BB start independent development at `0.6.0-dev.1`.
The other five packages start at `0.1.0`. These local identifiers have
no published releases. Use a patch for compatible fixes, minor for
additive changes and major for breaking changes to stable behavior. Give a
breaking contract its own new generation even if the package is pre-1.0.
Review strict decoders, defaults, errors, permissions and stored state.
Update only affected declarations in [distribution](../distribution/).
A tested installation may pin a combination independently.

## Stage one local release

Use Python 3.11+ on macOS or Linux. From a trusted source tree run
`bin/component-release COMPONENT OUTPUT`. For example, these commands
prepare the worker and one model from independent source lists.

```sh
bin/component-release worker target/components
bin/component-release model-openai target/components
python3 contracts/installation/check.py \
  target/components/worker-v*/component.json \
  target/components/model-openai-v*/component.json
```

Use one version per component in a check. A successful build prints the tag
name and creates `OUTPUT/TAG/` containing `TAG.tar.gz`, `component.json`
and `SHA256SUMS`. The installer also supplies `install.sh`. A CLI build
can include named binary assets in that directory. The packager stages
locally, never creates a Git tag, uploads, downloads weights or installs
software. A missing required file, symlink, invalid manifest or native
lock mismatch fails the operation. Existing release directories are
refused. Choose a fresh output directory for a retry. Use a stable checkout
and avoid concurrent writers to the same output. An interrupted build can
leave a temporary directory. Review its contents before cleanup.

Each package needs its [recipe](../distribution/), every file named in
`sources`, shared `LICENSE` and `THIRD_PARTY_NOTICES`, the packager and
`contracts/installation/check.py`. List each required file by its exact
relative path. Wildcards are rejected. Unlisted local files stay out of
the archive. Even a source-only build fails if one file is missing.
Restore it and retry with the same version.

When adding or moving a module, update its package's inventory and run
`python3 -m unittest discover -s tests -p test_distribution.py`. The
suite checks the source directories for omissions. It cannot verify
every runtime dependency. Build and test from the extracted archive
before distribution. Extract each package separately so shared files
from another release cannot overwrite its dependencies.

- **CLI** includes the Rust library, executable, category vocabulary,
  release builder and [application contract](../contracts/application/README.md).
  In the extracted tree run `cargo build --locked --release`,
  `cargo test --locked --doc` and `cargo test --locked --test application`.
  To stage binaries directly, add one `--target TRIPLE` per target to
  `bin/component-release cli target/components`. Supported triples combine
  `aarch64` or `x86_64` with `apple-darwin` or `unknown-linux-musl`.
  Install the desired Rust targets and use the Apple SDK for macOS.
  Cargo may fetch locked dependencies. Set `CARGO_NET_OFFLINE=true` when
  using a populated cache. Assets are `privacy-guard-TRIPLE`.
- **BB** includes the Git plugin index and `integrations/bb`. Run
  `npm --prefix integrations/bb ci --ignore-scripts` and
  `bb plugin build integrations/bb` in that archive using the engines in
  its package manifest. Only plugin compilation requires a BB host.
- **Worker** includes the Python host client at `bin/privacy-filter`
  and the service at `engine/worker.py`. Keep the extracted tree together.
  Run `docker build -f engine/Dockerfile engine` for the worker image or
  use the one-shot program. Configure a compatible model separately.
- **Model services** build separately with
  `docker build -f engine/Dockerfile.openai engine` or
  `docker build -f engine/Dockerfile.kordon engine` from their own archives.
  Container builds can fetch dependencies. Mount verified weights at
  runtime. [Worker setup](worker.md) covers the original combined Compose
  deployment, client, options and model-specific limits.
- **Apple reader** ships experimental source. Run
  `swift build --package-path integrations/apple` with the supported SDK
  and Swift package dependencies. The archive includes the iOS project
  description. Hardware, signing and deployment need separate verification.

## Select compatible CLI and BB versions

Review this checkout's standalone installer. Its no-override path preserves
the published `v0.5.0` CLI and optional Git plugin. It needs no Python.
The older installer downloaded from the original tag has no override
support. Only the new script understands these options.

| Setting | Meaning when present |
| --- | --- |
| `APG_CLI_VERSION` | Bare SemVer selecting `cli-vVERSION` |
| `APG_BB_VERSION` | Bare SemVer selecting `bb-vVERSION` only with BB present and affirmative consent |
| `APG_INSTALL_BB` | `y`, `Y` or `yes` consents. Unset, empty or `ask` prompts on a terminal. Other answers or no terminal skip the plugin. |

For a published pair, the selection would take this form. These versions
are illustrative and unavailable from this change.

```sh
APG_CLI_VERSION=1.2.3 APG_BB_VERSION=2.0.0-rc.1 APG_INSTALL_BB=yes sh install.sh
```

The installer validates explicit pins with local Python 3 before using
them. Each unselected version retains its legacy pin. An explicit BB
release requires cli, strategy and vault v1. Select both compatible
versions to use it. A CLI-only override can still install the legacy
plugin if the CLI offers cli and vault v1. Skipping BB ignores its pin.
Installation enables no hooks and starts no services.

For each selected component, the installer fetches the manifest and
checksums from that component's GitHub release. The CLI binary comes from
its own release. HTTPS, one matching SHA-256 per downloaded asset, the
manifest identity and version, CLI contract compatibility and successful
`--version` are checked before replacement. An explicit CLI must report
`privacy-guard VERSION`. Limits are 64 KiB for checksums, 16 KiB for a
manifest and 128 MiB for a binary. A failed validation leaves the existing
CLI in place. Correct the pins or skip BB and retry. There is no search
for another release. A BB command failure after CLI replacement leaves the
verified CLI installed and returns failure. Retry with a compatible pair.

The Git plugin still installs by its exact tag via BB. The release account
and Git tag are trusted. Checksums obtained from that account detect
corruption and cannot authenticate a compromised publisher or a moved
tag. Check that the release's Git tree matches its metadata and assets.
Review full-trust plugin code before consent. Verify the CLI selected on
each BB host. An older host can still lack `strategy` and produce an
incomplete inspection. Manifest checks do not verify device authorization,
migrate stored data or ensure a rollback can read newer state. Preserve
backups and follow [vault guidance](vault.md) before changing versions.

[Installer simulations](../tests/test_install.py), [isolated package checks](../tests/test_distribution.py)
and [manifest conformance](../tests/test_distribution_contract.py) use
disposable files and synthetic selections. Live releases, interactive
prompts, cross-platform binaries, images and physical devices still need
verification before distribution.
