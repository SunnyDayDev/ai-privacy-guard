"""Run against the local isolated model. Only synthetic strings cross the boundary."""
import json
from pathlib import Path
import subprocess

cli = Path(__file__).resolve().parents[1] / "bin/privacy-filter"
for profile in ("mail", "git", "context"):
    text = "test " * 1022 + "🔑 Password: " + "SyntheticCanary123\r\n" + "test " * 50
    for mode in ("redact", "scan"):
        req = dict(version=1, mode=mode, profile=profile, items=[dict(id="1", text=text)])
        run = subprocess.run([cli], input=json.dumps(req).encode(), capture_output=True)
        assert not run.returncode and b"SyntheticCanary" not in run.stdout + run.stderr
        answer = json.loads(run.stdout)
        assert answer["status"] == "complete"
        item, = answer["items"]
        assert bool(item["findings"])
        assert ("redacted_text" in item) == (mode == "redact")
        print(profile, mode, "OK")
