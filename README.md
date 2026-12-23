# AI Privacy Guard

Check prompts, tool results and Git changes for credentials on your machine.
One Rust CLI works with Codex, Claude Code and Git. The optional BB plugin
also points to possible exposures in recorded conversations.

**Experimental.** Detection is best effort. A clean result cannot prove that
a text is safe. If a real credential appeared in a conversation, revoke or
rotate it. Removing it from the next message cannot undo the exposure.

## Install

macOS or Linux, ARM64 or x86-64. Review [the installer](install.sh) before
running it. The CLI needs neither Node nor Docker for its built-in rules.

```sh
curl -fsSL https://raw.githubusercontent.com/SunnyDayDev/ai-privacy-guard/v0.1.0/install.sh | sh
```

The installer verifies SHA-256 against the [same GitHub release](https://github.com/SunnyDayDev/ai-privacy-guard/releases/tag/v0.1.0),
then replaces `~/.local/bin/privacy-guard`. These checks detect download
corruption. They rely on the integrity of the release account. Binaries
are not notarized. You can also [build from source](#build-and-test).

If `bb` is available the installer offers the optional plugin. Answering yes
allows full-trust plugin code to run. To skip the question set
`APG_INSTALL_BB=no` on the shell running the installer. No project hooks
are installed until you choose a folder.

```sh
export PATH="$HOME/.local/bin:$PATH"
# From the root of a trusted Git checkout
privacy-guard init
privacy-guard status
```

Pick individual integrations with `privacy-guard init git,codex` or
`privacy-guard init claude`. Inspect the changes. Restart existing agent
sessions and review trust in `/hooks`. Status checks files on disk.
Your agent determines which hooks actually execute.

Try a synthetic value. The expected exit code is 1 and the JSON contains
a category and byte positions. No matched text is returned.

```sh
printf '%s%s' 'password: ' 'synthetic-demo' | privacy-guard scan
```

## What gets checked

| Entry point | Behavior |
| --- | --- |
| `privacy-guard scan` | Read UTF-8 from stdin. Exit 0 for no findings, 1 for review or block, 2 for incomplete inspection. |
| Git pre-commit | Check whole changed blobs from the index. A hard finding stops the commit. Ambiguous values require a terminal review. |
| Git pre-push | Recheck changed blobs in outgoing commits, including intermediate commits. A new remote ref scans reachable history. |
| Codex and Claude Code | Check prompt text, tool input and returned results at three lifecycle events. |
| BB | Optionally check outgoing messages before provider dispatch and inspect saved events for possible exposures. |
| Mail clients | Use the separate [v1 scan and redact interface](docs/worker.md) and a local model. |

Built-in checks cover common provider key formats, private key headers,
embedded URL credentials, authorization headers and credential assignments.
The CLI accepts up to 512 KiB per text. Unsupported binary data, larger
blobs, submodules, unreadable content and required detector errors stop
that check. A hook event envelope can contain up to 4 MiB.

### Git and agent hooks

`init` registers Git hooks at the effective local hooks path and merges
entries in `.codex/hooks.json` and `.claude/settings.local.json`. Git setup
requires the repository root. The CLI can prepend a check to an executable
`#!/bin/sh` pre-commit. It leaves unfamiliar hooks, existing pre-push scripts
and external hooks directories alone. A conflict can leave other hooks
installed. Check each status and review tracked hook files before committing.

Use `git diff --cached --raw --no-abbrev` locally to match a reported blob
ID to its path. Review the indicated line in a trusted editor. For a false
positive type `REVIEWED` at the terminal prompt for that operation.
Noninteractive checks without a controlling terminal stop. The hooks do not
provide identity verification or protection against a process controlling
your terminal. Git client hooks can be bypassed. No remote enforcement,
commit message inspection or historic cleanup is included.

[Codex](https://learn.chatgpt.com/docs/hooks) can replace a supported tool
result with block feedback. [Claude Code](https://code.claude.com/docs/en/hooks)
requires a version supporting `updatedToolOutput` for Bash and MCP. For other
Claude tools the guard requests a stop. A running tool may already have
written files or telemetry. Client failures, unsupported tools, attachments,
startup context, other hooks and hosted processing can fall outside these checks.
Never rely on a hook to remove data from local history or a remote provider.

### BB

Tested with the BB 0.52 SDK (0.6.255). Install the CLI at
`~/.local/bin/privacy-guard` on the BB server and on each host used to
manage projects. You can add the plugin separately with Git on PATH.

```sh
bb plugin install git:https://github.com/SunnyDayDev/ai-privacy-guard.git@v0.1.0 --plugin ai-privacy-guard
```

1. Open **Privacy → Project hooks** in the thread side panel. Check the
   environment path, choose an integration and confirm. Only ready environments
   with a folder appear. Installation follows the environment to its host.
2. Open **Privacy → Review → Scan session history**. An alert below the
   thread title opens the panel. Select a flag to jump to the original event.
   Enable **Organize → Rows → Metadata** for sidebar counts.
3. Turn on automatic checks in the plugin settings when ready. This affects
   all projects on this BB server. Checks start off to avoid locking users
   out before the executable is installed.

Automatic mode rejects unscannable attachments and checks message text
before dispatch with a 1.2 second budget. BB's explicit **Send now** on a
queued message can skip dispatch hooks. Edited re-sends and compaction also
have coverage limits. A server-side hook cannot keep text off the BB server.
Use a trusted local server. **BB Secrets** can write credentials privately.
The guard checks visible data and does not reopen a destination file.

The audit checks recorded turn starts, completed items, errors and turn diffs.
It stores a cursor, categories and event sequence numbers for up to 200
recent flags per thread. An incomplete flag means the event could not be
inspected. The plugin cannot determine exactly what a provider saw.

## Optional detectors

Create `~/.config/ai-privacy-guard/config.toml` yourself. Set only the
detectors you want to require, using absolute paths to trusted local programs.

```toml
worker = "/absolute/path/to/ai-privacy-guard/bin/privacy-filter"
gitleaks = "/absolute/path/to/gitleaks"
```

The [Docker worker](docs/worker.md) adds local CPU classification to both
Git and context checks. [Gitleaks](https://github.com/gitleaks/gitleaks)
adds a second Git check via stdin, tested with 8.30.1. Configured detectors
must succeed. No input is sent to a cloud model. A slow worker can exceed
interactive deadlines. Start with synthetic input and expect false positives,
particularly in code, fixtures and lockfiles.

## Build and test

Use current stable Rust, Python 3.11+, Node 24+ and npm. BB is required
for the plugin build. The regular tests use synthetic inputs without Docker.

```sh
cargo build --locked --release
mkdir -p "$HOME/.local/bin"
install -m 755 target/release/privacy-guard "$HOME/.local/bin/privacy-guard"
npm ci --ignore-scripts
npm --prefix integrations/bb ci --ignore-scripts
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
npm run spec:check
npm test
npm --prefix integrations/bb run typecheck
bb plugin build integrations/bb
bb plugin install ./integrations/bb
```

The final command installs a development copy in place. Keep the checkout.
Choose either this installation or the managed Git installation.

## Remove

Disable the BB plugin and remove it in BB. Remove only the Privacy Guard
entries from agent settings and the marked guard lines in Git hooks.
Remove a generated hook entirely only if it contains no other logic.
Verify with `privacy-guard status` before removing the CLI. Stop the
optional worker with `docker compose -f engine/compose.yaml down`.

[Architecture](docs/architecture.md) · [Behavior](openspec/specs/privacy-gates/spec.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Apache 2.0](LICENSE)
