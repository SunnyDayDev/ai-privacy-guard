# Select personal detector settings

The default directory is `~/.config/ai-privacy-guard`. The CLI uses its
`config.toml` without requiring a module file. Without either file, the
built-in rules work by themselves. See [detector settings](../README.md#optional-detectors)
and [Git review policy](../README.md#git-review-policy) for the existing TOML
options.

Use `privacy-guard --profile lab scan` to select the account's
`profiles/lab` directory for that command. Put its `modules.toml` and settings
there. The directory must exist. Named profiles never borrow detector settings
from another directory. To select defaults deliberately, supply an empty
`config.toml` or select JSON and supply `{}`.

## Choose one source

The optional personal `modules.toml` uses version 1. Choose one row for its
`[configuration]` section. Keep unrelated module sections in the same file.

| Selection | Source in the selected directory | CLI can edit autostart |
| --- | --- | --- |
| Omit the section | `config.toml`, optional only for the default account selection | Yes |
| `provider = "toml"` | Required `config.toml` | Yes |
| `provider = "json"` | Required `config.json` | No |
| `provider = "program"` and `program = "/absolute/path/to/provider"` | Settings returned by that program | No |

The `provider` value must be a string. Other configuration keys are
errors. Paths are literal. Use regular UTF-8 files of at most 256 KiB for
detector settings. Final symlinks are refused.
The module file has its own 64 KiB limit. Existing installations with
symlinked or oversized settings should move the selected settings into a
regular file within these limits before upgrading. Keep executable paths
absolute, including legacy worker strings and Gitleaks.

For example, select JSON in `modules.toml`.

```toml
version = 1

[configuration]
provider = "json"
```

In `config.json`, use the same names as personal TOML, with an object for
each table. This example keeps the built-in rules and sets Git weak signals
to block if a worker is enabled later.

```json
{
  "daemon": false,
  "git": {"weak": "block"},
  "profiles": {"model": "standard"}
}
```

To use an independent provider, replace only the configuration section.

```toml
[configuration]
provider = "program"
program = "/absolute/path/to/provider"
```

Install the executable in a trusted location outside any checkout. See the
[executable example](../examples/configuration/provider.py) and
[Configuration API v1](../contracts/configuration/README.md) for all settings,
wire limits and conformance checks. The example uses synthetic settings that
enable autostart, replace the usual fallback ignore list with the placeholder
preset and set Git weak signals to block. Test separately before adopting a
policy. The provider receives only a load request. Use distinct executables
or wrappers when two profiles need different provider behavior.

## Check, change and recover

Run these checks with synthetic input from a directory outside a project.

```sh
privacy-guard --profile lab daemon status
printf '%s' 'ordinary example' | privacy-guard --profile lab scan
```

Status shows `autostart` separately from the account's live daemon state.
A null flag means settings could not be loaded. A valid status does not
test worker availability. For TOML, `daemon enable` and `daemon disable`
preserve comments and unrelated settings. They refuse symlinked path
components and can create only the implicit default file. For JSON or a
program, change `daemon` at that source.
Both commands refuse these sources even if the value already matches.
Changing settings leaves the running daemon and the account's hook mode
alone.

An unavailable or invalid selected source makes inspection incomplete.
Standalone scan and redaction exit 2 without a completed result. Notify
mode reports incomplete coverage. Fix the selected file or provider and
retry. To switch back, restore the previous section or remove it to select
personal TOML. Check that the intended TOML exists first. A prior CLI that
does not understand modules may silently use account TOML on rollback.

## Trust and review

The project file remains a regular `.ai-privacy-guard.toml` of at most
16 KiB. Only Git weak policy, profiles, ignore lists and declarative
Gitleaks rules are eligible. The usual index, snapshot trust and explicit
worktree rules apply to every source. A project cannot choose executables.
Changing the personal profile, provider, program path or effective Git
detectors invalidates approval reuse. The default account TOML retains
its original review binding.

A selected provider has your account's privileges and can choose detectors
that receive inspected content. Protect the settings directory, programs
and interpreters. A path binding does not identify a particular binary or
detect a replacement in place. Keep credentials out of configuration and
worker options. The CLI cannot sandbox a program, enforce its network or
logging policy or undo actions already taken by it.
