# Replace a model service with a program

[The example bridge](predict.py) implements [Model API v1](../../contracts/model/README.md)
using only the Python standard library. It has no import from the worker.
It recognizes standalone `DEMO_VALUE` markers, like the
[inline and socket demo](../local-model/README.md). Case matching defaults
to exact. The only option is a boolean `case_sensitive`. This is a local
simulation. Never use it to inspect real data.

Run from the repository root with Python 3.11+ on Linux or macOS.
Create a disposable owner configuration and launcher in a new directory.

```sh
demo_home=$(mktemp -d)
export demo_home
python3 - <<'PY'
import json
import os
from pathlib import Path
import shlex
import sys

home = Path(os.environ["demo_home"]).resolve()
root = Path.cwd()
routes = home / "routes.json"
program = root / "examples/model-transport/predict.py"
routes.write_text(json.dumps({"version": 1, "models": {"local-demo": {"program": str(program)}}}))
launcher = home / "worker"
command = [sys.executable, str(root / "engine/worker.py"), "--stdio", "--routes", str(routes)]
launcher.write_text("#!/bin/sh\nexec " + shlex.join(command) + "\n")
launcher.chmod(0o700)
config = home / ".config/ai-privacy-guard"
config.mkdir(parents=True)
(config / "config.toml").write_text(
    f'[worker]\nprogram = {json.dumps(str(launcher))}\nmodel = "local-demo"\ncase_sensitive = false\n')
PY
```

Check the prediction program and the worker separately.

```sh
python3 contracts/model/check.py --model local-demo --program "$PWD/examples/model-transport/predict.py"
printf '%s' '{"model":"local-demo","case_sensitive":false}' | python3 contracts/worker/check.py --profile mask --program "$demo_home/worker" --options-stdin
```

With a built CLI, exercise the same worker through a personal selection.

```sh
printf 'Я demo_value demo@example.org\n' | HOME="$demo_home" target/release/privacy-guard redact
# Я [SECRET] [EMAIL]
```

The model supplies the secret prediction and the worker supplies the email
rule. Set `case_sensitive = true` to leave the lowercase marker unchanged.
Remove the route to observe an incomplete inspection. Restore the route
to recover. No daemon or Docker service is needed.

To move inference elsewhere, replace the program path with an absolute
path to a trusted adapter speaking the same contract. For a remote
deployment it could forward one request to an owner-pinned authenticated
service, translate the response to v1 and fail on any timeout or ambiguity.
It must keep credentials, destinations and model inputs out of arguments
and logs. The adapter receives original text. Changing a program under an
existing path does not change Git review identity. See the [placement,
limits and trust guidance](../../docs/worker.md#route-a-model-independently).
No network code or credentials are included here.
