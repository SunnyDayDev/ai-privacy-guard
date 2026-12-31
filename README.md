# AI Privacy Guard

Check prompts, tool results and Git changes for credentials on your machine.
One Rust CLI works with Codex, Claude Code and Git. The optional BB plugin
also points to possible exposures in recorded conversations.

**Experimental.** Detection is best effort. A clean result cannot prove that
a text is safe. If a real credential appeared in a conversation, revoke or
rotate it. Removing it from the next message cannot undo the exposure.

**Working from source?** [Switch modules](docs/modules.md) to try a
different model, settings source, strategy or store with the same CLI.
See the [public contracts](contracts/README.md) for replacement providers
and [independent component versions](docs/releases.md) for packaging.
These changes are in development. The published v0.5.0 examples below
use the previous CLI and plugin.

## Install

macOS or Linux, ARM64 or x86-64. Review [the installer](install.sh) before
running it. The CLI needs neither Node nor Docker for its built-in rules.

```sh
curl -fsSL https://raw.githubusercontent.com/SunnyDayDev/ai-privacy-guard/v0.5.0/install.sh | sh
```

The installer verifies SHA-256 against the [same GitHub release](https://github.com/SunnyDayDev/ai-privacy-guard/releases/tag/v0.5.0),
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
privacy-guard --version  # privacy-guard 0.5.0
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

## Notification mode

**Notify allows operations to continue even when inspection finds a
credential or cannot complete.** A warning can arrive after disclosure.
The CLI defaults to block. Existing installations retain that behavior
until the local account selects notify.

```sh
privacy-guard mode notify
privacy-guard mode
# Optional user-level agent hooks across projects and worktrees
privacy-guard init --global codex,claude
privacy-guard status --global
```

The mode is stored separately in `~/.config/ai-privacy-guard/mode` so a
broken detector configuration can still produce an incomplete warning.
It affects Codex, Claude and Git checks using this CLI under this account.
Run `privacy-guard mode block` to restore enforcement. Direct scan and
redaction keep their original exit codes. Approval commands and other
hooks keep their own validation. A missing executable, host timeout or
invalid mode file can still interrupt a hook.

Global setup writes the selected handlers to `~/.codex/hooks.json` and
`~/.claude/settings.json`. Without explicit targets it selects both agents.
Avoid registering the same checks globally and per project. Review trust
in the agent after restarting. Global registration is separate from BB's
project status. Git hooks remain per repository.

Codex and Claude handlers use the prefix **Privacy Guard ·** followed by
**Checking prompt**, **Checking tool input** or **Checking tool output**.
To label existing handlers, repeat `init` with the original scope and
targets. This keeps custom names and handler order. Review the commands
in the agent if it requests trust again. Older CLIs may treat named hooks
as missing, so avoid running an older `init` over a newer installation.

For BB, choose **Outgoing messages → Notify only** in the plugin settings.
Enable automatic checks and choose the desired send and audit detectors.
BB checks ordinary sends in the background. The last dispatch warning or
inspection failure appears in **Privacy → Context**. A newer clean dispatch
clears that notice. Review authorization and masking still apply.
Use **Block on findings** for synchronous rejection. BB settings belong
to the server and are independent of each host's CLI mode.

## What gets checked

The prevention and approval examples below assume block mode. In notify
mode, agent hooks return warnings without replacing tool output. Git
continues without creating requests or consuming approvals. Synchronous
hooks still take time to inspect input.

| Entry point | Behavior |
| --- | --- |
| `privacy-guard scan` | Read UTF-8 from stdin. Exit 0 for no findings, 1 for review or block, 2 for incomplete inspection. |
| `privacy-guard redact` | Write [masked text](#mask-text) from stdin. Exit 0 on success or 2 on failure. |
| Git pre-commit | Check added and replaced lines in the index. A hard finding stops the commit. Ambiguous values require review. |
| Git pre-push | Check added and replaced lines in each outgoing commit, including intermediate commits. |
| Codex and Claude Code | Check prompt text, tool input and returned results at three lifecycle events. |
| BB | Optionally check outgoing messages before provider dispatch and inspect saved events for possible exposures. |
| Mail clients | Use the separate [v1 scan and redact interface](docs/worker.md) and a local model. |

Built-in checks cover common provider key formats, private key headers,
embedded URL credentials, authorization headers and credential assignments.
The CLI accepts up to 512 KiB per text. Unsupported binary data, larger
blobs, submodules, unreadable content and required detector errors stop
that check. A hook event envelope can contain up to 4 MiB.

### Mask text

Use `privacy-guard redact` (alias `mask`) with UTF-8 stdin. Build the CLI
from this checkout. For a configured worker, update the host client and
worker together and restart any running daemon.

```sh
printf 'Password: synthetic-demo\n' | privacy-guard redact
# Password: [PASSWORD]
```

The CLI writes only the resulting text, preserving line endings outside
matches. Check for exit 0 before using it. Invalid input, an incomplete
inspection or an unsupported worker profile produces exit 2 with no text
on stdout. Never fall back to forwarding the original.

The built-in rules mask credentials even without a model. A private key
header covers the entire key through its matching footer or end of input.
If you configure a personal `[worker]`, the CLI also uses its rules and
one selected model. The reference worker enables every available category
for this command. Kordon predicts generic secrets. OpenAI also recognizes
personal data and URLs. Shared rules can identify more specific types.
See the [common placeholder vocabulary](docs/worker.md#masking-vocabulary).

Review the result before sharing. Missed values can remain unchanged.
Broad matches can remove extra text, including whole URLs, assignment
names or the rest of a password line. Output may no longer be valid code
or structured data. Masking ignores inspection exceptions and uses no
recovery table. It leaves BB dispatch, agent hooks and Git checks unchanged.

### Git and agent hooks

`init` registers Git hooks at the effective local hooks path and merges
entries in `.codex/hooks.json` and `.claude/settings.local.json`. Git setup
requires the repository root. The CLI can prepend a check to an executable
`#!/bin/sh` pre-commit, post-commit or pre-push. Both push checks receive the same Git
ref records. The existing push script runs in a subshell after the guard
passes. The CLI leaves unfamiliar hooks and external hooks directories
alone. A conflict can leave other hooks
installed. Check each status and review tracked hook files before committing.

Run `privacy-guard init git` again after updating from v0.3.0 to install
post-commit and pass destination metadata to pre-push. An old managed
pre-push hook shows as `outdated` in `privacy-guard status`. In BB use
**Privacy → Git → Project hooks → Update Git hooks** for the current folder.
Review the modified files if your project tracks its Git hooks.
Retry a blocked push to create a request after upgrading.

For named remotes with simple names,
the guard excludes commits reachable from that remote's local tracking refs.
Keep those refs current. Stale refs can misrepresent remote history. When
the destination is unknown, the hook uses the old ref supplied by Git. For
a new destination with no known history, all reachable commits are new.

All Git detectors receive only the new side of the diff. Deleted lines and
unchanged text are omitted. A replacement contributes its entire new line.
New files are checked in full. Git rename detection preserves the old base
when possible. A copy or unrecognized rename can appear as a new file.
Creating or moving a file into a restricted path still stops the operation.
Merge commits contribute lines absent from all parents. A detector can miss
a credential split between unchanged and added lines. Use a separate audit
for historical content.

### Review a commit or push

Inspect the recorded snapshot before approving it. Match a blob ID to its
path with `git ls-tree -r REVISION` using the tree or commit ID from
`privacy-guard git reviews`. In a private terminal, run
`privacy-guard git reveal FULL_REQUEST_ID 1` to print the first finding
of a pending request or unused approval as JSON with its path and surrounding lines.
Use the full ID and the finding's position in the list, starting at 1.
**The output can contain multiple secrets and remain in terminal scrollback.**
Keep it out of agents, transcripts and logs.

The terminal prompt accepts
`REVIEWED` once. At commit time, enter `REVIEWED PUSH origin/main` to include
one push to that destination. Replace `origin/main` with your remote and
branch. Combined approval requires a named remote with one push URL.

A Git client without a controlling terminal stops on an unapproved review.
Use the same worktree to inspect requests from a GUI, agent or terminal.
The CLI works independently of BB and the model daemon.

```sh
privacy-guard git reviews
privacy-guard git approve REQUEST_ID
# Alternatively, for a commit request
privacy-guard git approve REQUEST_ID --push-to origin/main
```

The approve command accepts a full ID or a unique prefix of at least 12
characters. Listing requests never writes to the repository. Approval
targets the recorded Git tree even after a client restores a temporary
index (for example, `git commit --only`). No files need to be restaged
to **approve**. Retry the original operation with the same content,
branch and parents. A different tree cannot use this permission.

In BB, click **Git · Review commit** or **Git · Review push** under the
thread title to open the request list in **Privacy → Git**. This also
collapses **Project hooks** if it was open. Check the worktree path and
click **Review** beside **Allow commit** or **Allow push**. This opens a
separate tab listing all findings. Every snippet starts hidden. Click an
eye to reveal one match and up to two nearby lines on each side. Nearby
lines can contain other credentials. The header shows how many snippets
are visible. If any are visible, **Hide all** conceals them. Only then
does **Show all** become available. **Wrap lines** applies to the whole list.

Git snippets have no timer. Hiding a snippet replaces the entire text
with a blurred placeholder of the same size. Switching tabs, closing the
panel or losing focus hides all snippets. Only the list scrolls.

Use **Allow commit** or **Allow push** in the header to approve the request
and close its review tab. For a combined approval, enter the destination
in the review tab and choose **Allow commit and push**. A blank destination
approves only the commit. You can also approve or reject in **Privacy → Git**.
While an approval is unused, **Review** remains available beside **Revoke**.
Reopening the findings leaves the approval intact. **Revoke** in the review
header removes the approval and closes the tab.
Visible panels refresh on focus and every 15 seconds.
Use **Refresh Git** to check immediately. BB never runs the commit or push.
Retry Git in the original client after approval. Use **Reject** or
**Revoke**, or run `privacy-guard git reject REQUEST_ID`.
Run `privacy-guard git clear-reviews` to remove all pending and approved
records in the worktree.

Review uses Git objects even if the working file or index has changed.
Both inspection and review ignore Git replacement refs when reading changes.
The panel requires a compatible host CLI and Web Crypto in BB. The host encrypts
each snippet for the requesting panel. Anyone with equivalent local CLI
or BB client access can request their own copy. Snippets can be unavailable
for ambiguous paths, missing objects, a changed commit base, non-UTF-8
files, blobs over 4 MiB, matches spanning more than 33 lines or snippets
over 64 KiB. Inspect the recorded revision in a trusted editor in that case.

Each retry rescans the content. Strong blocks and scanner failures cannot
be approved. The post-commit hook binds a matching staged tree, branch and
parents to the resulting commit. Its push approval applies once to that
commit, destination, policy and findings. An amend or rebase that changes
the ID needs fresh approval. Other commits are reviewed independently.
Grants have no time limit. A failed operation can consume a grant because
the hook runs before Git finishes. Remove unused approvals explicitly.

The store is `ai-privacy-guard/reviews.json` inside the directory printed
by `git rev-parse --absolute-git-dir`. It holds IDs, categories, positions,
destination labels and approval state. It contains no file contents or
remote URLs. **Trust boundary:** processes running as your user, including
agents with shell access, can change this file or run approval commands.
The hooks provide no remote enforcement, commit message inspection or
historical cleanup.

### Git review policy

The default for broad worker heuristics is `review`. Configure them in
`~/.config/ai-privacy-guard/config.toml`. Place these sections after the
top-level detector and daemon settings. Use the exact project root from
`git rev-parse --show-toplevel` for a project override.

```toml
[git]
weak = "review"

[git.projects."/absolute/path/to/project"]
weak = "report"
```

- `review` requires a matching approval or terminal confirmation.
- `report` warns but permits an isolated weak finding, which could be genuine.
- `block` stops even when a terminal is available.

This setting only affects the worker rules `entropy`, `key_value`, `code`,
`code_alpha` and `reverse`. Other findings keep their usual severity. A model
prediction or a stronger matching rule still requires its own decision.
Incomplete scans always stop. A project override does not change BB, mail
or agent hooks.

#### Share the policy in Git

Commit a regular file named `.ai-privacy-guard.toml` at the repository root.
Supported sections are `[git]` (only `weak`), `[ignore]`, `[profiles]` and
`[gitleaks_rules]`.
Worker and Gitleaks paths, daemon settings and personal overrides stay in
the user's configuration. Unknown keys, symlinks, invalid TOML and files
larger than 16 KiB stop the check.

```toml
[git]
weak = "report"
```

```sh
git add .ai-privacy-guard.toml
privacy-guard git policy
```

The command shows the selected policy source, file ID and the personal, shared
and effective settings. Your personal setting is the exact project override
if present, otherwise the global setting (default `review`). By default,
the stricter setting wins. Without a shared file, only personal policy applies.

To accept a less restrictive setting, review the staged policy first, then
replace `BLOB_ID` below with the full ID you reviewed.

```sh
privacy-guard git policy --trust BLOB_ID
```

Trust applies to the whole file, including its ignore rules and detector
profiles. Review the staged file itself before granting trust. The CLI
shows effective profiles and the combined ignore count, omits regex text
and sets `pending_tuning` when shared tuning still needs trust.
Only one blob ID is stored in local Git configuration, shared by linked
worktrees. Trust does not travel with a push. Editing the file, even a
comment, changes its ID. Restoring the exact trusted version restores
its effect. Run `privacy-guard git policy --revoke` to forget it.

In the default `snapshot` mode, commit checks read the indexed policy.
Push checks read each outgoing
commit's own policy, even when pushing a different branch. Changing the
policy in a later commit does not change an earlier inspection.

#### Temporary policy edits

To use the working copy of `.ai-privacy-guard.toml` for both commit and
push, opt in from your personal `~/.config/ai-privacy-guard/config.toml`.
Set `policy_source` globally under `[git]` or for a specific worktree.

```toml
[git.projects."/absolute/path/to/project"]
policy_source = "worktree"
```

This applies even untracked or unstaged settings directly, including weaker
settings without a trust prompt. Only enable it for a trusted checkout.
An absent file uses your personal setting. Only the policy source changes.
The inspected content still comes from the index or outgoing commits.
Return to `policy_source = "snapshot"` for versioned policy and explicit
trust. A repository cannot opt itself into worktree mode.

### Ignore rules and detector profiles

When neither your personal configuration nor the active project policy
sets `ignore.presets`, the guard uses these ten defaults for eligible findings.

```toml
[ignore]
presets = [
  "git_short_hash", "git_ref", "checksum", "docker_digest",
  "env_ref_extended", "ci_ref", "env_ref", "redacted", "unix_permissions", "git_hash"
]
```

An explicit list in either location replaces this fallback. Set
`presets = []` under `[ignore]` to disable the fallback. Personal and active
project lists still add together, so an empty project list keeps your explicit
personal entries. Regexes alone leave the fallback active. Built-in rule
exclusions and detector profiles apply independently. For example, an explicit
`contextual` model profile still filters its eight formats with `presets = []`.
Run `privacy-guard git policy` to see the active fallback in
`profiles.default_presets`. A real credential matching an enabled format can
be missed. Keep a narrower list in environments that use these formats as secrets.

Put personal defaults in `~/.config/ai-privacy-guard/config.toml` after
any top-level paths. For example, to exempt synthetic examples and keep
inline Gitleaks exceptions from disabling checks, use

```toml
[ignore]
presets = ["env_ref", "redacted"]
regex = ['demo-[0-9]{1,6}']

[profiles]
model = "standard"
gitleaks = "strict"
```

A team can commit the same sections in `.ai-privacy-guard.toml`. For
example, a project that uses generated identifiers in its fixtures might use

```toml
[ignore]
presets = ["uuid"]
regex = ['fixture-[A-Z]{3}-[0-9]{4}']

[profiles]
model = "code"
```

[Review and trust the staged file](#share-the-policy-in-git) to activate
these settings. In explicit worktree mode they apply immediately. Ignore
lists add together. A selected project profile replaces only its corresponding
personal profile. Git checks resolve policy for each inspected snapshot.
Run `scan` and agent hooks at the Git worktree root for project settings.
Other folders use personal defaults. Both isolated detectors honor policy.
The standalone mail protocol is unchanged.

Choose individual names under `ignore.presets`. The `contextual` model
profile independently applies the first eight presets below to model secrets.

| Preset | Recognized format |
| --- | --- |
| `git_short_hash` | 7–12 lowercase hex digits after a line-leading `commit `, `blob ` or `git checkout ` |
| `checksum` | Lowercase hex digest of the correct length after a line-leading MD5, SHA-1, SHA-256 or SHA-512 label and `:` or `=` |
| `git_ref` | Simple branch, tag and remote paths starting with `refs/heads/`, `refs/tags/` or `refs/remotes/` |
| `docker_digest` | `sha256:` followed by 64 lowercase hex digits |
| `env_ref` | `$NAME`, `${NAME}` or `process.env.NAME` with an ASCII variable name |
| `env_ref_extended` | A quoted variable name in `os.getenv("NAME")`, `System.getenv("NAME")` or `os.environ["NAME"]`, PowerShell `$env:NAME`, or a required-variable check `${NAME:?}` with an optional `missing` or `required` marker |
| `ci_ref` | Simple CI lookups such as `${{ secrets.NAME }}` or `${{ vars.NAME }}` |
| `redacted` | `[REDACTED]`, `[SECRET]`, `[TOKEN]`, `[PASSWORD]` or `[hidden]`, or at least four asterisks or bullet dots |
| `unix_permissions` | A file type (`-`, `b`, `c`, `d`, `l`, `p` or `s`) and nine Unix permission characters, optionally followed by `@`. Examples include `drwxr-xr-x@`, `-rw-r--r--` and `drwxrwxrwt`. |
| `git_hash` | Exactly 40 or 64 lowercase ASCII hexadecimal digits, even without a Git marker |

For the first two presets the detector must flag the identifier itself,
followed by whitespace or the end of input. For example, `commit 34ea23ba`
qualifies. Bare `34ea23ba`, `password=34ea23ba` and `commit 34Ea23BA` stay
visible. These checks use text alone and never query Git objects.

The following formats can also describe real secrets. Enable them explicitly
where appropriate. The `code` model profile independently includes both
`uuid` and `git_hash`.

| Preset | Recognized format |
| --- | --- |
| `uuid` | Hexadecimal UUID in 8-4-4-4-12 form, either case |
| `invisible_chars` | One or more Unicode whitespace or default-ignorable characters, or braille blank (U+2800), in any combination |
| `simple_file_path` | Paths without spaces under `/private/tmp/`, `/private/var/folders/`, `/tmp/`, `/var/tmp/`, `/Users/<name>/`, `/users/<name>/`, `/home/<name>/`, `~/`, `/root/`, `/etc/`, `/usr/` or `/opt/` |
| `full_file_path` | All simple paths plus drive paths like `C:\Users\demo\file.txt`, explicit relative paths like `./src/main.rs` and `.\src\main.rs`, and directory names like `Application Support/` |
| `ulid` | 26 uppercase Crockford Base32 characters starting with 0–7 |
| `template_ref` | Simple dotted lookups such as `{{ name }}` or `{{ .Values.name }}` |
| `placeholder` | `CHANGE_ME` or `YOUR_` / `REPLACE_` followed by uppercase ASCII words separated by single underscores. The prefixed forms allow paired angle brackets, as in `YOUR_SERVICE_TOKEN` or `<REPLACE_CLIENT_SECRET>`. Also accepts bracketed instructions such as `[enter password here]` and `[введите пароль]`. |

For example, the assignment rule flags `token=YOUR_SERVICE_TOKEN` by default.
Enabling `placeholder` exempts that value from the assignment rule. A separate
authorization block, signed URL or model prediction can still trigger review.
When the worker labels a standalone assignment such as `token=CHANGE_ME` or
just `token=` as `SECURE_URL`, the guard reports it as `credential` with the
original byte range and decision. A parameter following `?`, `&` or `#`
keeps the `signed_url` label.
Keep this preset disabled if real credentials can use these names.

Model profiles other than `strict` automatically skip `SECRET` predictions
made entirely of invisible characters. These include spaces, tabs, line
breaks, zero-width joiners, direction controls and the byte order mark.
Mixed findings keep their original content and byte positions. Invisible
characters can form a real password. Explicitly enable `invisible_chars`
only if you also want to ignore eligible assignments and weak rules.

Choose one path preset under `ignore.presets`. The alias `file_path` selects
`simple_file_path`. Both names appear as labels when both formats match.
Components accept letters, numbers and `._-+@`. Both presets exclude empty
components, traversal, mixed separators and query strings. The guard never
opens a path for recognition. A valid path can itself contain a credential,
so both exceptions are opt-in.

The full preset allows single spaces inside one directory name followed by a
separator. Quote assignments containing spaces so the detector sees the whole
path. For example, `token="/private/tmp/two path/file.txt"` qualifies for the
full preset. A space in the final filename or a second directory with spaces
stays ambiguous.

Both path presets use only the value reported by the detector. A path
flagged after a checksum gets the same labels and ignore behavior as a
standalone path. The finding may include a shell assignment such as
`ref=/Users/demo/.cache/references;`. The variable name must be an ASCII
identifier up to 64 characters.

Both presets also recognize one option with a path, such as `-x /tmp/demo`,
`-C=/tmp/demo`, `--full /tmp/demo` or `--output-file=/tmp/demo`. Separate
the option and path with `=`, spaces or tabs. Short options take one ASCII
letter. Long names start with an ASCII letter and allow up to 63 more ASCII
letters, digits, underscores or hyphens. The guard checks the syntax only.
It cannot tell whether an option expects a file or a credential.

Quote paths with spaces in assignments and option arguments. A single
trailing `;` is optional, including on a bare path. Extra arguments or
commands prevent a match. A separate credential finding still counts.
If a detector stops at the first space, the prefix alone may qualify as a path.
Any sensitive text outside that finding needs its own detection.

Each Rust regex matches the **entire finding**. A built-in assignment
drops one enclosing quote pair for comparison. Other detectors may mark a
larger span, including the field name. Use TOML literal strings for regex
backslashes. Each file allows 32 entries total, 256 bytes per regex,
no empty matches and bounded compilation. Invalid policy stops inspection.
Use synthetic patterns only. Never put actual secret values in policy.

Exceptions cover built-in `credential` assignments, non-blocking weak
worker heuristics and eligible model `SECRET` predictions. Each finding
is evaluated separately. Strong rules, signed links, blocked findings,
Gitleaks, restricted paths and failures still count. **A token can look
exactly like a Git hash.** To retain those findings, use an explicit list
without `git_hash` and avoid the `code` model profile. Short hashes have no
general exemption.

| Detector | Profile | Behavior |
| --- | --- | --- |
| Model | `standard` (default) | Apply configured exceptions and skip the short blob ID in an exact Privacy Guard Git diagnostic |
| Model | `contextual` | Apply the eight contextual presets to model secret predictions |
| Model | `code` | Extend `contextual` with `uuid` and `git_hash` for model secrets |
| Model | `technical` | Extend standard filtering for model secrets resembling technical metadata, labeled network names, environment references and build identifiers |
| Model | `strict` | Keep model predictions even when an exception matches and block them in Git |
| Gitleaks | `standard` (default) | Keep the usual stdin scan |
| Gitleaks | `strict` | Also disregard inline `gitleaks:allow` comments |
| Gitleaks | `deep` | Apply strict behavior with a maximum decoding depth of 10 |

The opt-in `technical` profile can hide real credentials that look like
metadata, especially standalone UUIDs, BB identifiers, file paths and network names.
It checks only model SECRET findings. Built-in rules can still catch an
independent disclosure. Avoid this profile if your secrets use these formats.
See the [evaluation methodology](tests/evaluation/README.md).

Profiles adjust [configured detectors](#optional-detectors). They never
install or enable a worker, change model weights, adjust confidence or
override BB's detector selection. Gitleaks runs only in Git. Deep decoding
can reach the existing timeout and stop inspection.

### Custom Gitleaks rules

Set the executable path in personal configuration as described under
[optional detectors](#optional-detectors). Both personal and trusted project
TOML support the same declarative settings. The example extends the default
rules with a synthetic ID format and allows one test range only for that rule.

```toml
[gitleaks_rules]
# Uncomment only to run these two rules exclusively.
# enable = ["github-pat", "custom-demo"]

[[gitleaks_rules.rules]]
id = "custom-demo"
regex = 'DEMO_[0-9]{6}'

[[gitleaks_rules.allowlists]]
target_rules = ["custom-demo"]
regexes = ['DEMO_000[0-9]{3}']
```

- An explicit **`enable` list** runs only the named rule IDs.
  It replaces the personal list in a trusted project. Omit it at both
  levels to keep all defaults and custom rules. A typo in an enabled ID
  stops the scan. Use distinct IDs to avoid overriding built-in rules.
- **Custom rules and allowlists** append across levels. Each
  allowlist matches the whole secret extracted by Gitleaks. Omitting
  `target_rules` applies it to every Gitleaks rule. Independent checks
  still run. The general `[ignore]` section never filters Gitleaks hits.
- Use **regex syntax supported by both Rust and Gitleaks**.
  Each expression is limited to 256 bytes and must reject empty input.
  The combined policy allows 32 custom rules and allowlist expressions
  in total. ID lists take 1–64 unique ASCII IDs, each up to 64 characters
  with an alphanumeric first character and letters, digits, dot, dash or
  underscore thereafter. Arbitrary config paths and commands are unsupported.
- Allowlists require a **stable Gitleaks 8.x release**
  from 8.25 onward for [native rule targeting](https://github.com/gitleaks/gitleaks/blob/v8.30.1/README.md#configuration).
  Custom rules or allowlists generate a private temporary config extending
  Gitleaks defaults. Its explicit `--config` takes precedence over Gitleaks
  environment configuration. Move any required external rules into policy
  before using this feature. Only the inspected additions go to stdin.
  `privacy-guard git policy` reports counts without expressions. Gitleaks
  checks native syntax and rule availability when scanning.

### Agent hooks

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
bb plugin install git:https://github.com/SunnyDayDev/ai-privacy-guard.git@v0.5.0 --plugin ai-privacy-guard
```

Open the shield in the thread side panel. Privacy has three tabs for the
thread report (Context), recent plugin decisions (Submissions) and Git.

1. Open **Privacy → Git → Project hooks**. Check the
   environment path, choose an integration and confirm. Only ready folders in
   the thread’s project appear, with the current environment first.
   Installation follows the environment to its host.
2. Open **Privacy → Context → Scan session history**. An alert below the
   thread title opens **Active**, even from **Submissions** or **Suppressed**.
   Select a flag to jump to the original event.
   Enable **Organize → Rows → Metadata** for sidebar counts.
3. Turn on automatic checks in the plugin settings when ready. This affects
   all projects on this BB server. Checks start off to avoid locking users
   out before the executable is installed.

#### Check Codex hook trust

In **Privacy → Git → Project hooks**, find the correct folder and choose
**Check trust**. Installation checks files on disk. The separate check asks
Codex on that host about UserPromptSubmit, PreToolUse and PostToolUse.
Read both the trust label and Enabled or Disabled for each handler.

- **Trusted** records user trust. **Policy managed** identifies managed trust.
- **Untrusted** and **Modified** require review even when enabled.
- **Not listed** means Codex returned no matching project handler. **Unknown**
  means the match was ambiguous. **Trust unavailable** means the query failed
  or Codex does not support it. Use **Retry check** after resolving the issue.

Choose **Open Codex** to start a new interactive terminal in the selected
folder. Codex may offer hook review at startup. At the Codex prompt,
enter `/hooks` yourself and review the three Guard handlers individually.
The plugin supplies no prompt or approval. Trusted startup hooks may run
and BB may retain terminal output. Avoid displaying secrets in the terminal.
If the environment is outside the current thread, open the matching project
in its own thread. If launch fails, check the host and folder, run `codex`
there and enter `/hooks` manually.

The plugin looks for Codex in the host account's `~/.local/bin`, then
`/opt/homebrew/bin`, `/usr/local/bin` and `/usr/bin`. A terminal or provider
configured with another executable or account can report different results.
Use **Refresh trust** after reviewing hooks. Running sessions can have
different settings. A snapshot cannot confirm that a past tool result
was inspected. Reopen or refresh the folder list to discard the snapshot.

#### Dispatch and audit

In block mode, the enabled plugin checks text before dispatch. The interactive
budgets are 1.2 seconds for rules or CLI defaults and 2 seconds for a separate
model check. Attachments pass through unchecked, including attachment-only sends.
Review files and images yourself before attaching them. A credential in the
caption or a failed required text inspection still stops dispatch.
BB's explicit **Send now** on a
queued message can skip dispatch hooks. Edited re-sends and compaction also
have coverage limits. A server-side hook cannot keep text off the BB server.
Use a trusted local server. **BB Secrets** can write credentials privately.
The guard checks visible data and does not reopen a destination file.

For dispatch and audit, BB uses [project settings](#ignore-rules-and-detector-profiles)
in ready worktrees on the primary server host. Remote and unassigned
environments use server defaults. A history scan applies the current
environment's policy to the whole thread. Use **Scan session history**
after changing settings to refresh existing reports.

The audit checks recorded turn starts, completed items, errors and turn diffs.
BB masks the top-level `providerThreadId` when it is a UUID, preserving
byte offsets. Identical values in messages or tool data still get inspected.
The thread report keeps a cursor and every finding and inspection failure.
It stores categories, event identifiers, source labels, positions, matching
preset names and keyed comparison tags. Large reports take more local
storage and may take longer to load or review.

If a previous version kept only the latest 200 flags, run **Scan session
history** once to recover earlier findings from available events. Until
then, masked usage is unavailable for the first retained event because
some of its matches may be missing.

Before a rescan, the plugin keeps the occurrence UUID, category
and event coordinates in a local history for that thread. This history grows
with distinct locations until the source thread is deleted. It contains no
matched values or snippets. Historical entries stay out of both review lists,
counts and agent reviews.

The header separates unique matches from repeats. For example, three
occurrences of one value show as **1 unique · 2 repeats**.
Review starts with the earliest retained occurrence of each value. Click
**Show all (3)** under the first snippet to expand the code area. A divider
separates occurrences. Each keeps its own location, eye and event link.
The heading, preset labels and group actions appear once.
The group stays open as new matches arrive while at least one previous
occurrence remains in the report.
Active and suppressed matches are grouped separately. Inspection failures
have their own count.

**Active** and **Suppressed** show matching built-in preset names for each
group, even when those presets are disabled. A label describes the format.
It does not change the decision or enable an exception. Use **Scan session
history** to add labels to older reports after updating the CLI and plugin.
For the same optional `presets` array in CLI findings, run
`APG_SHOW_PRESETS=1 privacy-guard scan`. Unmatched findings omit the field.

Grouping compares exact, case-sensitive matches across fields in the same
thread. It ignores enclosing quotes from the assignment rule and counts
duplicate detections at one position once. Private key headers stay separate
because the header alone cannot identify a key. The comparison key lives
only in memory. Use **Scan session history** to group older reports or to
compare matches from before and after a plugin restart.

The event-based eye instructions below apply before vault adoption.
In an [adopted thread](docs/vault.md#bb-migration-and-rollback), every
eye instead shows a temporary opaque reference for a registered reader.
No BB eye reads the source to reveal a protected match. Navigation and
masked agent review still depend on source events.

Lines refer to individual text fields within the recorded event.
Use the eye to reveal a numbered snippet and the likely field name for
ten seconds. The snippet highlights the match on its line with up to two
lines above and below in the same field. Nearby text may contain other
secrets. Expanding the group leaves the text hidden. **Reveal all for 10s**
shows the current snippets together. New arrivals stay hidden. Hiding,
leaving the tab, losing focus or expiry clears the revealed text.

The panel reads the original event in your BB session. Values and context
stay out of plugin storage and RPC. A missing event or a match spanning
lines may prevent display. An incomplete flag means inspection failed.
The plugin cannot determine exactly what a provider saw.

Drag a finding from **Active** or **Suppressed** onto the highlighted BB
composer to add an inline mention such as **Model Secret #342**.
Dropping leaves the message unsent. Click the eye in the draft or sent
message to reveal just the match for ten seconds. Click again to hide it.
The value stays out of the draft and the copied mention. Click the label
to open Privacy → Context and briefly highlight the finding in the source
thread. A collapsed group stays closed and identifies the linked event.
Clicking the finding itself still opens the original event.
Sending gives the agent a UUID and instructions to request masked usage.
The receiving chat can request excerpts for each referenced group for up
to 30 minutes. A newer request, a recorded rejection, deletion of either
thread or a plugin reload ends access sooner. This works across threads.
Ordinary mentions grant no access to the list or to dismissal tools.
If a finding has left the report, use the eye in chat. Matches already
lost before this update can only be recovered if **Scan session history**
finds them again.

Dispatch and message history inspection replace the rendered finding label
with `[SECRET]`, preserving byte positions. A reference adds no exposure or
repeat. Other message text still goes through inspection. Recognizing a
label requires the BB mention resource or the plugin's formatted context
block. A plain copy without either is inspected normally. Tool output
gets no such exception.

**Explain** and **Explain all** open BB's Side Chat, then start the review
automatically once BB selects the new tab and the chat is ready. If tab
selection fails, nothing is sent. The plugin waits up to one minute for
startup. The fork inherits the original conversation, including earlier
exposures. Both composers keep their drafts. Only the clickable mention
appears in the sent message. BB adds the question and a request to reply
in the user's conversation language to the agent-only input.

**Explain** sends a single finding mention and asks what it is, where it
is used and whether it is a real secret. As with ordinary mentions, the
agent gets a UUID and instructions to request masked usage. The resolver
does not reread or attach the value.

**Explain all** sends one **All secrets** mention without an eye. Click it
to open the corresponding **Active** or **Suppressed** list in the source
thread. The agent is asked to call `privacy_list_findings` and classify the
selected groups, excluding inspection failures. The list returns metadata
only. Each group has a UUID based on its thread and first occurrence.
Display numbers may change between reviews. A new first occurrence gives
the group a new UUID.

The agent can call `privacy_finding_context` by UUID for up to five
usage excerpts per page. Each shows up to two lines on either side
within the original field. The reviewed occurrence appears as `[MATCH]`.
Other recorded matches appear as `[SECRET]`, including overlapping matches
and unquoted repeats of quoted credentials. Undetected sensitive text
can still reach BB and the provider. BB may retain agent-only instructions
and tool results. Existing messages and inherited history are unchanged.
When native tools are missing, use `bb privacy context <uuid> [offset]` in
the receiving chat and `bb privacy findings` in the review Side Chat.

Review mentions resolve once. Tool access ends after 30 minutes, on plugin
reload or when either thread is deleted. Start a new review if access expires
or the selection changes.

Both actions ask for evidence and a distinction between secrets, false
positives and uncertain findings. The same compact BB mention appears
in the composer, sent message and agent reply. Its label shows the
category and event number, such as **Token #42**. In all three places
the eye reveals the match beside the label for ten seconds. Scroll long
values horizontally inside the pill. Clicking the label opens the source
finding. Copying the mention keeps only the reference.
The eye reads the source event locally without sending the value to the agent.
Reply links survive dismissals, rescans and plugin reloads.
Before adoption, reveal requires the original event. Links do not renew agent access.
The agent still has its usual workspace access. Opening an explanation
can generate new alerts.

For **Active**, the agent can propose false positives by UUID using
`privacy_mark_not_secret` or `bb privacy mark-not-secret <uuid> [<uuid> ...]`.
Review the proposed groups and choose **Mark as not secret** or **Keep active** in the side
chat. The tool can only act on unchanged groups from that review for up to
30 minutes. Reloading the plugin ends the session. A classification can be
wrong. Rotate real credentials even if the agent marks them as examples.

#### Plugin submissions and personal exceptions

When a plugin cannot start a conversation, open **Privacy → Submissions**
from any thread in the same project. Guard shows recent blocks, inspection
failures, invalid rule sets and applied exceptions. A rejection can precede
the first recorded turn. It does not count as an exposure. The server keeps
up to 64 decisions in memory across projects, shows the last 15 minutes
and clears them on unload. Diagnostics contain IDs, time and classification
metadata only. A plugin's own network calls are outside BB dispatch.

Use **Choose project and plugin IDs** to select one or more of each. Copy
the resulting lines into a personal rule in
`~/.config/ai-privacy-guard/bb.toml` on the BB server. Keep this file
separate from `config.toml` and from project policies. Install matching CLI
and plugin builds. Missing files and older CLIs grant no exceptions.

```toml
version = 1

[[bb.exceptions]]
name = "Job reference"
enabled = false
projects = ["proj_example"]
plugins = ["example-jobs"]
boundaries = ["dispatch", "audit"]
operations = ["startup"]
categories = ["model_secret"]
prefix = '(?:Job|Run) \[v[0-9]+\] · '
presets = ["uuid", "ulid"]
regex = ['REF-[0-9]{6}']
suffix = ''
```

All fields in a rule must match. Within each list any entry can match.
Presets and value regexes form a single set of alternatives. Each Finding
needs one complete matching rule. Use separate rules to pair specific
plugins with specific project IDs or formats. Omit `name` for an unnamed
rule. Omitting `enabled` enables the rule.

- Choose `dispatch`, `audit` or both. Audit checks text on plugin-attributed
  `client/turn/requested` events. Other events, including copies in tool
  output, remain independent. Rescan to update older reports.
- Operations are `startup` (pending thread), `followup` and `steer`. An
  optional `delivery = ["direct", "queued", "retry"]` restricts delivery.
  Unknown metadata never satisfies a restriction. For example, recorded
  requests usually lack direct versus queued delivery information. Omit
  `delivery` to allow those requests. Core retries and follow-ups often
  lack plugin attribution and receive ordinary inspection.
- Both context fields are required Rust regexes. Each must match its
  entire side of the original Finding. An empty suffix requires the value
  to end the message. Use single-quoted TOML strings for backslashes. At
  least one [preset or value regex](#ignore-rules-and-detector-profiles)
  is required. Value regexes must match the entire Finding and cannot
  match empty input.
- Rules apply only to a single plain text block with an attributed plugin
  origin. Attachments, mentions, agent-only context, grouped queue rows
  and conflicting metadata prevent a grant. Only reviewable model
  predictions in the `model_secret` category qualify. A built-in Finding,
  strict model profile, more than 32 Findings or degraded inspection
  prevents exceptions. Normal detector settings and required failures
  still apply. The rule cannot modify Git, agent hooks or standalone scan
  decisions.
- Keep the regular file under 16 KiB, with up to 32 rules, 32 value
  alternatives per rule and 256 UTF-8 bytes per expression. Invalid rules
  disable the entire set. Review changes to installed plugins. Even an
  exact format can match a genuine secret supplied by the named plugin.

Preview a synthetic Finding locally before enabling the example. This
reads the personal file and effective model profile without calling a
model, saving the sample or sending a message.

```sh
privacy-guard bb-preview <<'JSON'
{
  "context": {
    "version": 1, "project": "proj_example", "plugin": "example-jobs",
    "boundary": "dispatch", "operation": "startup", "delivery": "direct"
  },
  "include_disabled": true,
  "prefix": "Job [v2] · ", "value": "REF-123456", "suffix": ""
}
JSON
```

`matched: [0]` means the synthetic Finding matched a rule. An empty list
means no match. Check `invalid` for a rule file error. Omit
`include_disabled` to test only active rules. Set `enabled = true` only
after review. Disable or remove a rule to revoke it on the next inspection.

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
miss can let real credentials pass. The development plugin requires a
CLI with [strategy v1](docs/strategies.md). Install that CLI before the
plugin. Incompatible inspection replies yield incomplete coverage.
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
dismissal. This one-time action does not suppress later matches.

In **Privacy → Context**, **Mark all as not secret (3)** dismisses all three
occurrences in the group. Expand the code and open **···** beside an
occurrence to use **Not a secret** on that occurrence alone. **Dismiss all** applies to the whole active list.
Hidden findings stay in **Suppressed** without alerts or counts. Use
**Restore all (3)** for the group or **Restore** for one occurrence.
While a dismissed value remains in the report, new matches of that value
in the same thread also go to **Suppressed**, even in a different field or
source. Existing active occurrences stay active. Restore all suppressed
occurrences of the value to resume alerts for new matches. This affects
recorded findings only. Outgoing text still goes through inspection.

Location decisions survive rescans, including for large groups. After a plugin
restart, use **Scan session history** to compare across runs. Older hidden
user messages remain hidden individually because earlier versions stored
manual dismissals and one-time submissions identically. Restore and dismiss
them again to include future matches.

## Optional detectors

Configure only the detectors you require in
`~/.config/ai-privacy-guard/config.toml`. Choose exactly one target per worker.
The following examples are alternatives.

**Container** — [start the worker and model](docs/worker.md) and install the
matching host client at `~/.local/bin/privacy-filter`.

```toml
[worker]
container = "ai-privacy-guard-filter"
model = "privacy-guard-kordon"
sensitivity = "balanced"
```

**Program** — use an absolute path to a trusted local executable speaking
[Worker API v1](docs/worker.md#worker-api-v1). It runs once per scan without
a shell, Docker or the daemon.

```toml
[worker]
program = "/absolute/path/to/ai-privacy-guard/examples/local-model/adapter.py"
model = "local-demo"
case_sensitive = false
```

The example detects a synthetic marker only. See the [adapter tutorial](examples/local-model/README.md)
before connecting an actual detector. Both targets receive all fields except
the selected target as JSON `options` on stdin. The reference worker uses
`model` for routing and forwards the remaining options to the adapter.
Use only non-sensitive configuration values. Programs run with your account's
permissions. The reference Docker services run without network access.

Use `[git_worker]` for Git-only inspection. If both tables exist, Git uses
`[git_worker]` and context uses `[worker]`. The original top-level
`worker = "/absolute/path/to/client"` and `git_worker` strings remain valid
for legacy v1 executables. Remove the corresponding string before adding a
table. A target or option change requires fresh Git review. Shared repository
policy cannot configure workers.

To enable [Gitleaks](https://github.com/gitleaks/gitleaks), set
`gitleaks = "/absolute/path/to/gitleaks"` **before** any tables. It adds
a separate Git check via stdin, tested with 8.30.1. Configured detectors
must succeed. Start with synthetic input and expect false positives and
possible timeouts, particularly in code, fixtures and lockfiles.

### Additional built-in checks

The rules can request review for explicitly supplied access keys, quoted
password phrases, authentication codes, session cookies, curl credentials,
credential options and Wi-Fi QR passwords. They cover selected English and
Russian expressions, including some card verification codes. Standalone
npm, GitLab and Google API key formats also request review. Additional
patterns cover selected database client flags, XML and simple tab or comma
separated password exports with a username column. Embedded delimiters,
multiline values and unfamiliar layouts can cause misses. URL passwords
block even when the username is empty.
The optional worker also recognizes Russian Wi-Fi disclosures with an
intervening ownership phrase.

In BB, **Rules + model** retains these review findings alongside model
predictions. **Model only** omits rule findings. **Model + strong rules**
keeps only mandatory rule blocks alongside predictions. A model miss can
still allow a secret through. See [synthetic evaluation](tests/evaluation/README.md)
for coverage and false alarms.

### Select a local model

| Reference worker option | Start from the checkout | Default decoding |
| --- | --- | --- |
| `model = "privacy-guard-openai"` (default) | `engine/start` | Argmax |
| `model = "privacy-guard-kordon"` | `engine/start kordon` | Balanced Viterbi |

Start both adapters for live switching or stop unused adapters to save
memory. A model change takes effect on the next request without changing
the worker connection. Kordon supports secret detection for context and Git.
Use OpenAI for mail. A missing adapter causes an inspection failure. BB
applies its configured failure policy.

### Model sensitivity

Set `decoder = "viterbi"` and optionally `sensitivity = "balanced"`,
`"precise"` or `"sensitive"` inside the worker table. A sensitivity alone
selects Viterbi. Only OpenAI accepts `decoder = "argmax"`, without
sensitivity. Precise can reduce false positives and miss real secrets.
Sensitive can cause additional alerts. See [model settings](docs/worker.md#model-decoding)
and the [independent evaluation kit](tests/evaluation/README.md).

## Optional persistent model connection

Use a [local client](docs/worker.md) compatible with Worker API v1 and
the daemon controls. Start the Docker worker and adapter first. By default,
each model check opens its own connection.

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

The next matching container request starts it, including after a stop.
Explicit program targets bypass the daemon even when autostart is enabled.
Run `privacy-guard daemon disable` to turn off automatic startup. Use
`privacy-guard daemon stop` as well to close an existing connection.
Rules-only checks and status queries never start it. Both status commands
report `autostart` separately (`null` if configuration cannot be read).
The `daemon`
field is `running`, `stopped`, `disconnected` (the next request attempts to
reconnect) or `unavailable` (the local socket is unsafe or unresponsive).
See [connection limits and recovery](docs/worker.md#persistent-connection).

## Encrypted Finding history

The optional [local vault](docs/vault.md) records bounded evidence for
the CLI and hooks. Capture starts only after explicit setup. Encryption
is the default. An explicitly initialized [plaintext store](docs/vault.md#selecting-history)
exposes retained evidence to anyone who can read the store. Switching
stores leaves previous history in place.
Use `privacy-guard vault status` to check availability without creating a
vault. The CLI manages all keys independently of BB.

In BB, choose **Privacy → Context → Finding vault** to adopt individual
threads. Legacy reports import as metadata only. See [setup, cleanup,
reader registration and migration](docs/vault.md) before enabling capture.
The Apple reader ships as experimental source pending hardware testing.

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

The optional install command installs a development copy in place. Keep the checkout.
Choose either this installation or the managed Git installation.

## Remove

Disable the BB plugin and remove it in BB. Remove only the Privacy Guard
entries from agent settings and the marked guard lines in Git hooks.
Remove a generated hook entirely only if it contains no other logic.
Run `privacy-guard daemon disable`, then `privacy-guard daemon stop`.
Verify with `privacy-guard status` and `privacy-guard status --global`
before removing the CLI. Stop the
optional workers with `docker compose -f engine/compose.yaml --profile kordon down`.

[Architecture](docs/architecture.md) · [Behavior](openspec/README.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Apache 2.0](LICENSE)
