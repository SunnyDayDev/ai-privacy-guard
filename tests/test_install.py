import hashlib
import json
import re
import subprocess
import tempfile
import tomllib
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


class InstallTest(unittest.TestCase):
    def test_release_pins(self):
        version = tomllib.loads((ROOT / "Cargo.toml").read_text())["package"]["version"]
        tag = f"v{version}"
        repo = "SunnyDayDev/ai-privacy-guard"
        plugin = ROOT / "integrations/bb"
        manifest = json.loads((plugin / "package.json").read_text())
        lock = json.loads((plugin / "package-lock.json").read_text())
        for package in [manifest, lock, lock["packages"][""]]:
            self.assertEqual(package["version"], version)
        installer = (ROOT / "install.sh").read_text()
        self.assertIn(f"version={tag}\n", installer)
        self.assertIn(f"https://github.com/{repo}/releases/download/$version", installer)
        self.assertIn(f'git:https://github.com/{repo}.git@$version"', installer)
        readme = (ROOT / "README.md").read_text()
        self.assertIn(f"https://raw.githubusercontent.com/{repo}/{tag}/install.sh", readme)
        self.assertIn(f"https://github.com/{repo}/releases/tag/{tag}", readme)
        self.assertIn(f"git:https://github.com/{repo}.git@{tag} --plugin ai-privacy-guard", readme)
        pins = re.findall(r"ai-privacy-guard(?:\.git@|/|/releases/tag/)(v\d+\.\d+\.\d+)", readme)
        self.assertEqual(set(pins), {tag})
        worker = (ROOT / "docs/worker.md").read_text()
        self.assertIn(f"git clone --branch {tag} --depth 1 https://github.com/{repo}.git", worker)


class InstallerBehavior(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name)
        self.installed = self.home / ".local/bin/privacy-guard"
        self.installed.parent.mkdir(parents=True)
        self.installed.write_text("previous")
        self.script("uname", 'case "$1" in -s) echo Linux;; -m) echo x86_64;; esac')
        self.script("curl", 'for arg do dest=$arg; done\ncp "$HOME/$dest" "$dest"')
        self.script("bb", 'printf "%s\\n" "$@" > "$HOME/bb-args"')
        self.asset = self.home / "privacy-guard-x86_64-unknown-linux-musl"
        self.asset.write_text('#!/bin/sh\n[ "$1" = --version ] || exit 1\ntouch "$HOME/ran"\n')
        self.checksums = self.home / "SHA256SUMS"

    def script(self, name, body):
        path = self.home / name
        path.write_text("#!/bin/sh\nset -eu\n" + body + "\n")
        path.chmod(0o700)

    def install(self, choice="no"):
        return subprocess.run(
            ["/bin/sh", ROOT / "install.sh"], cwd=self.home, capture_output=True,
            env={"HOME": str(self.home), "PATH": f"{self.home}:/usr/bin:/bin",
                 "APG_INSTALL_BB": choice}, timeout=10,
        )

    def write_checksum(self):
        digest = hashlib.sha256(self.asset.read_bytes()).hexdigest()
        self.checksums.write_text(f"{digest}  {self.asset.name}\n")

    def test_bad_release_preserves_previous_binary(self):
        for checksum in ("", "0" * 64 + "  " + self.asset.name):
            self.checksums.write_text(checksum + "\n")
            self.assertNotEqual(self.install("yes").returncode, 0)
            self.assertFalse((self.home / "ran").exists())
            self.assertEqual(self.installed.read_text(), "previous")
        self.asset.write_text("#!/bin/sh\nexit 1\n")
        self.write_checksum()
        self.assertNotEqual(self.install("yes").returncode, 0)
        self.assertEqual(self.installed.read_text(), "previous")
        self.assertFalse((self.home / "bb-args").exists())

    def test_plugin_is_opt_in_and_matches_the_cli_release(self):
        self.write_checksum()
        self.assertEqual(self.install().returncode, 0)
        self.assertTrue((self.home / "ran").exists())
        self.assertEqual(self.installed.read_bytes(), self.asset.read_bytes())
        args = self.home / "bb-args"
        self.assertFalse(args.exists())
        self.assertEqual(self.install("yes").returncode, 0)
        version = tomllib.loads((ROOT / "Cargo.toml").read_text())["package"]["version"]
        self.assertEqual(args.read_text().splitlines(), [
            "plugin", "install", f"git:https://github.com/SunnyDayDev/ai-privacy-guard.git@v{version}",
            "--plugin", "ai-privacy-guard", "--yes",
        ])
