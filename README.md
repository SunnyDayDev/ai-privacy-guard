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
curl -fsSL https://raw.githubusercontent.com/SunnyDayDev/ai-privacy-guard/v0.3.0/install.sh | sh
```

The installer verifies SHA-256 against the [same GitHub release](https://github.com/SunnyDayDev/ai-privacy-guard/releases/tag/v0.3.0),
then replaces `~/.local/bin/privacy-guard`. These checks detect download
corruption. They rely on the integrity of the release account. Binaries
are not notarized. You can also [build from source](#build-and-test).

If `bb` is available the installer offers the matching plugin. Answering yes
allows full-trust plugin code to run. The installer does not install model
weights, Docker or Gitleaks. To skip the question set
`APG_INSTALL_BB=no` on the shell running the installer. No project hooks
are installed until you choose a folder.

```sh
export PATH="$HOME/.local/bin:$PATH"
privacy-guard --version  # privacy-guard 0.3.0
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
`#!/bin/sh` pre-commit or pre-push. Both push checks receive the same Git
ref records. The existing push script runs in a subshell after the guard
passes. The CLI leaves unfamiliar hooks and external hooks directories
alone. A conflict can leave other hooks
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
bb plugin install git:https://github.com/SunnyDayDev/ai-privacy-guard.git@v0.3.0 --plugin ai-privacy-guard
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

When enabled, the plugin checks message text before dispatch. The interactive
budgets are 1.2 seconds for rules or CLI defaults and 2 seconds for a separate
model check. Attachments pass through unchecked, including attachment-only sends.
Review files and images yourself before attaching them. A credential in the
caption or a failed required text inspection still stops dispatch.
BB's explicit **Send now** on a
queued message can skip dispatch hooks. Edited re-sends and compaction also
have coverage limits. A server-side hook cannot keep text off the BB server.
Use a trusted local server. **BB Secrets** can write credentials privately.
The guard checks visible data and does not reopen a destination file.

The audit checks recorded turn starts, completed items, errors and turn diffs.
It stores a cursor and up to 200 recent matches per thread with categories,
event identifiers, source labels and positions. Lines refer to individual
text fields within the recorded event. Open **Details** for a possible field
name and **Reveal for 10s** to see a single match. This reads the original
event in your BB session. Values stay out of plugin storage and RPC.
Re-scan older reports once for locations. A missing event or a match spanning
fields may prevent display. An incomplete flag means inspection failed.
The plugin cannot determine exactly what a provider saw.

#### Detector settings

Open AI Privacy Guard settings in BB. **Before sending** and **Recorded
events** have independent policies and model failure settings. They apply
server-wide. Git, agent hooks and mail keep their own configuration.
For model modes, first [set up the local worker](docs/worker.md) and check
that `printf 'hello' | privacy-guard scan --detector model` exits successfully
on the BB server. Keep **CLI defaults** or **Rules only** for a binary-only setup.

| Policy | What counts as a finding |
|---|---|
| CLI defaults | The configured `privacy-guard scan`, including any required worker |
| Rules only | Built-in rules |
| Model only | Local classifier predictions for credentials |
| Model + strong rules | All model detections plus private key headers, provider tokens, authorization headers and URL credentials |
| Rules → model | Run the model on rule hits and keep overlapping matches |
| Model → rules | Start with the model and require rule confirmation |
| Rules + model | Accept a finding from either detector |
| Off | Skip automatic inspection at this boundary |

Both confirmation modes keep strong rules by default. Turn off **Keep strong
rule matches** to require agreement even for those patterns. A classifier
miss can let real credentials pass. Use the same CLI build as the plugin.
`scan --detector rules` isolates the built-in rules. `scan --detector model`
uses the configured `worker` or `~/.local/bin/privacy-filter` with the context
profile. Only model predictions count. Repeated worker rules do not serve
as independent confirmation.

Model failure defaults to stopping dispatch or marking inspection incomplete.
**Use rules if the model fails** accepts rules-only coverage and shows degraded
coverage in Review. Required rule failures still stop the check.
A slow check can delay other sends.
Background model checks share capacity with Git and mail.

To override a false positive, choose **Not a secret · send once** beside
the send button. This allows the current interactive submission through
this BB plugin only. Other hooks and queued retries still check independently.
The plugin matches the exact text of a recorded user field for two minutes
in memory. A restart, a split message or rewritten text can require manual
dismissal. No credential allowlist is kept.

In **Privacy → Review**, choose **Not a secret** for one finding or **Dismiss
all** for the current list. Hidden findings stay in **Suppressed** without
alerts or counts. **Restore** reverses the decision. Up to 1,000 dismissal
keys per thread survive rescans of the same findings. New locations or
changed categories are reviewed independently.

## Optional detectors

Create `~/.config/ai-privacy-guard/config.toml` yourself. Set only the
detectors you want to require, using absolute paths to trusted local programs.

```toml
worker = "/absolute/path/to/ai-privacy-guard/bin/privacy-filter"
gitleaks = "/absolute/path/to/gitleaks"
```

The [Docker worker](docs/worker.md) adds local CPU classification to both
Git and context checks. Use `git_worker` in place of `worker` to keep model
checks exclusive to Git and run built-in rules on interactive input. If
both are set, Git uses `git_worker`. [Gitleaks](https://github.com/gitleaks/gitleaks)
adds a second Git check via stdin, tested with 8.30.1. Configured detectors
must succeed. No input is sent to a cloud model. A slow worker can exceed
interactive deadlines. Start with synthetic input and expect false positives,
particularly in code, fixtures and lockfiles.

## Optional persistent model connection

Use the CLI and [local client](docs/worker.md) from the same checkout.
If you use BB, update the plugin with the CLI so the Projects view accepts
the new status field. Start the Docker model first. By default, each model
check opens its own connection.

```sh
privacy-guard daemon start
privacy-guard status
printf 'hello' | privacy-guard scan --detector model
privacy-guard daemon status
privacy-guard daemon stop
```

`daemon start` keeps one connection open for this user. The CLI, agent
hooks and BB share it when they use the same model client. Starting the
daemon leaves detector choices unchanged. `daemon kill` is an alias for
`daemon stop`. Both close the bridge and leave the model container running.

Enable startup on demand from the CLI. This writes `daemon = true` to
`~/.config/ai-privacy-guard/config.toml`, creating the file if needed.

```sh
privacy-guard daemon enable
privacy-guard daemon status
```

The next matching CLI model request starts it, including after a stop.
Run `privacy-guard daemon disable` to turn off automatic startup. Use
`privacy-guard daemon stop` as well to close an existing connection.
Rules-only checks and status queries never start it. Both status commands
report `autostart` separately (`null` if configuration cannot be read).
The `daemon`
field is `running`, `stopped`, `disconnected` (the next request attempts to
reconnect) or `unavailable` (the local socket is unsafe or unresponsive).
See [connection limits and recovery](docs/worker.md#persistent-connection).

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
Run `privacy-guard daemon disable`, then `privacy-guard daemon stop`.
Verify with `privacy-guard status`
before removing the CLI. Stop the
optional worker with `docker compose -f engine/compose.yaml down`.

[Architecture](docs/architecture.md) · [Behavior](openspec/specs/privacy-gates/spec.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Apache 2.0](LICENSE)
