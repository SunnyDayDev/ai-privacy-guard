"""Use the published Reader API checks with a real Guard and disposable homes."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
CONTRACT = ROOT / "contracts/reader"
CLI = Path(os.environ.get("APG_READER_CLI", ROOT / "target/debug/privacy-guard")).resolve()
sys.path.insert(0, str(ROOT))
from contracts.reader import check


class ReaderContract(unittest.TestCase):
    def run_checks(self, *args, success=True):
        run = subprocess.run(
            [sys.executable, CONTRACT / "check.py", "--cli", CLI, *args],
            capture_output=True, timeout=120,
        )
        self.assertEqual(run.returncode, 0 if success else 1)
        if success:
            self.assertTrue(run.stdout.startswith(b"Reader API v1"))
            self.assertFalse(run.stderr)
        else:
            self.assertFalse(run.stdout)
            self.assertTrue(run.stderr == b"Reader API v1 check failed\n")

    def test_file_reader_and_wire_probe(self):
        self.run_checks()

    def test_swapped_transport_rejects_mismatched_and_excessive_replies(self):
        with tempfile.TemporaryDirectory() as tmp:
            host = check.Host(CLI, tmp)
            point = host.target_point()

            def mismatched(data):
                reply = check.decode(host.exchange(data))
                reply["id"] = host.vault
                return check.encode(reply)

            for exchange in (mismatched, lambda _: b" " * (check.LIMIT + 1)):
                with self.assertRaises(ValueError):
                    check.probe(exchange, host.vault, point)
            self.assertEqual(len(host.command("status")["recipients"]), 1)

    def test_no_success_or_diagnostics_from_incompatible_client(self):
        with tempfile.TemporaryDirectory() as tmp:
            adapter = Path(tmp) / "incompatible"
            adapter.write_text("#!/bin/sh\necho unexpected >&2\necho '{}'\n")
            adapter.chmod(0o700)
            self.run_checks("--client", adapter, success=False)

    @unittest.skipUnless(sys.platform == "darwin" or os.environ.get("APG_READER_CLIENT"),
                         "Supply APG_READER_CLIENT or run the software-key reference on macOS")
    def test_authorization_client(self):
        if client := os.environ.get("APG_READER_CLIENT"):
            self.run_checks("--client", Path(client).resolve())
            return
        with tempfile.TemporaryDirectory() as tmp:
            adapter = Path(tmp) / "reader"
            subprocess.run(
                ["swiftc", "-target", os.uname().machine + "-apple-macosx14.0",
                 "-module-cache-path", Path(tmp) / "modules",
                 ROOT / "integrations/apple/Sources/Reader/VaultReader.swift",
                 CONTRACT / "Probe.swift", "-o", adapter],
                check=True, timeout=120,
            )
            self.run_checks("--client", adapter)


if __name__ == "__main__":
    unittest.main()
