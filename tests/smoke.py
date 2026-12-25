"""Run against the local isolated model. Only synthetic strings cross the boundary."""
from argparse import ArgumentParser
import json
from pathlib import Path
import subprocess

cli = Path(__file__).resolve().parents[1] / "bin/privacy-filter"
parser = ArgumentParser()
parser.add_argument("--container", default="ai-privacy-guard-filter")
parser.add_argument("--engine", choices=("openai", "kordon"), default="openai")
args = parser.parse_args()
kordon = args.engine == "kordon"
canary = "SyntheticCanary123"
profiles = ("git", "context") if kordon else ("mail", "git", "context")
for profile in (*profiles, "mask"):
    text = "test " * 1022 + "🔑 Password: " + canary + "\r\n" + "test " * 50
    for mode in ("redact", "scan"):
        req = dict(version=1, mode=mode, profile=profile, items=[dict(id="1", text=text)])
        req.update(container=args.container, options=dict(model="privacy-guard-" + args.engine))
        run = subprocess.run([cli], input=json.dumps(req).encode(), capture_output=True)
        assert not run.returncode and b"SyntheticCanary" not in run.stdout + run.stderr
        answer = json.loads(run.stdout)
        assert answer["options"] == req["options"]
        assert answer["status"] == "complete"
        item, = answer["items"]
        assert bool(item["findings"])
        assert ("redacted_text" in item) == (mode == "redact")
        print(profile, mode, "OK")

if kordon:
    # A rule hit alone would let a disconnected classifier pass the long-input test.
    prefix = "Password: "
    for preset in ("precise", "balanced", "sensitive"):
        req = dict(version=1, mode="scan", profile="context", container=args.container,
                   options=dict(model="privacy-guard-kordon", sensitivity=preset),
                   items=[dict(id="1", text=prefix + canary)])
        run = subprocess.run([cli], input=json.dumps(req).encode(), capture_output=True)
        assert not run.returncode and b"SyntheticCanary" not in run.stdout + run.stderr
        item, = json.loads(run.stdout)["items"]
        assert any(hit["source"] == "model" and hit["rule_id"] == "privacy-guard-kordon.secret"
                   and (hit["start"], hit["end"]) == (len(prefix), len(prefix + canary)) for hit in item["findings"])
        print("model", preset, "OK")
