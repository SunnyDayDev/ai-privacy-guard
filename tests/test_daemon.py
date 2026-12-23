"""CLI lifecycle against a synthetic Docker executable. No model or network."""
import asyncio
import concurrent.futures
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
CLI = ROOT / "target/debug/privacy-guard"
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
    print('fake none none' if safe else 'fake bridge none')
else:
    assert 'exec' in sys.argv and '-c' in sys.argv
    assert 'UNRELATED_TEST_VARIABLE' not in os.environ
    with (home/'connections').open('a') as f:
        print('opened', file=f)
    os.environ['PYTHONPATH'] = str(home) + os.pathsep + str(home/'engine')
    os.execv(sys.executable, [sys.executable, '-u', '-c', sys.argv[-1]])
"""

BRIDGE = """
from pathlib import Path
from detect import process
import json

WIRE_LIMIT = 4 * 1024 * 1024

class Model:
    def spans(self, text):
        return []

def exchange(data):
    if data == b'ping':
        return b'ready'
    if (Path.home()/'pause').exists():
        import time
        (Path.home()/'busy').touch()
        time.sleep(10)
    if (Path.home()/'disconnect').exists():
        raise OSError()
    answer = json.dumps(process(json.loads(data), Model())).encode()
    if (Path.home()/'double').exists():
        return answer + bytes([10]) + answer
    return answer
"""


@unittest.skipUnless(CLI.exists(), "build the CLI with cargo test first")
class Daemon(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir="/tmp")
        self.addCleanup(tmp.cleanup)
        home = self.home = Path(tmp.name).resolve()
        self.env = dict(os.environ, HOME=str(home), PATH=f"{home}:{os.environ['PATH']}",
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
