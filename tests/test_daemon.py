"""CLI lifecycle against a synthetic Docker executable. No model or network."""
import asyncio
import concurrent.futures
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
CLI = Path(os.environ.get("APG_DAEMON_CLI", ROOT / "target/debug/privacy-guard")).resolve()
WORKER = ROOT / "bin/privacy-filter"
sys.path.insert(0, str(ROOT / "engine"))
from service import Service

DOCKER = """#!/usr/bin/env python3
import sys, os
from pathlib import Path
home = Path.home()
if 'context' in sys.argv:
    print('unix:///test.sock')
elif 'inspect' in sys.argv:
    with (home/'inspections').open('a') as f:
        print('checked', file=f)
    safe = not (home/'unsafe').exists() and sys.argv[-1] != 'other'
    print(sys.argv[-1] + ' none none' if safe else 'fake bridge none')
else:
    assert 'exec' in sys.argv
    assert 'UNRELATED_TEST_VARIABLE' not in os.environ
    with (home/'connections').open('a') as f:
        print('opened', file=f)
    os.environ['TEST_TARGET'] = sys.argv[sys.argv.index('-i')+1]
    os.environ['PYTHONPATH'] = str(home) + os.pathsep + str(home/'engine')
    if sys.argv[-2:] == ['privacy-worker', '--stream']:
        os.execv(sys.executable, [sys.executable, '-u', '-c', 'from persistent import STREAM; exec(STREAM)'])
    os.execv(sys.executable, [sys.executable, '-u', '-c', sys.argv[-1]])
"""

BRIDGE = """
from pathlib import Path
import json

WIRE_LIMIT = 4 * 1024 * 1024

class Model:
    def spans(self, text, options, *, profile):
        if options.get("sensitivity") == "sensitive" or self.engine == "second":
            yield 0, len(text), "SECRET"

def exchange(data):
    from detect import process
    if (Path.home()/'slow').exists():
        import time
        time.sleep(1.8 if data == b'ping' else 4.5)
    if data == b'ping':
        return b'ready'
    if (Path.home()/'pause').exists():
        import time
        (Path.home()/'busy').touch()
        time.sleep(10)
    if (Path.home()/'disconnect').exists():
        raise OSError()
    import os
    req = json.loads(data)
    assert 'container' not in req
    model = Model()
    model.engine = req.get("options", {}).get("model", "default")
    if 'options' in req:
        assert os.environ["TEST_TARGET"] in ("vendor", "alternate")
    answer = json.dumps(process(req, model)).encode()
    if (Path.home()/'double').exists():
        return answer + bytes([10]) + answer
    return answer
"""


@unittest.skipUnless(CLI.exists() or "APG_DAEMON_CLI" in os.environ,
                     "build the CLI or set APG_DAEMON_CLI")
