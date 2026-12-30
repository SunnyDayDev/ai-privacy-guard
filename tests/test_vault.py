"""Integration boundaries with disposable homes, private keys and terminals."""
import json
import os
from pathlib import Path
import pty
import select
import subprocess
import tempfile
import time
import unittest
import uuid

CLI = Path(__file__).resolve().parents[1] / "target/debug/privacy-guard"


class Vault(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        self.env = dict(os.environ, HOME=str(self.home))
        self.marker = uuid.uuid4().hex
        self.fingerprint = self.keys("reader")
        self.vault("init", "--public-key", "reader.pub", "--confirm", self.fingerprint)

    def cli(self, *args, text="", code=0):
        proc = subprocess.run([CLI, *args], input=text, capture_output=True,
                              text=True, env=self.env, cwd=self.home, timeout=20)
        self.assertFalse(self.marker in proc.stdout + proc.stderr)
        self.assertEqual(proc.returncode, code, args[0])
        return json.loads(proc.stdout) if proc.stdout else None

    def vault(self, *args, **kwargs):
        return self.cli("vault", *args, **kwargs)

    def keys(self, name):
        return self.vault("keygen", "--public-key", name + ".pub",
                          "--private-key", name + ".key")["fingerprint"]

    def capture(self):
        self.cli("scan", "--record", text="token=" + self.marker, code=1)
        return self.vault("list")["records"][0]

    def test_terminal_only(self):
        row = self.capture()
        args = ["reveal", row["id"], "--private-key", "reader.key"]
        self.assertIsNone(self.vault(*args, code=2))
        self.reveal(args)
        self.assertTrue(self.vault("status")["recipients"][0]["verified"])

    def reveal(self, args):
        pid, fd = pty.fork()
        if pid == 0:
            try:
                os.close(os.open("/dev/tty", os.O_WRONLY))
            except PermissionError:
                os._exit(77)
            os.chdir(self.home)
            os.execve(CLI, [str(CLI), "vault", *args], self.env)
        output = bytearray()
        try:
            until = time.monotonic() + 16
            while time.monotonic() < until and select.select([fd], [], [], 16)[0]:
                try:
                    block = os.read(fd, 4096)
                except OSError:
                    break
                if not block:
                    break
                output.extend(block)
        finally:
            os.close(fd)
            _, status = os.waitpid(pid, 0)
        if status == 77 << 8:
            self.skipTest("Controlling terminal access denied")
        self.assertEqual(status, 0)
        self.assertTrue(self.marker.encode() in output)
        self.assertTrue(output.endswith(b"\x1b[?1049l"))

    def test_multiple_writers_and_missing_metadata_key(self):
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(lambda _: self.capture(), range(4)))
        rows = self.vault("list")["records"]
        self.assertEqual(len({r["id"] for r in rows}), 4)
        root = self.home / ".config/ai-privacy-guard/vault"
        slot = next(root.glob("meta-*"))
        slot.write_bytes(os.urandom(32))
        self.assertIsNone(self.vault("list", code=2))
        slot.unlink()
        self.assertIsNone(self.vault("status", code=2))

    def test_enrollment(self):
        new = self.keys("second")
        row = self.capture()
        state = self.vault("status")
        self.assertEqual(len(state["recipients"]), 1)
        self.vault("enroll", "--private-key", "second.key", "--vault", str(uuid.uuid4()), code=2)
        pending = self.vault("enroll", "--private-key", "second.key", "--vault", state["id"])
        self.assertEqual(pending["fingerprint"], new)
        self.assertEqual(len(self.vault("status")["recipients"]), 1)
        args = ["approve", pending["request"], "--private-key", "reader.key", "--confirm"]
        self.vault(*args, self.fingerprint, code=2)
        self.vault(*args, new)
        self.vault(*args, new, code=2)
        self.assertEqual(len(self.vault("status")["recipients"]), 2)
        self.vault("enroll", "--private-key", "second.key", "--vault", state["id"], code=2)
        self.vault("reader", text=json.dumps({"version":1,"id":str(uuid.uuid4()),"op":"clear","params":{}}), code=2)

        self.reveal(["reveal", row["id"], "--vault", state["id"], "--private-key", "second.key"])

    def test_scoped_cleanup(self):
        a = self.capture()
        self.capture()
        b, = (r for r in self.vault("list")["records"] if r["id"] != a["id"])
        self.vault("clear", code=2)
        self.vault("clear", "--older-than", "0", code=2)
        self.vault("clear", "--session", a["session"], "--all", code=2)
        self.assertEqual(self.vault("clear", "--older-than", "1")["count"], 0)
        first = self.vault("clear", "--session", a["session"])
        self.assertEqual(first["count"], 1)
        self.assertEqual(len(self.vault("list")["records"]), 2)
        self.vault("clear", "--confirm", first["token"])
        self.vault("clear", "--confirm", first["token"], code=2)
        self.assertEqual(self.vault("list")["records"], [b])
        stale = self.vault("clear", "--all")
        self.capture()
        self.vault("clear", "--confirm", stale["token"], code=2)
        full = self.vault("clear", "--all")
        self.vault("clear", "--confirm", full["token"])
        self.assertEqual(self.vault("list")["records"], [])
        self.assertEqual(self.vault("status")["status"], "enabled")

    def test_rotation_and_reset(self):
        self.capture()
        state = self.vault("status")
        old = self.vault("list")["records"]
        new = self.keys("next")
        self.vault("rotate", "--private-key", "next.key", "--confirm", state["id"], code=2)
        self.assertEqual(self.vault("status"), state)
        self.vault("rotate", "--private-key", "reader.key", "--confirm", state["id"])
        self.assertNotEqual(self.vault("status")["generation"], state["generation"])
        self.assertEqual(self.vault("list")["records"], old)
        self.vault("revoke", self.fingerprint, "--private-key", "reader.key", "--confirm", state["id"], code=2)
        self.vault("rotate", "--private-key", "reader.key", "--replace-with", "next.pub",
                   "--replacement-key", "next.key", "--confirm", new)
        self.vault("rotate", "--private-key", "reader.key", "--confirm", state["id"], code=2)
        self.vault("rotate", "--private-key", "next.key", "--confirm", state["id"])
        self.assertEqual(self.vault("list")["records"], old)
        self.vault("reset", "--confirm", str(uuid.uuid4()), code=2)
        self.assertEqual(self.vault("reset")["id"], state["id"])
        self.vault("reset", "--confirm", state["id"])
        self.assertEqual(self.vault("status")["status"], "unconfigured")

    def test_interrupted_rotation(self):
        # The second slot is synced before publishing the replacement.
        # Removing the process before or after commit must still leave a readable generation.
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(max_workers=2) as pool:
            list(pool.map(lambda _: self.capture(), range(10)))
        root = self.home / ".config/ai-privacy-guard/vault"
        initial = self.vault("status")
        retained = self.vault("list")["records"]
        args = ["rotate", "--private-key", "reader.key", "--confirm", initial["id"]]
        proc = subprocess.Popen([CLI, "vault", *args], env=self.env, cwd=self.home,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            until = time.monotonic() + 10
            while proc.poll() is None and time.monotonic() < until:
                if len(list(root.glob("meta-*"))) > 1:
                    proc.kill()
                    break
        finally:
            proc.wait(timeout=10)
        self.assertEqual(self.vault("list")["records"], retained)
        self.vault(*args)
        self.assertEqual(self.vault("list")["records"], retained)
        self.assertEqual(len(list(root.glob("meta-*"))), 1)

    def test_revoke(self):
        new = self.keys("second")
        self.capture()
        state = self.vault("status")
        pending = self.vault("enroll", "--private-key", "second.key")
        self.vault("approve", pending["request"], "--private-key", "reader.key", "--confirm", new)
        self.vault("revoke", new, "--private-key", "reader.key", "--confirm", state["id"])
        self.assertEqual(len(self.vault("status")["recipients"]), 1)
        self.vault("rotate", "--private-key", "second.key", "--confirm", state["id"], code=2)
        self.vault("rotate", "--private-key", "reader.key", "--confirm", state["id"])

    def test_write_limit_and_disconnected_reader(self):
        import resource
        import signal
        self.capture()
        state = self.vault("status")
        retained = self.vault("list")["records"]

        def deny_file_growth():
            signal.signal(signal.SIGXFSZ, signal.SIG_IGN)
            resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))

        proc = subprocess.run([CLI, "vault", "rotate", "--private-key", "reader.key",
                               "--confirm", state["id"]], env=self.env, cwd=self.home,
                              preexec_fn=deny_file_growth, capture_output=True, timeout=20)
        self.assertNotEqual(proc.returncode, 0)
        self.assertEqual(self.vault("status"), state)
        self.assertEqual(self.vault("list")["records"], retained)
        # Truncate a frame at the reader boundary. No authorization can survive it.
        self.vault("reader", text='{"version":1,"id":', code=2)
        self.assertEqual(self.vault("status"), state)
        self.vault("rotate", "--private-key", "reader.key", "--confirm", state["id"])
        self.assertEqual(self.vault("list")["records"], retained)

    def test_staged_import_is_invisible_and_deletion_fences_stale_writes(self):
        vault = self.vault("status")["id"]
        target = dict(vault=vault, thread="synthetic", index=0)
        batch = str(uuid.uuid4())

        def request(op, params, code=0):
            return self.vault("request", code=code, text=json.dumps(
                dict(version=1, id=str(uuid.uuid4()), op="bb." + op, params=params)))

        page = dict(issues=[dict(kind="incomplete", seq=1)], history=[], decisions=[])
        stage = dict(target=target, batch=batch, page=page, events=[])
        request("stage", stage)
        self.assertIsNone(request("get", target)["result"])
        request("forget", target)
        request("commit", dict(target=dict(target, index=1), batch=batch, tip=1,
                               report=dict(cursor=1, incomplete=True), backfill=False), 2)
        request("stage", stage, 2)
