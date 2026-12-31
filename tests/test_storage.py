"""Public CLI checks, also usable with APG_STORAGE_PROGRAM and APG_STORAGE_CLI."""
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
import uuid

ROOT = Path(__file__).resolve().parents[1]
CLI = Path(os.environ.get("APG_STORAGE_CLI", ROOT / "target/debug/privacy-guard")).resolve()
PROGRAM = Path(os.environ.get("APG_STORAGE_PROGRAM", ROOT / "examples/storage/sqlite.py")).resolve()


class StorageHome(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        self.config = self.home / ".config/ai-privacy-guard"
        self.config.mkdir(parents=True, mode=0o700)
        self.settings = self.config / "modules.toml"
        self.env = {"HOME": str(self.home), "PATH": os.environ["PATH"]}
        self.marker = uuid.uuid4().hex

    def select(self, store, protection=None, program=None):
        config = f'[storage]\nstore = {json.dumps(store)}\n'
        if protection:
            config += f'protection = "{protection}"\n'
        if program:
            config += f'backend = "program"\nprogram = {json.dumps(str(program))}\n'
        self.settings.write_text(config)
        self.settings.chmod(0o600)

    def cli(self, *args, data="", code=0, warning=False):
        result = subprocess.run([CLI, *args], input=data, text=True, capture_output=True,
                                cwd=self.home, env=self.env, timeout=20)
        self.assertFalse(self.marker in result.stdout + result.stderr)
        self.assertFalse("provider diagnostic" in result.stdout + result.stderr)
        self.assertEqual(result.returncode, code, args[:2])
        if code == 2:
            self.assertFalse(result.stdout)
            self.assertTrue(result.stderr)
            return None
        self.assertEqual(bool(result.stderr), warning)
        return json.loads(result.stdout)

    def vault(self, *args, **kwargs):
        return self.cli("vault", *args, **kwargs)

    def encrypted(self):
        fingerprint = self.vault("keygen", "--private-key", "key", "--public-key", "pub")["fingerprint"]
        return self.vault("init", "--public-key", "pub", "--confirm", fingerprint)

    def capture(self, warning=False):
        return self.cli("scan", "--record", data="token=" + self.marker, code=1, warning=warning)


class Selection(StorageHome):
    def test_isolate_named_from_legacy(self):
        legacy = self.encrypted()
        self.capture()
        before = self.vault("list")
        self.select("second")
        self.assertEqual(self.vault("status")["status"], "unconfigured")
        self.capture(warning=True)
        self.assertFalse((self.config / "stores").exists())
        self.settings.unlink()
        self.assertEqual(self.vault("status")["id"], legacy["id"])
        self.assertEqual(self.vault("list"), before)


class Lifecycle:
    """Identical behavior expected of the built-in and replacement providers."""

    def test_encrypted_default_and_rotation(self):
        self.select("named", program=self.program)
        initial = self.encrypted()
        self.assertEqual(len(initial["recipients"]), 1)
        self.capture()
        before = self.vault("list")["records"]
        self.assertEqual(len(before), 1)
        target = self.config / "stores/named"
        for path in target.rglob("*"):
            if path.is_file():
                self.assertFalse(self.marker.encode() in path.read_bytes())
        rotated = self.vault("rotate", "--private-key", "key", "--confirm", initial["id"])
        self.assertNotEqual(initial["generation"], rotated["generation"])
        self.assertEqual(self.vault("list")["records"], before)
        self.vault("reset", "--confirm", initial["id"])
        self.assertEqual(self.vault("status")["status"], "unconfigured")

    def test_encrypted_frames_and_concurrent_writers(self):
        self.select("named", program=self.program)
        state = self.encrypted()
        with ThreadPoolExecutor(max_workers=2) as pool:
            list(pool.map(lambda _: self.capture(), range(2)))
        self.assertEqual(len(self.vault("list")["records"]), 2)

        def request(op, params):
            req = dict(version=1, id=str(uuid.uuid4()), op="bb." + op, params=params)
            reply = self.vault("request", data=json.dumps(req))
            self.assertEqual(reply["id"], req["id"])
            self.assertEqual(reply["outcome"], "ok")
            return reply["result"]

        target = dict(vault=state["id"], thread="synthetic", index=0)
        batch = str(uuid.uuid4())
        page = dict(issues=[dict(kind="incomplete", seq=1)], history=[], decisions=[])
        request("stage", dict(target=target, batch=batch, page=page, events=[]))
        self.assertIsNone(request("get", target))
        request("commit", dict(target=dict(target, index=1), batch=batch, tip=1,
                               report=dict(cursor=1, incomplete=True), backfill=False))
        self.assertTrue(request("get", target)["report"]["incomplete"])
        request("forget", target)
        self.assertIsNone(request("get", target))
        self.assertEqual(len(self.vault("list")["records"]), 2)

    def test_explicit_plaintext(self):
        self.select("plain", "plaintext", self.program)
        self.vault("init", "--plaintext", "--confirm", "other", code=2)
        self.vault("init", "--public-key", "pub", "--confirm", "plain", code=2)
        self.assertEqual(self.vault("status")["status"], "unconfigured")
        state = self.vault("init", "--plaintext", "--confirm", "plain")
        self.assertEqual(state["protection"], "plaintext")
        self.assertEqual(state["recipients"], [])
        self.capture()
        self.vault("disable")
        self.capture(warning=True)
        self.vault("enable")
        row, = self.vault("list")["records"]
        self.vault("reveal", row["id"], "--plaintext", code=2)
        preview = self.vault("clear", "--all")
        self.vault("clear", "--confirm", preview["token"])
        self.assertEqual(self.vault("list")["records"], [])
        self.vault("reset", "--confirm", state["id"])
        self.assertEqual(self.vault("status")["status"], "unconfigured")


class BuiltIn(Lifecycle, StorageHome):
    program = None


class Replacement(Lifecycle, StorageHome):
    program = PROGRAM


class Boundaries(StorageHome):
    def test_strict_settings_and_paths(self):
        for name in ("", ".", "..", "Bad", "A", "_x", "-x", "a.b", "тест", "../other", "x/y", "a" * 65):
            self.select(name)
            self.vault("status", code=2)
        self.select("0_" + "a" * 61 + "-")
        self.assertEqual(self.vault("status")["status"], "unconfigured")
        for value in ("", "store = 1", "store = 'x'\nbackend = 'program'",
                      "store = 'x'\nprogram = '/absolute'",
                      "store = 'x'\nbackend = 'program'\nprogram = 'relative'",
                      "store = 'x'\nbackend = 'other'", "store = 'x'\nprotection = false",
                      "store = 'x'\nbackend = {redb = {}}", "store = 'x'\nprotection = {plaintext = {}}",
                      "store = 'x'\nprotection = 'other'", "store = 'x'\nunknown = 1"):
            self.settings.write_text("[storage]\n" + value)
            self.vault("status", code=2)
        self.select("name", "plaintext")
        (self.config / "stores").symlink_to(self.home)
        self.vault("init", "--plaintext", "--confirm", "name", code=2)
        self.assertFalse((self.home / "name").exists())

    def test_switch_and_restore_without_rebinding(self):
        self.select("one")
        state = self.encrypted()
        self.capture()
        self.capture()
        cursor = self.vault("list", "--limit", "1")["next"]
        token = self.vault("clear", "--all")["token"]
        snapshot = self.vault("list")
        rejected = self.home / "different"
        invoked = self.home / "invoked"
        rejected.write_text(f'#!/bin/sh\ntouch "{invoked}"\nexit 2\n')
        rejected.chmod(0o700)
        for protection, path in (("plaintext", None), ("encrypted", rejected)):
            self.select("one", protection, path)
            self.vault("status", code=2)
            self.vault("list", code=2)
            self.vault("reset", "--confirm", state["id"], code=2)
            self.vault("init", "--plaintext", "--confirm", "one", code=2)
            self.capture(warning=True)
        self.assertFalse(invoked.exists())
        self.select("two", "plaintext", PROGRAM)
        second = self.vault("init", "--plaintext", "--confirm", "two")
        self.assertNotEqual(second["id"], state["id"])
        self.assertEqual(self.vault("list")["records"], [])
        self.capture()
        self.vault("clear", "--confirm", token, code=2)
        self.vault("list", "--cursor", cursor, code=2)
        self.vault("reset", "--confirm", state["id"], code=2)
        for program in (None, rejected):
            self.select("two", "plaintext", program)
            self.vault("status", code=2)
        self.assertFalse(invoked.exists())
        self.select("one", "encrypted")
        self.assertEqual(self.vault("list"), snapshot)
        self.vault("clear", "--confirm", token)
        self.select("two", "plaintext", PROGRAM)
        self.assertEqual(len(self.vault("list")["records"]), 1)

    def test_profile_selection_and_tampered_binding(self):
        self.select("abc", "plaintext")
        initial = self.vault("init", "--plaintext", "--confirm", "abc")
        self.capture()
        profile = self.config / "profiles" / "lab"
        profile.mkdir(parents=True)
        named = profile / "modules.toml"
        named.write_bytes(self.settings.read_bytes())
        self.assertEqual(self.cli("--profile", "lab", "vault", "status")["id"], initial["id"])
        named.write_text('[storage]\nstore = "def"')
        self.assertEqual(self.cli("vault", "status", "--profile", "lab")["status"], "unconfigured")
        self.assertEqual(len(self.vault("list")["records"]), 1)
        binding = self.config / "stores/abc/binding"
        valid = binding.read_bytes()
        binding.write_bytes(b'{}')
        self.vault("list", code=2)
        binding.unlink()
        self.vault("status", code=2)
        binding.write_bytes(valid)
        binding.chmod(0o600)
        self.assertEqual(len(self.vault("list")["records"]), 1)

    def test_plaintext_is_deliberate_and_cli_only(self):
        self.vault("init", "--plaintext", "--confirm", "plain", code=2)
        self.select("plain")
        self.vault("init", "--plaintext", "--confirm", "plain", code=2)
        self.select("plain", "plaintext")
        key = self.vault("keygen", "--public-key", "pub", "--private-key", "key")["fingerprint"]
        self.vault("init", "--public-key", "pub", "--confirm", key, code=2)
        self.vault("init", "--public-key", "pub", "--plaintext", "--confirm", "plain", code=2)
        state = self.vault("init", "--plaintext", "--confirm", "plain")
        self.vault("init", "--plaintext", "--confirm", "plain", code=2)
        self.capture()
        self.assertTrue(self.marker.encode() in (self.config / "stores/plain/vault.redb").read_bytes())
        previous = self.vault("list")
        for op in ("status", "list", "bb.get", "bb.stage", "bb.commit", "bb.forget", "clear"):
            params = {"vault": state["id"], "thread": "test", "index": 0} if op.startswith("bb.") else {}
            if op == "clear":
                params = {"vault": state["id"], "scope": {"all": True}}
            frame = dict(version=1, id=str(uuid.uuid4()), op=op, params=params)
            self.vault("request", data=json.dumps(frame), code=2)
        self.vault("reader", data=json.dumps(frame), code=2)
        self.vault("enroll", "--private-key", "key", code=2)
        self.vault("approve", state["id"], "--private-key", "key", "--confirm", key, code=2)
        self.vault("revoke", key, "--private-key", "key", "--confirm", state["id"], code=2)
        self.vault("rotate", "--private-key", "key", "--confirm", state["id"], code=2)
        row = previous["records"][0]
        self.vault("reveal", row["id"], "--private-key", "key", code=2)
        self.vault("reveal", row["id"], "--plaintext", "--vault", state["id"], code=2)
        self.assertEqual(self.vault("list"), previous)

    def test_private_terminal_plaintext_match(self):
        import pty
        import select
        import time

        self.select("plain", "plaintext", PROGRAM)
        self.vault("init", "--plaintext", "--confirm", "plain")
        self.capture()
        row, = self.vault("list")["records"]
        pid, fd = pty.fork()
        if pid == 0:
            try:
                os.close(os.open("/dev/tty", os.O_WRONLY))
            except PermissionError:
                os._exit(77)
            os.chdir(self.home)
            args = ["vault", "reveal", "match:" + row["id"], "--plaintext"]
            os.execve(CLI, [str(CLI), *args], self.env)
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
        self.assertFalse(b"token=" in output)
        self.assertTrue(output.endswith(b"\x1b[?1049l"))
