"""Black-box replacements through public contracts. All state is disposable."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
CLI = ROOT / "target/debug/privacy-guard"


class Assembly(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        self.profile = self.home / ".config/ai-privacy-guard/profiles/trial"
        self.profile.mkdir(parents=True)
        self.modules = self.profile / "modules.toml"
        self.routes = self.home / "routes.json"
        self.routes.write_text(json.dumps({
            "version": 1,
            "models": {"local-demo": {"program": str(ROOT / "examples/model-transport/predict.py")}},
        }))
        worker = self.script("worker", f"""
import os, sys
os.execv(sys.executable, [sys.executable, {str(ROOT / 'engine/worker.py')!r},
                           '--stdio', '--routes', {str(self.routes)!r}])
""")
        settings = {"worker": {"program": str(worker), "model": "local-demo", "case_sensitive": False}}
        (self.profile / "config.json").write_text(json.dumps(settings))
        self.base = f"""
version = 1
[configuration]
provider = "json"
[storage]
store = "trial"
backend = "program"
program = {json.dumps(str(ROOT / 'examples/storage/sqlite.py'))}
protection = "plaintext"
"""
        self.modules.write_text(self.base)
        self.call("vault", "init", "--plaintext", "--confirm", "trial")

    def script(self, name, body):
        path = self.home / name
        path.write_text(f"#!{sys.executable}\n{body}")
        path.chmod(0o700)
        return path

    def call(self, *args, profile=True, code=0, warning=False):
        prefix = ["--profile", "trial"] if profile else []
        check = args[0] == "scan"
        text = "Я demo_value" if check else ""
        result = subprocess.run([CLI, *prefix, *args], input=text, text=True, capture_output=True,
                                cwd=self.home, env={"HOME": str(self.home), "PATH": os.environ["PATH"]},
                                timeout=15)
        self.assertEqual(result.returncode, code)
        self.assertFalse("demo_value" in result.stdout + result.stderr)
        self.assertEqual(bool(result.stderr), warning or code == 2)
        if code == 2:
            self.assertFalse(result.stdout)
            return
        return json.loads(result.stdout)

    def test_change_mid_inspection_keeps_selected_store(self):
        replacement = self.base.replace('store = "trial"', 'store = "another"')
        strategy = self.script("choose", f"""
from pathlib import Path
import json, sys
q = json.load(sys.stdin)
assert q["version"] == 1 and len(q["findings"]) == 1 and "text" not in q
Path({str(self.modules)!r}).write_text({replacement!r})
print(json.dumps(dict(version=1, indexes=[0])))
""")
        self.modules.write_text(self.base + f'[inspection]\nstrategy={json.dumps(str(strategy))}\n')
        hit, = self.call("scan", "--record", code=1)["findings"]
        self.assertEqual((hit["start"], hit["end"]), (3, 13))
        self.assertEqual(self.call("vault", "status")["status"], "unconfigured")
        self.assertEqual(self.call("scan", "--record", code=1, warning=True)["decision"], "review")
        self.assertEqual(self.call("scan", profile=False)["decision"], "allow")
        self.modules.write_text(self.base)
        row, = self.call("vault", "list")["records"]
        self.assertEqual((row["start"], row["end"]), (3, 13))

    def test_strategy_keeps_unselected_neighbors_out_of_context(self):
        (self.profile / "config.json").write_text("{}")
        strategy = self.script("choose", """
import json, sys
assert len(json.load(sys.stdin)["findings"]) == 2
print(json.dumps(dict(version=1, indexes=[0])))
""")
        self.modules.write_text(self.base + f'[inspection]\nstrategy={json.dumps(str(strategy))}\n')
        selected, omitted = "DemoAlphaOne", "DemoBravoTwo"
        text = f"token={selected}\npassword={omitted}\nagain {omitted}"
        def execute(args, data):
            result = subprocess.run([CLI, "--profile", "trial", *args], input=data, text=True,
                                    cwd=self.home, env={"HOME": str(self.home), "PATH": os.environ["PATH"]},
                                    capture_output=True, timeout=15)
            self.assertFalse(any(value in result.stdout + result.stderr for value in (selected, omitted)))
            return json.loads(result.stdout)
        self.assertEqual(len(execute(["scan", "--record"], text)["findings"]), 1)
        self.assertEqual(len(self.call("vault", "list")["records"]), 1)
        directory = self.home / ".config/ai-privacy-guard/stores/trial/data"
        stored = b"".join(p.read_bytes() for p in directory.rglob("*") if p.is_file())
        self.assertTrue(selected.encode() in stored)
        self.assertFalse(omitted.encode() in stored)
        reply = execute(["strategy"], json.dumps({"version": 1, "text": text}))
        self.assertIs(reply.get("withholdContext"), True)

    def test_no_history_for_incomplete_inspection(self):
        original = self.routes.read_text()
        self.routes.write_text('{"version":2,"models":{}}')
        self.call("scan", "--record", code=2)
        self.routes.write_text(original)
        self.assertEqual(self.call("vault", "list")["records"], [])
        self.call("scan", "--record", code=1)
        self.assertEqual(len(self.call("vault", "list")["records"]), 1)


if __name__ == "__main__":
    unittest.main()
