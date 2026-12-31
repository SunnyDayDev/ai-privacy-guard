"""Public Configuration API v1 and its consumers, using synthetic data only."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
CLI = Path(os.environ.get("APG_CONFIGURATION_CLI", ROOT / "target/debug/privacy-guard")).resolve()
PROGRAM = Path(os.environ.get("APG_CONFIGURATION_PROGRAM", ROOT / "examples/configuration/provider.py")).resolve()
LIMIT = 256 * 1024
SETTINGS = {"daemon": True, "ignore": {"presets": ["placeholder"]}, "git": {"weak": "block"}}
MARKER = "Synthetic" + "Canary"


class Home(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir="/tmp")
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        self.repo = self.home / "repo"
        self.repo.mkdir()
        self.env = {"HOME": str(self.home), "PATH": os.environ["PATH"], "GIT_CONFIG_NOSYSTEM": "1"}
        self.config = self.home / ".config/ai-privacy-guard"
        self.config.mkdir(parents=True)
        self.modules = self.config / "modules.toml"
        self.toml = self.config / "config.toml"
        self.settings = self.config / "config.json"

    def cli(self, *args, data="", code=0):
        result = subprocess.run([CLI, *args], input=data, text=True, capture_output=True,
                                cwd=self.repo, env=self.env, start_new_session=True, timeout=6)
        self.assertFalse(MARKER in result.stdout + result.stderr)
        self.assertEqual(result.returncode, code)
        if code == 2:
            self.assertFalse(result.stdout)
            self.assertTrue(result.stderr)
        return result.stdout

    def git(self, *args):
        subprocess.run(["git", *args], cwd=self.repo, env=self.env, check=True,
                       capture_output=True, timeout=6)

    def program(self, path):
        self.modules.write_text('[configuration]\nprovider="program"\nprogram=' + json.dumps(str(path)))


class Selection(Home):
    def test_json_is_selected_and_read_only(self):
        original = "daemon = false # kept\n"
        self.toml.write_text(original)
        self.modules.write_text('[configuration]\nprovider="json"')
        self.settings.write_text(json.dumps(SETTINGS))
        self.assertTrue(json.loads(self.cli("daemon", "status"))["autostart"])
        self.cli("scan", data="password=CHANGE_ME")
        self.assertEqual(self.cli("redact", data="password=CHANGE_ME"), "password=[PASSWORD]")
        for action in ("enable", "disable"):
            self.cli("daemon", action, code=2)
        self.assertEqual(self.toml.read_text(), original)
        self.assertEqual(self.settings.read_text(), json.dumps(SETTINGS))

    def test_only_implicit_default_can_be_missing(self):
        self.cli("scan")
        profile = self.config / "profiles/lab"
        profile.mkdir(parents=True)
        args = ("--profile", "lab")
        self.cli(*args, "scan", code=2)
        self.cli(*args, "daemon", "enable", code=2)
        self.assertFalse((profile / "config.toml").exists())
        self.modules.write_text('[configuration]\nprovider="toml"')
        self.cli("scan", code=2)
        self.cli("daemon", "enable", code=2)
        self.assertFalse(self.toml.exists())
        self.modules.unlink()
        self.cli("daemon", "enable")
        original = self.toml.read_text()
        self.assertEqual(original, "daemon = true\n")
        self.cli(*args, "scan", code=2)
        selected = profile / "config.toml"
        selected.write_text("# retained\ndaemon = true # flag\n[git]\nweak='block'\n")
        self.cli(*args, "daemon", "disable")
        self.assertEqual(selected.read_text(), "# retained\ndaemon = false # flag\n[git]\nweak='block'\n")
        self.assertEqual(self.toml.read_text(), original)
        (profile / "modules.toml").write_text('[configuration]\nprovider="json"')
        self.cli(*args, "scan", code=2)
        (profile / "config.json").write_text("{}")
        self.cli(*args, "scan")

    def test_failures_preserve_account_mode(self):
        self.cli("mode", "notify")
        self.toml.write_text("")
        for selection in ("", "provider='other'", "provider='toml'\nx=1",
                          "provider='json'\nprogram='/wrong'", "provider='program'",
                          "provider='program'\nprogram='relative'", "provider='program'\nprogram='/unavailable'"):
            self.modules.write_text("[configuration]\n" + selection)
            self.cli("scan", data=MARKER, code=2)
            self.cli("daemon", "enable", code=2)
            self.assertIsNone(json.loads(self.cli("daemon", "status"))["autostart"])
        self.assertEqual(self.cli("mode"), "notify\n")
        payload = json.dumps({"hook_event_name": "UserPromptSubmit", "prompt": MARKER})
        notice = json.loads(self.cli("hook", "codex", "UserPromptSubmit", data=payload))
        self.assertIn("incomplete", notice["systemMessage"])
        self.assertNotIn("decision", notice)

    def test_autostart_rejects_linked_parents_even_for_no_op(self):
        self.toml.write_text("daemon = false\n")
        real = self.home / "other"
        self.config.rename(real)
        self.config.symlink_to(real, target_is_directory=True)
        for action in ("disable", "enable"):
            self.cli("daemon", action, code=2)
        self.assertEqual(self.toml.read_text(), "daemon = false\n")

    def test_file_boundaries(self):
        for provider, file, empty in (("toml", self.toml, b""), ("json", self.settings, b"{}")):
            self.modules.write_text(f'[configuration]\nprovider="{provider}"')
            file.write_bytes(empty.ljust(LIMIT))
            self.cli("scan")
            self.cli("daemon", "enable", code=2)
            self.assertEqual(file.stat().st_size, LIMIT)
            for bad in (empty.ljust(LIMIT + 1), b"\xff"):
                file.write_bytes(bad)
                self.cli("scan", code=2)
            file.unlink()
            file.symlink_to(self.modules)
            self.cli("scan", code=2)
            file.unlink()
            os.mkfifo(file)
            self.cli("scan", code=2)
            self.cli("daemon", "disable", code=2)

    def test_strict_settings(self):
        self.modules.write_text('[configuration]\nprovider="json"')
        for bad in (
            "[]", "null", "{}{}", '{"daemon":true,"daemon":false}', '{"ignore":{"regex":null}}',
            '{"worker":{"program":"/demo","n":1,"n":2}}', '{"git":{"projects":{"/tmp":[]}}}',
            '{"profiles":["strict","deep"]}', '{"gitleaks_rules":{"rules":[["id","value"]]}}',
            '{"worker":{"container":"c","n":9223372036854775808}}',
            '{"worker":{"container":"c","n":-9223372036854775809}}',
            '{"worker":{"container":"c","n":9999999999999999999999999999}}',
            '{"profiles":{"model":{"strict":{}}}}', '{"git":{"weak":{"review":[]}}}',
            '{"ignore":{"presets":[{"placeholder":{}}]}}',
        ):
            self.settings.write_text(bad)
            self.cli("scan", "--detector", "rules", code=2)
        for settings in (
            {"configuration": {}}, {"mode": "notify"}, {"daemon": 1}, {"worker": "relative"},
            {"gitleaks": "relative"}, {"worker": {"container": "c", "program": "/x"}},
            {"git_worker": {"program": "relative"}}, {"git_worker": {"container": "--bad"}},
            {"git_worker": {"container": "c", "x": "a" * 16377}},
            {"worker": {"program": "/x", "nested": [[[[[[[[True]]]]]]]]}},
            {"ignore": {"regex": [MARKER, ".*"]}}, {"ignore": {"presets": ["unknown"]}},
            {"profiles": {"model": "bad"}}, {"gitleaks_rules": {"enable": []}},
        ):
            self.settings.write_text(json.dumps(settings))
            self.cli("scan", "--detector", "rules", code=2)
        for value in ("a" * 16376, [[[[[[[True]]]]]]], -(2**63), 2**63 - 1, 1e30, '"' + "9" * 40):
            self.settings.write_text(json.dumps({"worker": {"container": "c", "x": value}}))
            self.cli("scan", "--detector", "rules")

    def script(self, body, name="provider with spaces"):
        path = self.home / name
        path.write_text("#!/usr/bin/env python3\nimport json, os, sys\n" + body)
        path.chmod(0o700)
        return path

    def test_program_is_private_once_per_inspection_and_read_only(self):
        calls = self.home / "calls"
        path = self.script("""
