"""Synthetic deployments through real pipes and Unix sockets. No model dependencies."""
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
DEMO = ROOT / "examples/model-transport/predict.py"
CLI = ROOT / "target/debug/privacy-guard"
sys.path.insert(0, str(ROOT / "engine"))
sys.path.insert(0, str(ROOT / "examples/local-model"))
from adapter import Demo
import bridge
from model_api import infer
import program
from protocol import decoded, encoded, verify
from server import Handler, Server, reply
import worker


def batch(*texts, name="local-demo", profile="mask"):
    return dict(version=1, mode="redact", profile=profile,
                options=dict(model=name, case_sensitive=False),
                items=[dict(id=str(i), text=text) for i, text in enumerate(texts)])


class Deployments(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir="/tmp")
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.routes = self.home / "routes.json"
        self.env = {"HOME": str(self.home), "PATH": os.environ["PATH"], "UNRELATED_TEST_VARIABLE": "1"}
        self.launcher = self.home / "worker"
        args = [sys.executable, str(ROOT / "engine/worker.py"), "--stdio", "--routes", str(self.routes)]
        self.launcher.write_text("#!/bin/sh\nexec " + shlex.join(args) + "\n")
        self.launcher.chmod(0o700)

    def run_program(self, *args, data=b"", success=True):
        response = subprocess.run(args, input=data, capture_output=True, timeout=15,
                                  cwd=self.home, env=self.env)
        self.assertEqual(response.returncode, 0 if success else 1)
        self.assertFalse(b"canary" in response.stdout + response.stderr)
        return response

    def serve(self, path, dispatch):
        service = Server(str(path), Handler)
        self.addCleanup(service.server_close)
        service.dispatch = dispatch
        thread = threading.Thread(target=service.serve_forever, args=(0.01,), daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(service.shutdown)

    def program(self, body):
        path = self.home / "model bridge"
        path.write_text(f"#!{sys.executable}\n" + body)
        path.chmod(0o700)
        return str(path)

    def configure(self, **models):
        self.routes.write_bytes(encoded(dict(version=1, models=models)))

    def test_select_program_for_mask(self):
        program = self.program("""
import json, os, sys
assert len(sys.argv) == 1 and os.getcwd() == "/"
assert "UNRELATED_TEST_VARIABLE" not in os.environ
q = json.load(sys.stdin)
assert set(q) == {"version", "model", "profile", "options", "text"}
assert q["version"] == 1 and q["profile"] == "context" and q["model"] == "local-demo"
assert q["options"] == {"case_sensitive": False}
spans = [[3, 13, "SECRET"]] if q["text"].startswith("Я") else []
print(json.dumps(dict(version=1, status="complete", model=q["model"], options=q["options"], spans=spans)))
""")
        self.configure(**{"local-demo": {"program": program}})
        req = batch("Я demo_value demo@example.org", "hello")
        with patch.dict(os.environ, self.env):
            result = worker.process(req, routes=worker.load_routes(self.routes))
        verify(req, result)
        first, second = result["items"]
        self.assertEqual(first["redacted_text"], "Я [SECRET] [EMAIL]")
        self.assertEqual(first["findings"][0]["rule_id"], "local-demo.secret")
        self.assertEqual(second["redacted_text"], "hello")

    def test_equivalent_inline_socket_and_executable_deployments(self):
        path = self.home / "provider.sock"
        self.serve(path, lambda query: infer(query, Demo()))
        self.assertEqual(bridge.exchange(b"ping", path), b"ready")
        self.configure(**{"local-demo": {"socket": str(path)}})
        socket_routes = worker.load_routes(self.routes)
        self.configure(**{"local-demo": {"program": str(DEMO)}})
        program_routes = worker.load_routes(self.routes)
        self.routes.write_text("invalid after startup")
        for profile in ("context", "mail", "git", "mask"):
            req = batch("Я demo_value 🎟 DEMO_VALUE", "", "a@example.org", profile=profile)
            expected = worker.process(req, Demo())
            with ThreadPoolExecutor(2) as pool:
                answers = pool.map(lambda routes: worker.process(req, routes=routes),
                                   [socket_routes, program_routes])
                for answer in answers:
                    verify(req, answer)
                    self.assertEqual(answer, expected)
        self.run_program(sys.executable, ROOT / "contracts/model/check.py",
                         "--model", "local-demo", "--socket", path)

    def test_legacy_default_and_alternating_routes_share_the_worker_socket(self):
        class Legacy(Demo):
            engine = "privacy-guard-openai"

        model = self.home / Legacy.engine / "model.sock"
        model.parent.mkdir()
        self.serve(model, lambda query: infer(query, Legacy()))
        req = batch("Я DEMO_VALUE", profile="mail")
        del req["options"]
        with patch("model_api.ROOT", self.home):
            expected = worker.process(req)
        self.assertNotIn("options", expected)
        self.assertEqual(expected["items"][0]["findings"][0]["rule_id"], "opf.secret")
        self.configure(**{Legacy.engine: {"socket": str(model)}, "local-demo": {"program": str(DEMO)}})
        routes = worker.load_routes(self.routes)
        path = self.home / "worker.sock"
        self.serve(path, lambda request: worker.process(request, routes=routes))
        other = batch("demo_value")
        for item, answer in ((req, expected), (other, worker.process(other, Demo())), (req, expected)):
            self.assertEqual(decoded(bridge.exchange(encoded(item), path)), answer)

    def test_route_configuration_is_bounded_and_exclusive(self):
        target = {"program": str(DEMO)}
        good = encoded(dict(version=1, models={"local-demo": target}))
        link = self.home / "link"
        link.symlink_to(self.routes)
        self.routes.write_bytes(good.ljust(worker.ROUTE_LIMIT))
        self.assertIn("local-demo", worker.load_routes(self.routes))
        for path in (link, self.home, self.home / "missing", "relative"):
            with self.assertRaises((ValueError, OSError)):
                worker.load_routes(path)
        for raw in (b"\xff", good.ljust(worker.ROUTE_LIMIT + 1), good + good,
                    good.replace(b'"version":1', b'"version":1,"version":1'),
                    good.replace(b'"version":1', b'"version":true'),
                    good.replace(b'"version":1', b'"version":2'),
                    good.replace(b'"version":1', b'"version":1,"other":0')):
            self.routes.write_bytes(raw)
            with self.assertRaises((ValueError, OverflowError)):
                worker.load_routes(self.routes)
        for models in ({}, {"../bad": target}, {"x": {}}, {"x": {"program": "relative"}},
                       {"x": {"socket": None}}, {"x": {"host": "/invalid"}},
                       {"x": {"socket": "/socket", **target}}, {"x": {"program": "/x\x00"}}):
            self.configure(**models)
            with self.assertRaises(ValueError):
                worker.load_routes(self.routes)

    def test_requests_cannot_supply_a_route_or_fall_back_to_a_socket(self):
        self.configure(**{"local-demo": {"program": str(self.home / "missing")}})
        routes = worker.load_routes(self.routes)
        req = batch("DEMO_VALUE")
        self.assertEqual(worker.process(batch(), routes=routes)["items"], [])
        with patch("model_api.exchange") as fallback:
            for invalid in (req, batch("DEMO_VALUE", name="not-listed"), dict(req, program=str(DEMO)),
                            dict(req, options={"model": "local-demo", "program": str(DEMO)})):
                response, code = reply(encoded(invalid), lambda item: worker.process(item, routes=routes))
                self.assertEqual(code, 1)
                self.assertEqual(decoded(response)["items"], [])
            fallback.assert_not_called()

    def test_failure_after_an_item_never_returns_partial_results_or_diagnostics(self):
        path = self.program("""
import json, sys
q = json.load(sys.stdin)
answer = dict(version=1, model=q["model"], status="complete", options=q["options"], spans=[])
if q["text"].startswith("Я"):
    print(q["text"], file=sys.stderr)
    answer["spans"] = [[0, 2, "SECRET"], [1, 2, "SECRET"]]
print(json.dumps(answer))
""")
        self.configure(**{"local-demo": {"program": path}})
        req = batch("a@example.org", "Я canary")
        failure = self.run_program(self.launcher, data=encoded(req), success=False)
        self.assertFalse(failure.stderr)
        self.assertEqual(decoded(failure.stdout)["items"], [])
        self.configure(**{"local-demo": {"program": str(DEMO)}})
        valid = batch("Я demo_value")
        verify(valid, decoded(self.run_program(self.launcher, data=encoded(valid)).stdout))
        for raw in (encoded(valid) * 2, b"\xff", b" " * (bridge.WIRE_LIMIT + 1)):
            self.assertEqual(decoded(self.run_program(self.launcher, data=raw, success=False).stdout)["status"],
                             "error")

    def test_reject_ambiguous_failed_and_excessive_program_output(self):
        valid = encoded(dict(version=1, model="local-demo", status="complete",
                             options={"case_sensitive": False}, spans=[]))
        for response, code in ((valid, 1), (valid * 2, 0), (valid + b"\xff", 0), (b"", 0),
                               (valid.replace(b"false", b"0"), 0),
                               (valid.replace(b'"version":1', b'"version":2,"version":1'), 0)):
            path = self.program(f"import sys\nsys.stdin.read()\n"
                                f"sys.stdout.buffer.write({response!r})\nsys.exit({code})")
            self.configure(**{"local-demo": {"program": path}})
            routes = worker.load_routes(self.routes)
            with self.assertRaises((ValueError, program.Rejected)):
                worker.process(batch("canary"), routes=routes)
        path = self.program("import sys\nsys.stdout.buffer.write(b'x' * (4 * 1024 * 1024 + 1))")
        with self.assertRaises(OverflowError):
            program.exchange(path, b"{}")
        with self.assertRaises(OverflowError):
            program.exchange(path, b"x" * (bridge.WIRE_LIMIT + 1))

    def test_timeout_covers_blocked_stdin_stdout_and_exit(self):
        for before in ("", "sys.stdin.read()", "sys.stdin.read(); os.close(1)"):
            path = self.program(f"import sys, os, time\n{before}\ntime.sleep(10)\n")
            with self.assertRaises(TimeoutError):
                program.exchange(path, b"x" * bridge.WIRE_LIMIT, timeout=0.25)

    def test_pipe_limits_are_inclusive_without_a_duplex_deadlock(self):
        path = self.program("""
import sys
size = 4 * 1024 * 1024
sys.stdout.buffer.write(b"y" * size)
sys.stdout.buffer.flush()
assert len(sys.stdin.buffer.read()) == size
""")
        self.assertEqual(len(program.exchange(path, b"x" * bridge.WIRE_LIMIT)), bridge.WIRE_LIMIT)

    def test_demo_program_checks_options_and_case_before_predicting(self):
        self.configure(**{"local-demo": {"program": str(DEMO)}})
        routes = worker.load_routes(self.routes)
        req = batch("Я demo_value DEMO_VALUE")
        req["options"].pop("case_sensitive")
        result = worker.process(req, routes=routes)
        self.assertEqual(result["items"][0]["redacted_text"], "Я demo_value [SECRET]")
        for extra in ({"case_sensitive": 1}, {"unknown": True}):
            with self.assertRaises(program.Rejected):
                worker.process(dict(req, options={**req["options"], **extra}), routes=routes)

    def test_reusable_checks_accept_reference_and_replacement_and_fail_safely(self):
        self.configure(**{"local-demo": {"program": str(DEMO)}})
        model = [sys.executable, ROOT / "contracts/model/check.py", "--model", "local-demo", "--program"]
        check = [sys.executable, ROOT / "contracts/worker/check.py", "--profile", "mask", "--program"]
        self.run_program(*model, DEMO, "--options-stdin", data=encoded(dict(case_sensitive=False)))
        self.run_program(*check, ROOT / "examples/local-model/adapter.py")
        self.run_program(*check, self.launcher, "--options-stdin", data=encoded(batch()["options"]))
        invalid = self.program('import sys\nsys.stdin.read()\nprint("canary")\n')
        for suite, provider in ((model, DEMO), (check, ROOT / "examples/local-model/adapter.py")):
            self.run_program(*suite, invalid, success=False)
            for raw in (b"null", b"{}" + b" " * 16383, b'{"a":1,"a":2}'):
                self.run_program(*suite, provider, "--options-stdin", data=raw, success=False)

    @unittest.skipUnless(CLI.exists(), "build the CLI first")
    def test_owner_selects_replacement_from_personal_worker_table(self):
        config = self.home / ".config/ai-privacy-guard"
        config.mkdir(parents=True)
        self.configure(**{"local-demo": {"program": str(DEMO)}})
        for path in (ROOT / "examples/local-model/adapter.py", self.launcher):
            (config / "config.toml").write_text(
                f'[worker]\nprogram = {json.dumps(str(path))}\nmodel = "local-demo"\ncase_sensitive = false\n')
            answer = self.run_program(CLI, "redact", data="Я demo_value".encode())
            self.assertEqual(answer.stdout.decode().strip(), "Я [SECRET]")
