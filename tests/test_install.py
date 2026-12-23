import json
import re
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
