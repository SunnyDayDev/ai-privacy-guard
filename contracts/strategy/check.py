"""Exercise a strategy through an installed v1 CLI, with a synthetic worker."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


def require(condition):
    if not condition:
        raise ValueError()


def check(cli, program=None):
    executable = shutil.which(cli)
    require(executable)
    cli = Path(executable).resolve()
    with tempfile.TemporaryDirectory() as temp:
        home = Path(temp).resolve()
        root = home / ".config/ai-privacy-guard"
        root.mkdir(parents=True)
        if program is not None:
            path = json.dumps(str(Path(program).resolve()), ensure_ascii=False)
            (root / "modules.toml").write_text(f"[inspection]\nstrategy={path}\n")
        worker = home / ".local/bin/privacy-filter"
        worker.parent.mkdir(parents=True)
        worker.write_text(f"""#!{sys.executable}
import json, sys
text = json.load(sys.stdin)["items"][0]["text"].encode()
prediction = dict(category="SECRET", source="model", rule_id="example", start=0, end=4)
hits = [prediction] * (16000 if text.count(b"Bearer ") == 4096 else int(bool(text)))
print(json.dumps(dict(version=1, status="complete", policy_version="0"*16,
    engine_version="1.0.0", items=[dict(id="1", status="complete", findings=hits)])))
""")
        worker.chmod(0o700)
        (root / "config.toml").write_text("worker=" + json.dumps(str(worker), ensure_ascii=False))

        def inspect(text, mode, coverage, fallback="stop"):
            query = dict(version=1, text=text, mode=mode, fallback=fallback)
            result = subprocess.run([cli, "strategy"], input=json.dumps(query).encode(),
                                    env=dict(HOME=str(home), PATH=os.environ["PATH"]),
                                    cwd=home, capture_output=True, timeout=12)
            require(b"SyntheticCanary" not in result.stdout + result.stderr)
            if coverage is None:
                require(result.returncode == 2 and not result.stdout)
                return
            require(result.returncode == 0)
            response = json.loads(result.stdout)
            require(response["version"] == 1 and response["status"] == "complete")
            require(response["mode"] == mode and response["coverage"] == coverage)
            return response["findings"]

        # A strategy may select different reviews. The CLI validates every index.
        require(inspect("", "configured", "configured") == [])
        text = "📝 Bearer " + "SyntheticCanary" + "\ntoken=" + "demo"
        for mode, coverage in [
            ("rules", "rules"), ("configured", "configured"), ("both", "rules_model"),
            ("screen", "model_rules"), ("confirm", "rules_model"), ("reverse", "model_rules"),
        ]:
            hits = inspect(text, mode, coverage)
            require(any(hit["category"] == "authorization" and hit["decision"] == "block"
                        and hit["start"] == 12 and hit["end"] == 27 for hit in hits))
        require(all(hit["category"] == "model_secret" for hit in inspect(text, "model", "model")))
        # Exercise the largest legal descriptor list, including 4,096 mandatory blocks.
        maximum = ("Bearer " + "SyntheticCanary\n") * 4096
        hits = inspect(maximum, "configured", "configured")
        require(sum(hit["decision"] == "block" for hit in hits) == 4096)
        inspect(maximum + "Bearer " + "SyntheticCanary", "rules", None)
        require(inspect(" " * 524288, "rules", "rules") == [])
        inspect(" " * 524289, "rules", None)
        worker.unlink()
        inspect(text, "model", None)
        inspect(text, "configured", None, "rules")
        hits = inspect(text, "screen", "rules_fallback", "rules")
        require(sorted(hit["category"] for hit in hits) == ["authorization", "credential"])
        require(inspect("", "confirm", "rules") == [])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cli", default="privacy-guard")
    parser.add_argument("--program", help="use this executable instead of the reference strategy")
    args = parser.parse_args()
    try:
        check(args.cli, args.program)
    except Exception:
        sys.exit("Strategy v1 check failed")
    print("Strategy v1 checks passed")