class Daemon(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir="/tmp")
        self.addCleanup(tmp.cleanup)
        home = self.home = Path(tmp.name).resolve()
        self.env = dict(HOME=str(home), PATH=f"{home}:{os.environ['PATH']}",
                        UNRELATED_TEST_VARIABLE="ignored", AI_PRIVACY_CONTAINER="test")
        (home / ".local/bin").mkdir(parents=True)
        (home / ".local/bin/privacy-filter").symlink_to(WORKER)
        self.config = home / ".config/ai-privacy-guard/config.toml"
        self.config.parent.mkdir(parents=True)
        fake = home / "docker"
        fake.write_text(DOCKER)
        fake.chmod(0o700)
        (home / "engine").symlink_to(ROOT / "engine")
        (home / "bridge.py").write_text(BRIDGE)
        self.addCleanup(self.command, "daemon", "stop", check=False)

    def command(self, *args, check=True):
        return subprocess.run([CLI, *args], cwd=self.home, env=self.env, input=b"ordinary",
                              capture_output=True, timeout=15, check=check)

    def state(self):
        return json.loads(self.command("status").stdout)["daemon"]

    def scan(self):
        return self.command("scan", "--detector", "model")

    def test_git_only_program_preserves_default_context_transport(self):
        self.config.write_text("daemon=true\n[git_worker]\nprogram='/missing/git-only'\n")
        self.scan()
        self.assertEqual(self.state(), "running")

    def test_program_transport_never_starts_docker(self):
        tool = self.home / "standalone tool"
        tool.write_text("""#!/usr/bin/env python3
import sys, json
req = json.load(sys.stdin)
assert len(sys.argv) == 1 and set(req) == {'version','profile','mode','items','options'}
assert req['options'] == {'language':'ru','threshold':0.75,'flags':[True,False]}
print(json.dumps(dict(version=1, engine_version="1.0.0", policy_version="0"*16,
    status="complete", options=req["options"], items=[dict(id="1",status="complete",findings=[])])))
""")
        tool.chmod(0o700)
        config = f"daemon=true\n[worker]\nprogram='{tool}'\nlanguage='ru'\nthreshold=0.75\nflags=[true,false]\n"
        self.config.write_text(config)
        self.scan()
        self.assertEqual(self.state(), "stopped")
        self.assertFalse((self.home / "inspections").exists())
        self.config.write_text(config+"container='vendor'\n")
        self.assert_scan_failed()
        self.config.write_text("[worker]\nprogram='relative'\n")
        self.assert_scan_failed()

    def test_options_reuse_stream_and_container_switch_reconnects(self):
        self.config.write_text("[worker]\ncontainer='vendor'\n")
        self.command("daemon", "start")
        for name, model, code in (("vendor", "first", 0), ("vendor", "second", 1),
                                  ("alternate", "first", 0), ("alternate", "second", 1)):
            self.config.write_text(f"[worker]\ncontainer='{name}'\nmodel='{model}'\n")
            result = self.command("scan", "--detector", "model", check=False)
            self.assertEqual(result.returncode, code)
        self.assertEqual(len((self.home / "connections").read_text().splitlines()), 2)
        self.config.write_text("[worker]\ncontainer='other'\n")
        self.assert_scan_failed()

    def test_redact_uses_one_selected_model_on_shared_stream(self):
        for model, expected in (("second", b"[SECRET]"), ("first", b"ordinary")):
            self.config.write_text(f"daemon=true\n[worker]\ncontainer='vendor'\nmodel='{model}'\n")
            self.assertEqual(self.command("redact").stdout, expected)
        self.assertEqual((self.home / "connections").read_text().splitlines(), ["opened"])

    def test_decoder_switches_without_restarting(self):
        self.config.write_text("[worker]\ncontainer='vendor'\n")
        self.command("daemon", "start")
        for mode, code in (("precise", 0), ("sensitive", 1), ("balanced", 0)):
            self.config.write_text(f"[worker]\ncontainer='vendor'\nsensitivity='{mode}'\n")
            result = self.command("scan", "--detector", "model", check=False)
            self.assertEqual(result.returncode, code)
        self.assertEqual((self.home / "connections").read_text().splitlines(), ["opened"])

    def test_manual(self):
        self.assertEqual(self.state(), "stopped")
        self.command("daemon", "start")
        self.command("daemon", "start")
        self.assertEqual(self.state(), "running")
        self.scan()
        self.scan()
        request = dict(version=1, mode="redact", profile="mail",
                       items=[dict(id="a", text="ordinary"), dict(id="b", text="📝\n")])
        mail = subprocess.run([WORKER], env=self.env, input=json.dumps(request).encode(),
                              capture_output=True, timeout=5, check=True)
        self.assertEqual(json.loads(mail.stdout)["items"][1]["redacted_text"], "📝\n")
        self.assertEqual((self.home / "connections").read_text().splitlines(), ["opened"])
        self.command("daemon", "kill")
        self.assertEqual(self.state(), "stopped")
        self.command("daemon", "stop")

    def test_autostart(self):
        self.config.write_text("daemon = true\n")
        self.command("scan", "--detector", "rules")
        self.assertEqual(self.state(), "stopped")
        with concurrent.futures.ThreadPoolExecutor(4) as pool:
            list(pool.map(lambda _: self.scan(), range(4)))
        self.assertEqual(self.state(), "running")
        self.assertEqual(len((self.home / "connections").read_text().splitlines()), 1)
        self.command("daemon", "stop")
        self.assertEqual(self.state(), "stopped")
        self.scan()
        self.assertEqual(self.state(), "running")

    def test_profiles_race_for_daemon(self):
        names = ("first", "second")
        for name in names:
            profile = self.config.parent / "profiles" / name
            profile.mkdir(parents=True)
            worker = self.home / name
            (profile / "config.toml").write_text(f"daemon=true\nworker='{worker}'\n")
            worker.write_text("""#!/usr/bin/env python3
import json, os, sys, time
from pathlib import Path
home = Path.home()
name = Path(sys.argv[0]).name
if 'AI_PRIVACY_SERVE_WORKER' in os.environ:
    # Neither client can win the real startup lock until both tried to start.
    (home / ('starting-' + name)).touch()
    until = time.monotonic() + 3
    while not all((home / ('starting-' + n)).exists() for n in ('first', 'second')):
        if time.monotonic() >= until:
            sys.exit(1)
        time.sleep(0.01)
    os.execl(home / '.local/bin/privacy-filter', 'privacy-filter')
assert json.load(sys.stdin)['profile'] == 'context'
with (home / 'one-shot').open('a') as calls:
    print(name, file=calls)
print(json.dumps(dict(version=1, engine_version='1.0.0', policy_version='0'*16,
    status='complete', items=[dict(id='1', status='complete', findings=[])])))
""")
            worker.chmod(0o700)

        def scan(name):
            return self.command("--profile", name, "scan", "--detector", "model",
                                check=False).returncode

        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            self.assertEqual(list(pool.map(scan, names)), [0, 0])
        calls = self.home / "one-shot"
        loser, = calls.read_text().splitlines()
        winner, = set(names) - {loser}
        self.assertEqual(self.command("--profile", loser, "daemon", "start",
                                      check=False).returncode, 2)
        self.assertEqual(scan(loser), 0)
        self.assertEqual(scan(winner), 0)
        self.assertEqual((self.home / "connections").read_text().splitlines(), ["opened"])
        (self.home / "disconnect").touch()
        self.assertEqual(scan(winner), 2)
        self.assertEqual(calls.read_text().splitlines(), [loser, loser])
        (self.home / "disconnect").unlink()
        self.assertEqual(scan(winner), 0)

    def interactive(self, fallback="rules"):
        request = dict(version=1, text="token=" + "SyntheticCanary", mode="model", interactive=True,
                       fallback=fallback)
        start = time.monotonic()
        result = subprocess.run([CLI, "strategy"], input=json.dumps(request).encode(),
                                env=self.env, cwd=self.home, capture_output=True, timeout=8)
        elapsed = time.monotonic() - start
        self.assertGreater(elapsed, 1.7)
        self.assertLess(elapsed, 3.2)
        self.assertFalse(b"SyntheticCanary" in result.stdout + result.stderr)
        if fallback == "rules":
            self.assertEqual(result.returncode, 0)
            reply = json.loads(result.stdout)
            self.assertEqual((reply["status"], reply["coverage"]), ("complete", "rules_fallback"))
            self.assertEqual(reply["decision"], "review")
        else:
            self.assertEqual(result.returncode, 2)
            self.assertEqual(result.stdout, b"")

    def test_interactive_deadline_includes_startup(self):
        worker = self.home / "slow-start"
        worker.write_text("""#!/usr/bin/env python3
import os, time
from pathlib import Path
assert 'AI_PRIVACY_SERVE_WORKER' in os.environ
(Path.home() / 'starting').touch()
time.sleep(7)
""")
        worker.chmod(0o700)
        self.config.write_text(f"daemon=true\nworker='{worker}'\n")
        self.interactive()
        self.assertTrue((self.home / "starting").exists())
        self.assertEqual(self.state(), "stopped")

    def test_regular_scan_preserves_exchange_budget_after_startup(self):
        self.config.write_text("daemon=true\n")
        (self.home / "slow").touch()
        self.scan()
        self.assertEqual(self.state(), "running")

    def listen(self):
        run = self.config.parent / "run"
        run.mkdir(mode=0o700)
        path = run / "guard.sock"
        server = socket.socket(socket.AF_UNIX)
        self.addCleanup(server.close)
        server.settimeout(4)
        server.bind(str(path))
        path.chmod(0o600)
        server.listen()
        return server

    def test_partial_replies_cannot_extend_interactive_deadline(self):
        server = self.listen()
        with concurrent.futures.ThreadPoolExecutor(1) as pool:
            check = pool.submit(self.interactive, "stop")
            with server.accept()[0] as client, client.makefile("rb") as stream:
                client.settimeout(4)
                self.assertEqual(json.loads(stream.readline())["op"], "open")
                client.sendall(b'{"state":"ready"}\n')
                self.assertTrue(stream.readline())
                for _ in range(2):
                    time.sleep(0.8)
                    client.sendall(b" ")
                check.result(timeout=3)
            self.assertFalse((self.home / "connections").exists())

    def test_failed_handshake_never_submits_or_invokes_one_shot(self):
        server = self.listen()
        worker = self.home / "one-shot"
        worker.write_text("#!/bin/sh\ntouch \"$HOME/invoked\"\nexit 1\n")
        worker.chmod(0o700)
        self.config.write_text(f"worker='{worker}'\n")
        for reply in [b'{"state":"error"}', b'{"state":"error","state":"different"}',
                      b'{"state":"ready","state":"ready"}', b'["different"]']:
            with self.subTest(reply=reply), concurrent.futures.ThreadPoolExecutor(1) as pool:
                (self.home / "invoked").unlink(missing_ok=True)
                check = pool.submit(self.assert_scan_failed)
                with server.accept()[0] as client, client.makefile("rb") as stream:
                    client.settimeout(4)
                    self.assertEqual(json.loads(stream.readline())["op"], "open")
                    client.sendall(reply + b"\n")
                    self.assertFalse(stream.read(1))
                check.result(timeout=3)
                self.assertFalse((self.home / "invoked").exists())

    def test_interactive_deadline_includes_one_shot_after_mismatch(self):
        server = self.listen()
        worker = self.home / "slow-one-shot"
        worker.write_text("""#!/usr/bin/env python3
import json, sys, time
from pathlib import Path
json.load(sys.stdin)
(Path.home() / 'invoked').touch()
time.sleep(1.7)
print(json.dumps(dict(version=1, engine_version='1.0.0', policy_version='0'*16,
    status='complete', items=[dict(id='1', status='complete', findings=[])])))
""")
        worker.chmod(0o700)
        self.config.write_text(f"worker='{worker}'\n")
        with concurrent.futures.ThreadPoolExecutor(1) as pool:
            check = pool.submit(self.interactive)
            with server.accept()[0] as client, client.makefile("rb") as stream:
                client.settimeout(4)
                self.assertEqual(json.loads(stream.readline())["op"], "open")
                time.sleep(0.7)
                client.sendall(b'{"state":"different"}\n')
                self.assertFalse(stream.read(1))
            check.result(timeout=3)
            self.assertTrue((self.home / "invoked").exists())

    def test_cli_autostart(self):
        self.command("daemon", "enable")
        self.assertEqual(self.config.stat().st_mode & 0o777, 0o600)
        self.assertTrue(json.loads(self.command("status").stdout)["autostart"])
        self.assertEqual(self.state(), "stopped")
        self.scan()
        self.command("daemon", "disable")
        self.assertEqual(self.state(), "running")
        self.command("daemon", "stop")
        status = json.loads(self.command("daemon", "status").stdout)
        self.assertEqual(status, {"daemon": "stopped", "autostart": False})

    def test_setting_preserves_toml(self):
        old = '# detector\nworker = "/test/daemon = true"\n"daemon" = false # default\n'
        self.config.write_text(old)
        for _ in range(2):
            self.command("daemon", "enable")
        self.assertEqual(self.config.read_text(), old.replace("false", "true"))
        self.command("daemon", "disable")
        self.assertEqual(self.config.read_text(), old)
        self.config.write_text("invalid =")
        self.assertEqual(self.command("daemon", "enable", check=False).returncode, 2)
        self.assertEqual(self.config.read_text(), "invalid =")

    def test_disconnect_and_revalidate(self):
        self.command("daemon", "start")
        (self.home / "disconnect").touch()
        self.assert_scan_failed()
        self.assertEqual(self.state(), "disconnected")
        (self.home / "disconnect").unlink()
        (self.home / "unsafe").touch()
        self.assert_scan_failed()
        (self.home / "unsafe").unlink()
        self.scan()
        self.assertEqual(self.state(), "running")
        self.assertEqual(len((self.home / "inspections").read_text().splitlines()), 3)

    def assert_scan_failed(self):
        result = self.command("scan", "--detector", "model", check=False)
        self.assertEqual(result.returncode, 2)
        self.assertNotIn(b"ordinary", result.stdout + result.stderr)

    def test_mismatch(self):
        self.command("daemon", "start")
        self.env["AI_PRIVACY_CONTAINER"] = "other"
        self.assert_scan_failed()
        self.config.write_text('worker = "/no/such/client"\n')
        self.env["AI_PRIVACY_CONTAINER"] = "test"
        self.assert_scan_failed()

    def test_extra_frame_cannot_satisfy_another_request(self):
        self.command("daemon", "start")
        (self.home / "double").touch()
        self.assert_scan_failed()
        (self.home / "double").unlink()
        self.scan()
        self.assertEqual(len((self.home / "connections").read_text().splitlines()), 2)

    def test_stop_during_inference(self):
        self.command("daemon", "start")
        (self.home / "pause").touch()
        with concurrent.futures.ThreadPoolExecutor(1) as pool:
            scan = pool.submit(self.assert_scan_failed)
            deadline = time.monotonic() + 3
            while not (self.home / "busy").exists():
                self.assertLess(time.monotonic(), deadline)
                time.sleep(0.01)
            self.assertEqual(self.state(), "running")
            self.command("daemon", "kill")
            self.assertEqual(self.state(), "stopped")
            scan.result(timeout=2)

    def test_insecure_directory(self):
        self.config.write_text("daemon = true\n")
        run = self.config.parent / "run"
        run.mkdir()
        run.chmod(0o755)
        self.assertEqual(self.state(), "unavailable")
        self.assert_scan_failed()
        self.assertFalse((self.home / "connections").exists())

    def test_git_review_without_a_terminal(self):
        project = self.home / "project"
        project.mkdir()
        (project / "notes").write_text("ordinary-example-of-a-long-identifier\n")
        for args in (["init", "-q"], ["add", "notes"]):
            subprocess.run(["git", *args], cwd=project, env=self.env, check=True)
        settings = f"daemon = true\ngit_worker = '{WORKER}'\n"
        self.config.write_text(settings)

        def inspect():
            return subprocess.run([CLI, "git", "staged"], env=self.env, cwd=project,
                                  start_new_session=True, input=b"REVIEWED\n",
                                  capture_output=True, timeout=10)

        pending = inspect()
        self.assertEqual(pending.returncode, 1)
        self.assertIn(b"requires review", pending.stderr)
        self.assertNotIn(b"long-identifier", pending.stderr)
        self.config.write_text(settings + f"[git.projects.'{project}']\nweak = 'report'\n")
        self.assertEqual(inspect().returncode, 0)

    def test_shared_policy_with_installed_hooks(self):
        project = self.home / "project"
        project.mkdir()
        self.config.write_text(f"daemon = true\ngit_worker = '{WORKER}'\n")

        def invoke(*args, data=b"", check=True):
            return subprocess.run(args, cwd=project, env=self.env, input=data, timeout=10,
                                  start_new_session=True, capture_output=True, check=check)

        invoke("git", "init", "-q")
        invoke(CLI, "init", "git")
        hooks = project / ".git/hooks"
        policy = project / ".ai-privacy-guard.toml"
        policy.write_text("[git]\nweak = 'report'\n")
        (project / "notes").write_text("ordinary-example-of-a-long-identifier\n")
        invoke("git", "add", "notes", policy.name)
        pending = invoke(hooks / "pre-commit", check=False)
        self.assertEqual(pending.returncode, 1)
        self.assertIn(b"requires review", pending.stderr)
        blob = json.loads(invoke(CLI, "git", "policy").stdout)["blob"]
        invoke(CLI, "git", "policy", "--trust", blob)
        self.assertIn(b"report", invoke(hooks / "pre-commit").stderr)
        invoke("git", "-c", "user.name=Test", "-c", "user.email=test@example.org",
               "commit", "-qm", "test policy")
        tip = invoke("git", "rev-parse", "HEAD").stdout.strip()
        refs = b"refs/heads/topic " + tip + b" refs/heads/topic " + b"0" * len(tip) + b"\n"
        policy.write_text("[git]\nweak = 'block'\n")
        invoke("git", "add", policy.name)
        self.assertIn(b"report", invoke(hooks / "pre-push", "origin", "unused", data=refs).stderr)
        invoke(CLI, "git", "policy", "--revoke")
        retry = invoke(hooks / "pre-push", "origin", "unused", data=refs, check=False)
        self.assertEqual(retry.returncode, 1)
        self.assertIn(b"requires review", retry.stderr)


class Queue(unittest.IsolatedAsyncioTestCase):
    async def test_interactive_priority_and_fifo(self):
        order = []

        class Connection:
            async def exchange(self, req):
                order.append(req["items"][0]["id"])

        service = Service("worker", "container", Connection())
        jobs = [asyncio.create_task(service.submit(dict(
            version=1, profile=profile, mode="scan", items=[dict(id=str(n), text="test")]
        ))) for n, profile in enumerate(["git", "context", "mail", "context"])]
        await asyncio.sleep(0)
        runner = asyncio.create_task(service.process())
        try:
            await asyncio.wait_for(asyncio.gather(*jobs), 2)
            self.assertEqual(order, ["1", "3", "2", "0"])
        finally:
            runner.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await runner
