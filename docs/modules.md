# Switch modules without rebuilding

The CLI reads personal choices at the start of the operation that uses
them. A profile is a directory under `~/.config/ai-privacy-guard/profiles`.
Select one with `--profile NAME` for one command. With no option the CLI
uses `~/.config/ai-privacy-guard` directly. This also applies to ordinary
installed hooks and BB. A project cannot supply these selections.

## Try two configurations

Use a source build or an installation with profile support. From the
checkout, run this example in a disposable home. It creates no real
account files and uses only synthetic input. The first call uses the
built-in rules. The second loads JSON, runs the demonstration worker and
passes the resulting Finding metadata to a separate strategy. The third
call goes back to the original defaults.

```sh
(
  set -eu
  export HOME="$(mktemp -d)"
  profile="$HOME/.config/ai-privacy-guard/profiles/lab"
  mkdir -p "$profile"
  python3 - "$profile" <<'PY'
from pathlib import Path
import json, sys

profile = Path(sys.argv[1])
worker = str(Path("examples/local-model/adapter.py").resolve())
selector = str(Path("examples/strategy/unique.py").resolve())
settings = {"worker": {"program": worker, "model": "local-demo", "case_sensitive": False}}
(profile / "config.json").write_text(json.dumps(settings))
(profile / "modules.toml").write_text(f"""
version = 1
[configuration]
provider = "json"
[inspection]
strategy = {json.dumps(selector, ensure_ascii=False)}
[storage]
store = "lab"
""")
PY
  cli="$PWD/target/release/privacy-guard"
  printf 'demo_value' | "$cli" scan
  printf 'demo_value' | "$cli" --profile lab scan || test "$?" = 1
  printf 'demo_value' | "$cli" scan
  "$cli" --profile lab vault status
  printf 'Disposable home: %s\n' "$HOME"
)
```

Expect allow, review, allow and an unconfigured store. No vault is
created by these commands. The [assembly test](../tests/test_assembly.py)
also changes the selection during a scan and checks the old and new stores.

## What changes together

Supply `--profile` at most once. The name must start with an ASCII letter or digit and use at most
64 ASCII letters, digits, underscores or hyphens. Create the directory
first. Symlinked profile directories and symlinked selection files are
rejected. The optional `modules.toml` is a regular UTF-8 file of at most
64 KiB. Its integer `version` defaults to 1. Unknown sections, invalid
syntax or incompatible versions fail selection. Each provider validates
its own section when used.

| Selection | Omitted | Alternatives |
| --- | --- | --- |
| `[configuration]` | Personal `config.toml`. A named profile requires a file. An empty file selects defaults. | [JSON or a settings program](configuration.md) |
| Worker in the selected settings | No required worker on ordinary scans | [Program or container](worker.md), with independent Git settings and typed options |
| Model in worker options | The worker's default | [In-process, socket or executable model](worker.md#route-a-model-independently), including a bridge to an owner-selected server |
| `[inspection]` | Reference combination policy | [Executable strategy](strategies.md) for configured scan and the strategy command used by BB |
| `[storage]` | Existing encrypted account vault, even in a named profile | [Named redb or program store, encrypted or explicitly plaintext](vault.md#selecting-history) |

A profile selects the settings source as a whole. It does not merge
another profile's detector settings. Account mode, daemon lifecycle,
BB exceptions, hook registration, Git review state and named stores keep
their existing scopes. Detector tuning profiles inside a settings document
remain separate. Direct detector probes, Git, agent hooks and masking do
not use the optional Finding selector. Each keeps its own required coverage.

The module selection is fixed for the invocation. Updates apply on later
invocations. Separate invocations can use different selections concurrently.
A program or remote service can change behind a fixed path. Pin it yourself
when reproducibility matters. Reconnect long-running workers after updates.
The CLI never downloads a provider.

## Changing history

For separate history, give each store a distinct lowercase name. Profiles
selecting the same name and binding share that history. Initialize each
store explicitly. Switching to another name changes only where subsequent
operations go. It never transfers data or falls back to another store.
Changing backend, path or protection under an initialized name fails.
Restore the original binding to return to the original data. There is no
general cross-store migration command.

A missing required detector or invalid strategy makes inspection incomplete.
Failure to record a completed inspection leaves its Decision intact.
Review [trust and recovery](../SECURITY.md) before choosing a provider.
A selected model bridge can send raw text to its destination. A plaintext
store exposes retained evidence. All selected programs run with your rights.

For replacement implementations see the [contracts](../contracts/README.md)
and [component release guide](releases.md).
