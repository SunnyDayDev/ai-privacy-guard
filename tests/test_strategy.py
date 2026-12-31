"""Synthetic integration checks for the CLI and its strategy provider boundary."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
CLI = ROOT / "target/debug/privacy-guard"
SAMPLE = ROOT / "examples/strategy/unique.py"
TEXT = "📝 token=" + "SyntheticCanary"


class Strategy(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve()
        self.env = dict(HOME=str(self.home), PATH=os.environ["PATH"])
        self.config = self.home / ".config/ai-privacy-guard"
        self.config.mkdir(parents=True)
        self.modules = self.config / "modules.toml"
        self.bin = self.home / ".local/bin"
        self.bin.mkdir(parents=True)

    def invoke(self, *args, data, code=0):
        reply = subprocess.run([CLI, *args], input=data, capture_output=True,
                               cwd=self.home, env=self.env, timeout=10)
        self.assertNotIn(b"SyntheticCanary", reply.stdout + reply.stderr)
        self.assertEqual(reply.returncode, code)
        if code == 2:
            self.assertTrue(reply.stderr)
            self.assertEqual(reply.stdout, b"")
            return
        return json.loads(reply.stdout)

    def inspect(self, text=TEXT, code=0, **options):
        request = {"version": 1, "text": text, **options}
        return self.invoke("strategy", data=json.dumps(request).encode(), code=code)

    def select(self, path):
        self.modules.write_text(f"[inspection]\nstrategy={json.dumps(str(path))}\n")

    def provider(self, body):
        path = self.bin / "strategy"
        path.write_text("#!/usr/bin/env python3\nimport json, os, sys\n"
                        "request = json.load(sys.stdin)\n" + body + "\n")
        path.chmod(0o700)
        self.select(path)

    def worker(self, predictions):
        hits = [dict(category="SECRET", source="model", rule_id="test", start=a, end=b)
                for a, b in predictions]
        batch = dict(version=1, status="complete", engine_version="1.0.0",
                     policy_version="0" * 16,
                     items=[dict(id="1", status="complete", findings=hits)])
        path = self.bin / "privacy-filter"
        path.write_text("#!/bin/sh\ncat >/dev/null\nprintf '%s' '" + json.dumps(batch) + "'\n")
        path.chmod(0o700)
        return path

    def test_scoped_indexes_cannot_widen_after_selection(self):
        self.env["APG_BB_CONTEXT"] = json.dumps(dict(
            version=1, project="test", plugin="sample", boundary="dispatch",
            operation="startup"))
        (self.config / "bb.toml").write_text("""
version=1
[[bb.exceptions]]
projects=['test']
plugins=['sample']
boundaries=['dispatch']
operations=['startup']
categories=['model_secret']
prefix='Job '
suffix=''
regex=['REF-[0-9]+']
""")
        self.provider("""
assert 'APG_BB_CONTEXT' not in os.environ
assert 'bb' not in request
print(json.dumps(dict(version=1, indexes=[1])))
""")
        for count, expected in [(33, []), (32, [0])]:
            worker = self.worker([(0, 3)] + [(4, 9)] * (count - 1))
            (self.config / "config.toml").write_text(f"worker='{worker}'\n")
            text = "Job " + "REF-1"
            scan = self.invoke("scan", data=text.encode(), code=1)
            self.assertEqual(scan["bb"]["matched"], expected)
            self.assertEqual(self.inspect(text, mode="both")["bb"]["matched"], expected)

    def test_default_and_short_circuit(self):
        scan = self.invoke("scan", data=TEXT.encode(), code=1)
        self.assertEqual(self.inspect(), dict(scan, version=1, mode="configured",
                                               coverage="configured"))
        empty = self.inspect("", mode="confirm")
        self.assertEqual(empty["decision"], "allow")
        self.assertEqual(empty["coverage"], "rules")
        self.assertEqual(self.inspect("Bearer " + "SyntheticCanary", mode="confirm")
                         ["decision"], "block")

    def test_personal_strategy_operates_on_metadata_only(self):
        self.provider("""
assert len(sys.argv) == 1 and 'APG_BB_CONTEXT' not in os.environ
assert request == dict(version=1, mode='configured', keepStrong=True,
                       coverage='configured', findings=[dict(
                       category='credential', decision='review', start=11,
                       end=26, prediction=False)])