assert len(sys.argv) == 1 and os.getcwd() == "/"
assert not {"APG_BB_CONTEXT", "EXAMPLE_MARKER", "GIT_CONFIG_NOSYSTEM"}.intersection(os.environ)
assert json.load(sys.stdin) == {"version":1,"operation":"load"}
with open(os.environ["HOME"] + "/calls", "a") as log:
    log.write(".")
print(json.dumps({"version":1,"settings":{"daemon":True}}))
""")
        self.program(path)
        self.env["EXAMPLE_MARKER"] = MARKER
        self.env["APG_BB_CONTEXT"] = MARKER
        payload = json.dumps({"hook_event_name": "PreToolUse", "tool_input": {"arg": MARKER}})
        self.assertEqual(json.loads(self.cli("hook", "codex", "PreToolUse", data=payload)), {})
        self.assertEqual(calls.read_text(), ".")
        for action in ("enable", "disable"):
            self.cli("daemon", action, code=2)
        self.assertEqual(calls.read_text(), ".")
        self.assertFalse(self.toml.exists())

    def test_program_failure_and_recovery(self):
        valid = b'{"version":1,"settings":{}}'
        self.toml.write_text("")
        for response in (
            valid.ljust(LIMIT + 1), b"", b"\xff", valid + valid, b'{"version":1}',
            b'{"version":true,"settings":{}}', b'{"version":1.0,"settings":{}}',
            b'{"version":2,"settings":{}}', b'{"version":1,"settings":[]}',
            b'{"version":1,"settings":{"git_worker":null}}',
            b'{"version":1,"version":1,"settings":{}}', b'{"version":1,"settings":{},"x":1}',
            b'{"version":1,"settings":{"ignore":{"regex":[".*"]}}}',
        ):
            self.program(self.script('sys.stdout.buffer.write(' + repr(response) + ')'))
            self.cli("scan", data=MARKER, code=2)
        for failure in ("sys.exit(1)", "import time; time.sleep(20)",
                        "if os.fork() == 0:\n    import time\n    time.sleep(20)"):
            self.program(self.script(f'print({MARKER!r},file=sys.stderr)\n'
                                     f'print({valid.decode()!r},flush=True)\n{failure}\n'))
            self.cli("scan", data=MARKER, code=2)
        self.program(self.script(f"sys.stdout.buffer.write({valid!r}.ljust({LIMIT}))"))
        self.cli("scan")

    def test_provider_name_must_be_a_string(self):
        self.toml.write_text("daemon = false\n")
        self.settings.write_text("{}")
        program = self.script('open(os.environ["HOME"] + "/ran", "w").close()\n'
                              'print(json.dumps({"version":1,"settings":{}}))')
        for tag in ("{toml={}}", "{json={}}", "{program={}}\nprogram=" + json.dumps(str(program)),
                    '["toml"]', "true", "1"):
            with self.subTest(tag=tag.splitlines()[0]):
                self.modules.write_text("[configuration]\nprovider=" + tag)
                self.cli("scan", data=MARKER, code=2)
                self.assertIsNone(json.loads(self.cli("daemon", "status"))["autostart"])
                self.cli("daemon", "enable", code=2)
                self.assertEqual(self.toml.read_text(), "daemon = false\n")
                self.assertFalse((self.home / "ran").exists())

    def test_worker_objects_and_unique_keys(self):
        worker = self.script('json.load(sys.stdin)\n'
                             'sys.stdout.write(open(os.environ["HOME"] + "/reply").read())', "worker")
        self.toml.write_text(f"[worker]\nprogram='{worker}'\n"
                             "active=true\nlayers=[{name='first', n=1}, {name='second', n=2}]\n")
        reply = self.home / "reply"
        options = {"layers": [{"name": "first", "n": 1}, {"name": "second", "n": 2}], "active": True}
        hit = {"category": "EMAIL", "source": "model", "rule_id": "id", "start": 0, "end": 1}
        item = {"id": "1", "status": "complete", "findings": [hit]}
        batch = {"version": 1, "status": "complete", "engine_version": "1.0.0",
                 "policy_version": "0"*16, "options": options, "items": [item]}
        raw = json.dumps(batch)
        for label, bad in {
            "batch sequence": json.dumps(list(batch.values())),
            "item sequence": json.dumps(dict(batch, items=[list(item.values())])),
            "finding sequence": json.dumps(dict(batch, items=[dict(item, findings=[list(hit.values())])])),
            "options sequence": json.dumps(dict(batch, options=list(options.values()))),
            "batch duplicate": raw.replace('"version":', '"version":1,"version":'),
            "repeated options": raw.replace('"options":', '"options":{},"options":'),
            "item duplicate": raw.replace('"id":', '"id":"1","id":'),
            "finding duplicate": raw.replace('"end":', '"end":1,"end":'),
            "options duplicate": raw.replace('"active":', '"active":false,"active":'),
            "nested duplicate": raw.replace('"n": 1', '"n":1,"n":1'),
            "escaped duplicate": raw.replace('"name":', r'"na\u006de":"other","name":'),
            "option array order": json.dumps(dict(batch, options=dict(options, layers=options["layers"][::-1]))),
        }.items():
            reply.write_text(bad)
            with self.subTest(case=label):
                self.cli("scan", data=MARKER, code=2)
                self.cli("redact", data=MARKER, code=2)
        # Reordering members never changes identity. Email is eligible for
        # masking but outside this inspection's credential categories.
        for valid in (raw, json.dumps(batch, sort_keys=True)):
            reply.write_text(valid)
            self.assertEqual(json.loads(self.cli("scan", data=MARKER))["decision"], "allow")
            self.assertEqual(self.cli("redact", data="abc"), "[EMAIL]bc")

    def test_equivalent_worker_options_and_git_policy(self):
        self.git("init", "-q")
        worker = self.script("""
