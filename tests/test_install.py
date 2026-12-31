import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


class InstallTest(unittest.TestCase):
    def test_legacy_default_is_independent_of_source_versions(self):
        tag = "v0.5.0"
        repo = "SunnyDayDev/ai-privacy-guard"
        readme = (ROOT / "README.md").read_text()
        self.assertIn(f"https://raw.githubusercontent.com/{repo}/{tag}/install.sh", readme)
        self.assertIn(f"https://github.com/{repo}/releases/tag/{tag}", readme)
        self.assertIn(f"git:https://github.com/{repo}.git@{tag} --plugin ai-privacy-guard", readme)


class InstallerBehavior(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name)
        self.installed = self.home / ".local/bin/privacy-guard"
        self.installed.parent.mkdir(parents=True)
        self.installed.write_text("previous")
        self.script("uname", 'case "$1" in -s) echo Linux;; -m) echo x86_64;; esac')
        self.script("curl", """
for arg do
  case "$arg" in
    https://github.com/SunnyDayDev/ai-privacy-guard/releases/download/*)
      url=${arg#*/download/} ;;
  esac
  dest=$arg
done
echo "$url" >> "$HOME/downloads"
case "$url" in
  v0.5.0/*) cp "$HOME/${url#*/}" "$dest" ;;
  *) cp "$HOME/$url" "$dest" ;;
esac""")
        self.script("bb", 'printf "%s\\n" "$@" > "$HOME/bb-args"')
        self.asset = self.home / "privacy-guard-x86_64-unknown-linux-musl"
        self.asset.write_text('#!/bin/sh\n[ "$1" = --version ] || exit 1\ntouch "$HOME/ran"\n')
        self.checksums = self.home / "SHA256SUMS"

    def script(self, name, body):
        path = self.home / name
        path.write_text("#!/bin/sh\nset -eu\n" + body + "\n")
        path.chmod(0o700)

    def install(self, choice="no", *, script=None, **versions):
        return subprocess.run(
            ["/bin/sh"], input=script if script is not None else (ROOT / "install.sh").read_bytes(),
            cwd=self.home, capture_output=True,
            env={"HOME": str(self.home), "PATH": f"{self.home}:/usr/bin:/bin",
                 "APG_INSTALL_BB": choice, **versions}, timeout=10,
        )

    def write_checksum(self):
        digest = hashlib.sha256(self.asset.read_bytes()).hexdigest()
        self.checksums.write_text(f"{digest}  {self.asset.name}\n")

    def release(self, role, pin, **changes):
        release = self.home / f"{role}-v{pin}"
        release.mkdir(exist_ok=True)
        cli = {"cli": 1, "vault": 1, "strategy": 1}
        manifest = dict(schema=1, component=role, version=pin, optional={},
                        provides=cli if role == "cli" else {"bb": 1},
                        requires={} if role == "cli" else cli)
        manifest.update(changes)
        metadata = release / "component.json"
        metadata.write_text(json.dumps(manifest))
        if role == "cli":
            binary = release / self.asset.name
            binary.write_text(self.asset.read_text() + f"echo privacy-guard {pin}\n")
        self.checksum_release(release)
        return release

    def checksum_release(self, release):
        (release / "SHA256SUMS").write_text("".join(
            f"{hashlib.sha256(file.read_bytes()).hexdigest()}  {file.name}\n"
            for file in release.iterdir() if file.name != "SHA256SUMS"
        ))

    def test_select_independent_versions_by_contract(self):
        cli = self.release("cli", "1.2.3")
        self.release("bb", "2.0.0-rc.1")
        result = self.install("yes", APG_CLI_VERSION="1.2.3", APG_BB_VERSION="2.0.0-rc.1")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.installed.read_bytes(), (cli / self.asset.name).read_bytes())
        self.assertEqual((self.home / "bb-args").read_text().splitlines(), [
            "plugin", "install", "git:https://github.com/SunnyDayDev/ai-privacy-guard.git@bb-v2.0.0-rc.1",
            "--plugin", "ai-privacy-guard", "--yes",
        ])

    def test_generated_assets_work_together_from_a_pipe(self):
        self.script("cargo", """
mkdir -p target/"$5"/release
version=$(awk -F '"' '/^version =/ {print $2; exit}' Cargo.toml)
printf '#!/bin/sh\\necho privacy-guard %s\\n' "$version" > target/"$5"/release/privacy-guard
""")

        def package(component, *args):
            tag = subprocess.check_output(
                [sys.executable, ROOT / "bin/component-release", component, self.home, *args],
                env={"HOME": str(self.home), "PATH": f"{self.home}:/usr/bin:/bin"},
                text=True, timeout=10,
            )
            return self.home / tag.strip()

        cli = package("cli", "--target", "x86_64-unknown-linux-musl")
        plugin = package("bb")
        script = (package("installer") / "install.sh").read_bytes()
        self.assertNotEqual(self.install(script=script.rstrip()[:-1]).returncode, 0)
        self.assertFalse((self.home / "downloads").exists())
        result = self.install("yes", script=script,
                              APG_CLI_VERSION=cli.name.removeprefix("cli-v"),
                              APG_BB_VERSION=plugin.name.removeprefix("bb-v"))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(f"@{plugin.name}", (self.home / "bb-args").read_text())
        self.assertEqual((cli / self.asset.name).read_bytes(), self.installed.read_bytes())

    def test_legacy_cli_cannot_offer_strategy(self):
        self.write_checksum()
        self.release("bb", "2.0.0")
        result = self.install("yes", APG_BB_VERSION="2.0.0")
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((self.home / "bb-args").exists())
        self.assertEqual(self.installed.read_text(), "previous")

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
        self.assertEqual(args.read_text().splitlines(), [
            "plugin", "install", "git:https://github.com/SunnyDayDev/ai-privacy-guard.git@v0.5.0",
            "--plugin", "ai-privacy-guard", "--yes",
        ])

    def test_skip_bb_ignores_its_pin_and_needs_no_python_for_legacy(self):
        self.write_checksum()
        self.script("python3", "exit 1")
        self.assertEqual(self.install(APG_BB_VERSION="invalid").returncode, 0)
        (self.home / "bb").unlink()
        self.assertEqual(self.install("yes", APG_BB_VERSION="invalid").returncode, 0)
        self.assertFalse((self.home / "bb-args").exists())
        self.assertNotIn("bb-", (self.home / "downloads").read_text())

    def test_invalid_pin_never_reaches_downloader_or_diagnostics(self):
        for version in ("", "1.2", "01.2.3", "1.2.3-00", "1.2.3/extra",
                        "1.2.3\n", "1.0.0+" + "a" * 95):
            with self.subTest(version=version):
                result = self.install("yes", APG_BB_VERSION=version)
                self.assertNotEqual(result.returncode, 0)
                if version:
                    self.assertNotIn(version.encode(), result.stderr)
        self.assertFalse((self.home / "downloads").exists())

    def test_cli_only_override_and_legacy_bb(self):
        self.release("cli", "1.2.3+build.03")
        result = self.install("yes", APG_CLI_VERSION="1.2.3+build.03")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("@v0.5.0", (self.home / "bb-args").read_text())
        self.assertNotIn("bb-", (self.home / "downloads").read_text())

    def test_untrusted_or_incompatible_metadata_preserves_installation(self):
        pins = dict(APG_CLI_VERSION="1.2.3", APG_BB_VERSION="3.0.0")
        for overrides in ({"schema": True}, {"version": "1.2.4"}, {"component": "other"},
                          {"optional": {"bb": 2}}, {"provides": {"cli": 1, "vault": 1}},
                          {"provides": {"cli": 1, "strategy": 2, "vault": 1}},
                          {"requires": {"extra": 1}}, {"unknown": "omitted"}):
            with self.subTest(overrides=overrides):
                self.release("cli", "1.2.3", **overrides)
                self.release("bb", "3.0.0")
                self.assertNotEqual(self.install("yes", **pins).returncode, 0)
        cli = self.release("cli", "1.2.3")
        self.release("bb", "3.0.0", requires={"cli": 1, "vault": 1})
        self.assertNotEqual(self.install("yes", **pins).returncode, 0)
        bb = self.release("bb", "3.0.0")
        (bb / "component.json").write_bytes((bb / "component.json").read_bytes() + b" ")
        self.assertNotEqual(self.install("yes", **pins).returncode, 0)
        self.release("bb", "3.0.0")
        (cli / "SHA256SUMS").write_bytes((cli / "SHA256SUMS").read_bytes() * 2)
        self.assertNotEqual(self.install("yes", **pins).returncode, 0)
        self.assertFalse((self.home / "ran").exists())
        self.assertFalse((self.home / "bb-args").exists())
        self.assertEqual(self.installed.read_text(), "previous")

    def test_release_metadata_size_limits(self):
        cli = self.release("cli", "1.0.0")
        for name, size in (("component.json", 16384), ("SHA256SUMS", 65536)):
            self.release("cli", "1.0.0")
            file = cli / name
            file.write_bytes(file.read_bytes().ljust(size + 1))
            if name == "component.json":
                self.checksum_release(cli)
            self.assertNotEqual(self.install(APG_CLI_VERSION="1.0.0").returncode, 0)
        self.assertFalse((self.home / "ran").exists())
        self.assertEqual(self.installed.read_text(), "previous")

    def test_cli_identity_and_download_failure(self):
        version = "1.2.3"
        self.assertNotEqual(self.install(APG_CLI_VERSION=version).returncode, 0)
        self.asset.write_text("#!/bin/sh\necho privacy-guard 9.0.0\nexit 0\n")
        self.release("cli", version)
        self.assertNotEqual(self.install(APG_CLI_VERSION=version).returncode, 0)
        self.assertEqual(self.installed.read_text(), "previous")

    def test_plugin_failure_leaves_verified_cli(self):
        self.write_checksum()
        self.script("bb", "exit 1")
        self.assertNotEqual(self.install("yes").returncode, 0)
        self.assertEqual(self.installed.read_bytes(), self.asset.read_bytes())
