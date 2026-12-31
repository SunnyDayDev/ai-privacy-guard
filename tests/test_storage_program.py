"""Black-box Storage API v1 checks. Override APG_STORAGE_PROGRAM to test a replacement."""
import base64
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
import uuid

from test_storage import PROGRAM, ROOT, StorageHome


def frame(op, **fields):
    return dict(version=1, id=str(uuid.uuid4()), op=op, **fields)


def put(key, data):
    return frame("put", key=key, value=base64.b64encode(data).decode())


class Protocol(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.directory = Path(tmp.name).resolve()

    def run_frames(self, *frames, fail=False, suffix=b""):
        body = b"".join(json.dumps(q).encode() + b"\n" for q in frames) + suffix
        result = subprocess.run([PROGRAM], cwd=self.directory, env={"PATH": "/usr/bin:/bin"},
                                input=body, capture_output=True, timeout=20)
        self.assertEqual(result.returncode != 0, fail)
        self.assertFalse(result.stderr)
        if fail:
            return
        lines = result.stdout.splitlines(keepends=True)
        self.assertEqual(len(lines), len(frames))
        values = []
        for line, req in zip(lines, frames):
            self.assertTrue(len(line) <= 12 * 1024 * 1024 and line.endswith(b"\n"))
            reply = json.loads(line.decode())
            self.assertTrue(set(reply) == {"version", "id", "result"})
            self.assertTrue(type(reply["version"]) is int and reply["version"] == 1)
            self.assertTrue(req["id"] == reply["id"])
            if req["op"] not in ("get", "keys"):
                self.assertIs(reply["result"], True)
            values.append(reply["result"])
        return values[1:-1]

    def tx(self, *ops, create=False, finish="commit"):
        return self.run_frames(frame("begin", create=create), *ops, frame(finish))

    def test_create_commit_abort_disconnect_and_recovery(self):
        get = frame("get", key="item")
        self.run_frames(frame("begin", create=False), fail=True)
        value = bytes(range(256))
        new = put("item", value)
        self.assertEqual(self.tx(get, new, frame("get", key="item"), create=True),
                         [None, True, new["value"]])
        self.run_frames(frame("begin", create=True), fail=True)
        self.tx(put("item", b"new"), finish="abort")
        self.run_frames(frame("begin", create=False), frame("remove", key="item"), fail=True)
        self.assertEqual(self.tx(get), [new["value"]])
        remove = frame("remove", key="item")
        self.assertEqual(self.tx(remove, get), [True, None])
        self.assertEqual(self.tx(remove, get), [True, None])

    def test_order_and_exclusive_paging(self):
        names = [f"a:{i:03d}" for i in range(257)]
        first = frame("keys", prefix="a:", after=None)
        last = frame("keys", prefix="a:", after=names[255])
        ops = [put(k, b"") for k in reversed(names + ["B", "a", "z"])]
        result = self.tx(*ops, first, last, create=True)
        self.assertEqual(result[-2:], [names[:256], names[256:]])
        self.assertEqual(self.tx(frame("keys", prefix="", after=None))[0][:2], ["B", "a"])

    def test_limits_and_malformed_requests_rollback(self):
        key = "~" * 128
        full = put(key, b"x" * (8 * 1024 * 1024))
        self.tx(full, create=True)
        self.assertTrue(self.tx(frame("get", key=key)) == [full["value"]])
        self.tx(frame("remove", key=key))
        for bad in (dict(frame("begin", create=False), version=2),
                    dict(frame("begin", create=False), id="bad"),
                    frame("begin", create=1), frame("unknown")):
            self.run_frames(bad, fail=True)
        for bad in (put("", b""), put("é", b""), put(key + "!", b""),
                    frame("put", key=key, value="***"), frame("get", key=key, extra=[]),
                    frame("keys", prefix="z", after="a"), frame("unknown"),
                    put(key, b"x" * (8 * 1024 * 1024 + 1))):
            self.run_frames(frame("begin", create=False), put(key, b"y"), bad, fail=True)
        for suffix in (b"{", b"\xff\n", b" " * (12 * 1024 * 1024) + b"\n"):
            self.run_frames(frame("begin", create=False), put(key, b"y"), suffix=suffix, fail=True)
        self.assertEqual(self.tx(frame("get", key=key)), [None])


class ProgramFailures(StorageHome):
    """Wrap the example in a disposable provider that injects wire failures."""

    def setUp(self):
        super().setUp()
        self.binary = self.home / "test provider"
        self.select("backend", "plaintext", self.binary)
        self.install()
        self.vault("init", "--plaintext", "--confirm", "backend")
        self.capture()
        self.before = self.vault("list")

    def install(self, fault=""):
        # Faults are injected on the public wire, independently of the schema.
        example = ROOT / "examples/storage/sqlite.py"
        self.binary.write_text(f"""#!/usr/bin/python3 -I
import base64, json, os, subprocess, sys, time, uuid
assert len(sys.argv) == 1 and 'HOME' not in os.environ
with subprocess.Popen([{str(example)!r}], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as db:
    for line in sys.stdin.buffer:
        op = json.loads(line)["op"]
        db.stdin.write(line)
        db.stdin.flush()
        reply = json.loads(db.stdout.readline())
        request_id, result = reply["id"], reply["result"]
        {fault}
        print(json.dumps(dict(id=request_id, version=1, result=result)), flush=True)
        if op in ("commit", "abort"):
            sys.exit(db.wait())
""")
        self.binary.chmod(0o700)

    def test_unavailable_or_incompatible_preserves_state(self):
        self.binary.unlink()
        self.vault("status", code=2)
        ordinary = self.cli("scan", data="token=" + self.marker, code=1)
        self.assertEqual(self.capture(warning=True), ordinary)
        for fault in (
                "sys.exit(2)",
                "print('invalid', flush=True); sys.exit(0)",
                "if op == 'abort': print(json.dumps(reply), flush=True); sys.exit(2)",
                "if op == 'get': reply.pop('result'); print(json.dumps(reply), flush=True); continue",
                "if op == 'keys': result = ['m:' + str(uuid.uuid4())] * 257",
                "print('z' * (12 * 1024 * 1024), flush=True); sys.exit(0)",
                "print(json.dumps(dict(id=request_id, version=2, result=True)), flush=True); sys.exit(0)",
                "request_id = str(uuid.uuid4())",
                "request_id = request_id.replace('-', '')",
                "if op == 'begin': print(json.dumps([1, request_id, result]), flush=True); continue",
                "print(json.dumps(dict(id=request_id, version=1)), flush=True); sys.exit(0)",
                "result = ['wrong-prefix'] if isinstance(result, list) else result",
                "result = result * 2 if isinstance(result, list) else result",
                "result = ['a'] * 257 if isinstance(result, list) else result",
                "result = '***' if isinstance(result, str) else result",
                "result = base64.b64encode(os.urandom(16)).decode() if isinstance(result, str) else result",
                "result = False"):
            self.install(fault)
            self.vault("list", code=2)
        self.install()
        self.assertEqual(self.vault("list"), self.before)

    def test_deadline_and_failure_during_write(self):
        self.install("time.sleep(20)")
        self.vault("status", code=2)
        self.install("if op == 'put': sys.exit(2)")
        self.capture(warning=True)
        self.install()
        self.assertEqual(self.vault("list"), self.before)

    def test_lost_commit_acknowledgement_and_no_logging(self):
        self.install("if op == 'commit': print('provider diagnostic', file=sys.stderr); sys.exit(2)")
        self.capture(warning=True)
        self.install()
        self.assertEqual(len(self.vault("list")["records"]), 2)