request = json.load(sys.stdin)
assert request["options"] == {"x": [1, "two", True, {"ratio": 0.5}]}
hit = {"category":"SECRET","source":"model","rule_id":"test","start":0,"end":1}
print(json.dumps({"version":1,"engine_version":"1.0.0","policy_version":"0"*16,
    "options":request["options"],"status":"complete",
    "items":[{"id":"1","status":"complete","findings":[hit]}]}))
""", "worker")
        settings = {"worker": {"program": str(worker), "x": [1, "two", True, {"ratio": 0.5}]},
                    "git": {"projects": {str(self.repo): {"weak": "block"}}}}
        self.toml.write_text(f"[worker]\nprogram='{worker}'\nx=[1,'two',true,{{ratio=0.5}}]\n"
                             f"[git.projects.'{self.repo}']\nweak='block'\n")
        self.settings.write_text(json.dumps(settings))
        baseline = self.cli("scan", data="example", code=1)
        self.assertEqual(json.loads(baseline)["findings"][0]["category"], "model_secret")
        self.assertEqual(json.loads(self.cli("git", "policy"))["effective"], "block")
        self.modules.write_text('[configuration]\nprovider="json"')
        self.assertEqual(self.cli("scan", data="example", code=1), baseline)
        self.assertEqual(json.loads(self.cli("git", "policy"))["effective"], "block")
        self.program(self.script(f'print(json.dumps({{"version":1,"settings":{settings!r}}}))'))
        self.assertEqual(self.cli("scan", data="example", code=1), baseline)
        self.assertEqual(json.loads(self.cli("git", "policy"))["effective"], "block")

    def test_project_authority_and_limits(self):
        self.git("init", "-q")
        self.modules.write_text('[configuration]\nprovider="json"')
        policy = self.repo / ".ai-privacy-guard.toml"
        for source in ("snapshot", "worktree"):
            self.settings.write_text(json.dumps({"git": {"weak": "block", "policy_source": source}}))
            policy.write_text("[git]\nweak='report'".ljust(16384))
            self.git("add", policy.name)
            info = json.loads(self.cli("git", "policy"))
            self.assertEqual(info["effective"], "block" if source == "snapshot" else "report")
            if source == "snapshot":
                trusted = json.loads(self.cli("git", "policy", "--trust", info["blob"]))
                self.assertEqual(trusted["effective"], "report")
            for bad in (" " * 16385, "[configuration]\nprovider='program'", "worker='/demo'"):
                policy.write_text(bad)
                self.git("add", policy.name)
                self.cli("git", "policy", code=2)
                self.cli("scan", code=2)

    def test_git_binds_source_profile_program_and_options(self):
        self.git("init", "-q")
        (self.repo / "notes").write_text("password=" + MARKER)
        self.git("add", "notes")
        worker = self.script("""