print(json.dumps(dict(version=1, indexes=[])))
""")
        self.assertEqual(self.invoke("scan", data=TEXT.encode())["decision"], "allow")
        self.assertEqual(self.inspect()["findings"], [])
        self.modules.unlink()
        self.assertEqual(self.inspect()["decision"], "review")

    def test_strict_request_and_mask_boundaries(self):
        for options in [dict(version=2), dict(unknown=1), dict(mode="off"),
                        dict(mode={"rules": None}), dict(fallback="unknown"),
                        dict(fallback={"rules": None}), dict(keepStrong=1),
                        dict(interactive=None), dict(text="x\0y"), dict(text="Я" * 262145),
                        dict(excluded=[[0, 0]]), dict(excluded=[[1, 4]]),
                        dict(excluded=[[0, 4]]), dict(excluded=[[0, 27]]),
                        dict(text="    ", excluded=[[2, 4], [1, 3]]),
                        dict(text=" " * 32769, excluded=[[i, i+1] for i in range(32769)])]:
            self.inspect(code=2, **options)
        for data in [b'\xff', b'[1,"","configured","stop",true,false,[]]',
                     b'{"version":1,"version":1,"text":""}', b' ' * (4 * 1024 * 1024 + 1)]:
            self.invoke("strategy", data=data, code=2)
        self.worker([(0, 8), (1, 7), (0, 9), (10, 12)])
        hits = self.inspect("[SECRET] x  ", mode="model", excluded=[[10, 12], [0, 8]])
        self.assertEqual([(h["start"], h["end"]) for h in hits["findings"]], [(0, 9)])
        self.env["APG_BB_CONTEXT"] = json.dumps(dict(
            version=1, project="test", plugin="sample", boundary="dispatch",
            operation="startup"))
        self.inspect("[SECRET]", excluded=[[0, 8]], code=2)

    def test_incompatible_provider_or_selection_fails_closed(self):
        for selection in ["strategy='relative'", "strategy=1", "unknown='value'",
                          f"strategy='{self.bin / 'missing'}'"]:
            self.modules.write_text("[inspection]\n" + selection)
            self.inspect(code=2)
        for raw in ['{"version":2,"indexes":[0]}', '[1,[0]]',
                    '{"version":1,"indexes":[0],"unknown":true}',
                    '{"version":1,"version":1,"indexes":[0]}', 'invalid']:
            self.provider(f"print({raw!r})")
            self.inspect(code=2)
        for indexes in [[True], [0, 0], [-1], [1, 0], [2], [0.0], None]:
            self.provider(f"print(json.dumps(dict(version=1, indexes={indexes!r})))")
            self.inspect(TEXT + " password=" + "demo", code=2)
        for bad in ["print('Synthetic' + 'Canary', file=sys.stderr); sys.exit(1)",
                    "print(' ' * 131072 + json.dumps(dict(version=1, indexes=[0])))",
                    "import time; time.sleep(10)"]:
            self.provider(bad)
            self.inspect(fallback="rules", code=2)
        # Isolated scans and agent hooks use their own detector selection.
        self.assertEqual(self.invoke("scan", "--detector", "rules", data=TEXT.encode(),
                                     code=1)["decision"], "review")
        self.assertEqual(self.invoke("hook", "claude", "UserPromptSubmit",
                                     data=b'{"hook_event_name":"UserPromptSubmit","prompt":"clean"}'), {})

    def test_mandatory_evidence_and_explicit_degradation(self):
        self.provider("print(json.dumps(dict(version=1, indexes=[])))")
        strong = "Bearer " + "SyntheticCanary"
        self.inspect(strong, mode="rules", keepStrong=False, code=2)
        self.inspect(strong, mode="confirm", code=2)
        self.inspect(mode="both", fallback="rules", code=2)
        self.worker([])
        self.assertEqual(self.inspect(strong, mode="confirm", keepStrong=False)
                         ["decision"], "allow")
        self.inspect(strong, mode="screen", keepStrong=False, code=2)

    def test_reference_pass_order_and_failure_recovery(self):
        self.worker([])
        reverse = self.inspect(mode="reverse", keepStrong=False)
        self.assertEqual(reverse["coverage"], "model")
        self.assertEqual(reverse["decision"], "allow")
        for mode, coverage in [("reverse", "model_rules"), ("screen", "model_rules"),
                               ("both", "rules_model"), ("confirm", "rules_model")]:
            self.assertEqual(self.inspect(mode=mode)["coverage"], coverage)
        worker = self.worker([(1, 2)])  # bisects a UTF-8 character
        self.inspect(mode="screen", code=2)
        degraded = self.inspect(mode="screen", fallback="rules")
        self.assertEqual(degraded["coverage"], "rules_fallback")
        self.assertEqual(degraded["decision"], "review")
        self.assertEqual(self.inspect("📝", mode="model", fallback="rules")
                         ["coverage"], "rules_fallback")
        (self.config / "config.toml").write_text(f"worker='{worker}'\n")
        self.inspect(mode="configured", fallback="rules", code=2)
        worker.write_text("#!/bin/sh\ncat >/dev/null\nexec sleep 10\n")
        degraded = self.inspect(mode="model", fallback="rules", interactive=True)
        self.assertEqual(degraded["coverage"], "rules_fallback")
        self.worker([(11, 12)])
        self.assertEqual(self.inspect(mode="reverse")["decision"], "review")

    def test_sample_and_reference_share_conformance_checks(self):
        for args in [[], ["--program", SAMPLE]]:
            subprocess.run([sys.executable, ROOT / "contracts/strategy/check.py",
                            "--cli", CLI, *args], check=True, capture_output=True, timeout=60)

    def test_replacement_selects_original_evidence(self):
        # The sample keeps partial overlaps and removes exact duplicates.
        self.worker([(11, 26), (12, 26), (12, 26)])
        self.assertEqual(len(self.inspect(mode="both")["findings"]), 1)
        self.select(SAMPLE)
        selected = self.inspect(mode="both")
        self.assertEqual(selected["coverage"], "rules_model")
        self.assertEqual([(h["category"], h["start"]) for h in selected["findings"]],
                         [("credential", 11), ("model_secret", 12)])
        self.assertEqual(len(self.inspect(mode="model")["findings"]), 2)
        self.assertEqual(len(self.invoke("scan", "--detector", "model",
                                         data=TEXT.encode(), code=1)["findings"]), 3)
        for raw in [b"{}", b"[]", b'{"version":2}', b"x" * (4 * 1024 * 1024 + 1)]:
            result = subprocess.run([SAMPLE], input=raw, env=self.env, cwd=self.home,
                                    capture_output=True, timeout=5)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(result.stdout + result.stderr, b"")


if __name__ == "__main__":
    unittest.main()