request = json.load(sys.stdin)
print(json.dumps({"version":1,"engine_version":"1.0.0","policy_version":"0"*16,
    "options":request["options"],"status":"complete",
    "items":[{"id":"1","status":"complete","findings":[]}]}))
""", "worker")
        self.toml.write_text(f"[git_worker]\nprogram='{worker}'\nx=1\n")
        settings = {"git_worker": {"program": str(worker), "x": 1}}

        def review(*args):
            self.cli(*args, "git", "staged", code=1)
            request, = json.loads(self.cli("git", "reviews"))
            self.assertFalse(request["approved"])
            self.cli("git", "approve", request["id"])
            return request["id"]

        ids = {review()}
        self.settings.write_text(json.dumps(settings))
        self.modules.write_text('[configuration]\nprovider="json"')
        ids.add(review())
        for name in ("first", "second"):
            self.program(self.script(f'print(json.dumps({{"version":1,"settings":{settings!r}}}))', name))
            ids.add(review())
        settings["git_worker"]["x"] = 2
        self.program(self.script(f'print(json.dumps({{"version":1,"settings":{settings!r}}}))', "second"))
        ids.add(review())
        for name in ("one", "two"):
            profile = self.config / "profiles" / name
            profile.mkdir(parents=True)
            (profile / "modules.toml").write_text(self.modules.read_text())
            ids.add(review("--profile", name))
        self.assertEqual(len(ids), 7)
        self.cli("--profile", "two", "git", "staged")


class ProviderContract(Home):
    """Run this class unchanged with an independent, synthetic provider."""

    def test_requests(self):
        checker = ROOT / "contracts/configuration/check.py"

        def run(program):
            return subprocess.run([sys.executable, checker, "--program", program, "--cli", CLI],
                                  capture_output=True, cwd=self.home, env=self.env, timeout=35)

        self.assertEqual(run(PROGRAM).returncode, 0)
        alternate = self.home / "replacement"
        alternate.write_text("""#!/usr/bin/env python3
import json, sys
data = sys.stdin.buffer.read(1025)
try:
    pairs = json.loads(data.decode(), object_pairs_hook=list)
    if len(data) > 1024 or len(pairs) != 2 or type(dict(pairs).get("version")) is not int:
        sys.exit(1)
    if dict(pairs) != {"operation":"load", "version":1}:
        sys.exit(1)
except (TypeError, ValueError):
    sys.exit(1)
print('{"version":1,"settings":{"profiles":{"model":"strict"}}}')
""")
        alternate.chmod(0o700)
        self.assertEqual(run(alternate).returncode, 0)
        invalid = self.home / "incompatible"
        invalid.write_text("#!/usr/bin/env python3\\nprint('invalid response')\\n")
        invalid.chmod(0o700)
        result = run(invalid)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stderr.strip(), b"Configuration API v1 check failed")

    def test_cli(self):
        self.program(PROGRAM)
        self.cli("scan", data="password=CHANGE_ME")
        self.cli("scan", data="password=" + MARKER, code=1)
        self.assertTrue(json.loads(self.cli("daemon", "status"))["autostart"])
        self.git("init", "-q")
        self.assertEqual(json.loads(self.cli("git", "policy"))["effective"], "block")


if __name__ == "__main__":
    unittest.main()
