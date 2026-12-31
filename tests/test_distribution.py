"""Local packaging checks. No publication, installed BB, model or compiler needed."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import tomllib
import unittest


ROOT = Path(__file__).resolve().parents[1]
PACK = ROOT / "bin/component-release"
CHECK = ROOT / "contracts/installation/check.py"
COMPONENTS = ("cli", "bb", "worker", "model-openai", "model-kordon", "installer", "apple-reader")


class Distribution(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.out = Path(temporary.name)

    def package(self, name, *args, tool=PACK, output=None, success=True, **env):
        output = output or self.out
        result = subprocess.run(
            [sys.executable, tool, name, output, *args], cwd=self.out,
            env={**os.environ, **env}, capture_output=True, timeout=10,
        )
        self.assertEqual(result.returncode == 0, success, result.stderr)
        if not success:
            return
        release = output / result.stdout.decode().strip()
        meta = json.loads((release / "component.json").read_bytes())
        self.assertEqual(release.name, f"{name}-v{meta['version']}")
        self.assertEqual(meta["component"], name)
        expected = "".join(
            f"{hashlib.sha256(file.read_bytes()).hexdigest()}  {file.name}\n"
            for file in sorted(release.iterdir()) if file.name != "SHA256SUMS"
        )
        self.assertEqual((release / "SHA256SUMS").read_text(), expected)
        return release

    def copy_tools(self, stage, name):
        for path in ("bin/component-release", "contracts/installation/check.py",
                     f"distribution/{name}.toml"):
            (stage / path).parent.mkdir(exist_ok=True, parents=True)
            shutil.copy2(ROOT / path, stage / path)
        return stage / "bin/component-release"

    def test_require_each_module_before_staging_a_release(self):
        for component, path in [
            ("cli", "src/scanner/worker.rs"),
            ("bb", "integrations/bb/guard.ts"),
            ("apple-reader", "integrations/apple/Sources/Reader/SSH.swift"),
        ]:
            with self.subTest(component=component):
                release = self.package(component)
                stage = self.out / component
                with tarfile.open(release / f"{release.name}.tar.gz") as package:
                    package.extractall(stage, filter="data")
                tool = self.copy_tools(stage, component)
                output = stage / "releases"
                required = stage / path
                extra = required.with_name("unlisted" + required.suffix)
                extra.touch()
                required.unlink()
                self.package(component, tool=tool, output=output, success=False)
                self.assertFalse(output.exists() and any(output.iterdir()))
                shutil.copy2(ROOT / path, required)
                retry = self.package(component, tool=tool, output=output)
                archive = f"{release.name}.tar.gz"
                self.assertEqual((retry / archive).read_bytes(), (release / archive).read_bytes())

    def test_source_inventories_cover_all_modules(self):
        def inventory(component):
            recipe = ROOT / "distribution" / f"{component}.toml"
            return set(tomllib.loads(recipe.read_text())["sources"])

        for owners, patterns in [
            (["cli"], ["src/**/*.rs"]),
            (["bb"], ["integrations/bb/*.ts", "integrations/bb/*.tsx", "integrations/bb/*.css"]),
            (["apple-reader"], [f"integrations/apple/{folder}/**/*.swift"
                                for folder in ("App", "Sources", "Tests", "Verification")]),
            (["worker", "model-openai", "model-kordon"], ["engine/*.py", "engine/Dockerfile*"]),
        ]:
            with self.subTest(owners=owners):
                modules = {str(p.relative_to(ROOT)) for pattern in patterns for p in ROOT.glob(pattern)}
                declared = set().union(*(inventory(owner) for owner in owners))
                self.assertEqual(modules - declared, set())

    def test_independent_bump_needs_no_other_package_or_repository(self):
        stage = self.out / "checkout"
        pack = self.copy_tools(stage, "installer")
        for source in ("LICENSE", "THIRD_PARTY_NOTICES", "install.sh"):
            shutil.copy2(ROOT / source, stage / source)
        recipe = stage / "distribution/installer.toml"
        current = recipe.read_text()
        version = tomllib.loads(current)["version"]
        recipe.write_text(current.replace(version, "2.3.4-rc.1"))
        release = self.package("installer", tool=pack)
        self.assertEqual(release.name, "installer-v2.3.4-rc.1")
        for invalid in (current.replace(version, "1.02.3"),
                        current.replace("install.sh", "*.sh"),
                        current.replace("install.sh", "bin")):
            recipe.write_text(invalid)
            self.package("installer", tool=pack, success=False)
        recipe.write_text(current)
        (stage / "install.sh").unlink()
        self.package("installer", tool=pack, success=False)
        (stage / "install.sh").symlink_to(ROOT / "install.sh")
        self.package("installer", tool=pack, success=False)
        self.assertEqual(set(self.out.iterdir()), {stage, release})

    def test_native_prereleases_can_diverge(self):
        manifests = []
        for component, version in (("cli", "0.6.0-dev.1"), ("bb", "2.0.0-rc.3")):
            release = self.package(component)
            stage = self.out / component
            with tarfile.open(release / f"{release.name}.tar.gz") as package:
                package.extractall(stage, filter="data")
            tool = self.copy_tools(stage, component)
            current = json.loads((stage / "component.json").read_bytes())["version"]
            if current == version:
                version += ".2"
            if component == "cli":
                for source in (stage / "Cargo.toml", stage / "Cargo.lock"):
                    prefix = 'name = "privacy-guard"\nversion = '
                    text = source.read_text().replace(f'{prefix}"{current}"', f'{prefix}"{version}"')
                    source.write_text(text)
                    if source.name == "Cargo.toml":
                        self.package(component, tool=tool, success=False)
            else:
                plugin = stage / "integrations/bb"
                for source in (plugin / "package.json", plugin / "package-lock.json"):
                    data = json.loads(source.read_bytes())
                    data["version"] = version
                    if source.name == "package-lock.json":
                        data["packages"][""]["version"] = version
                    source.write_text(json.dumps(data))
                    if source.name == "package.json":
                        self.package(component, tool=tool, success=False)
            updated = self.package(component, tool=tool)
            self.assertEqual(updated.name, f"{component}-v{version}")
            manifests.append(updated / "component.json")
        subprocess.run([sys.executable, CHECK, *manifests], check=True,
                       capture_output=True, timeout=5)

    def test_isolated_sources_repackage_without_other_components(self):
        for name in COMPONENTS:
            with self.subTest(component=name):
                release = self.package(name)
                stage = self.out / name
                archive = f"{release.name}.tar.gz"
                with tarfile.open(release / archive) as package:
                    names = package.getnames()
                    self.assertTrue(all(member.isfile() for member in package))
                    package.extractall(stage, filter="data")
                self.assertEqual((stage / "component.json").read_bytes(),
                                 (release / "component.json").read_bytes())
                for path in names:
                    self.assertNotRegex(path, r"node_modules|\.build/|engine/model/|\.env|\.onnx|__pycache__")
                if name == "cli":
                    self.assertIn("src/main.rs", names)
                    self.assertIn("src/lib.rs", names)
                    self.assertIn("contracts/application/README.md", names)
                    self.assertIn("tests/application.rs", names)
                    self.assertIn("engine/categories.json", names)
                    self.assertNotIn("engine/worker.py", names)
                    self.assertIn("bin/build-release", names)
                elif name == "bb":
                    self.assertIn(".bb/plugins.json", names)
                    for file in ["server.ts", "host.ts", "app.tsx", "package-lock.json"]:
                        self.assertIn(f"integrations/bb/{file}", names)
                elif name == "installer":
                    self.assertEqual((release / "install.sh").read_bytes(), (ROOT / "install.sh").read_bytes())
                elif name == "apple-reader":
                    self.assertIn("integrations/apple/Package.swift", names)
                    self.assertIn("integrations/apple/Sources/Reader/VaultReader.swift", names)
                else:
                    dockerfile = "Dockerfile" if name == "worker" else f"Dockerfile.{name[6:]}"
                    for line in (stage / "engine" / dockerfile).read_text().splitlines():
                        if line.startswith("COPY "):
                            for source in line.split()[2:-1]:
                                self.assertIn(f"engine/{source}", names)
                    if name == "worker":
                        self.assertIn("bin/privacy-filter", names)
                        self.assertIn("engine/client.py", names)
                        request = b'{"version":1,"profile":"context","mode":"scan","items":[]}'
                        response = subprocess.run(
                            [sys.executable, "engine/worker.py", "--stdio"], cwd=stage,
                            input=request, capture_output=True, timeout=5, check=True,
                        )
                        self.assertEqual(json.loads(response.stdout)["items"], [])
                    for file, owner in [("model.py", "model-openai"), ("kordon.py", "model-kordon"),
                                        ("worker.py", "worker")]:
                        self.assertEqual(f"engine/{file}" in names, name == owner)
                # Rebuild from this payload plus only the packaging tools and its own descriptor.
                tool = self.copy_tools(stage, name)
                rebuilt = subprocess.run(
                    [sys.executable, tool, name, stage / "out"],
                    cwd=stage, capture_output=True, timeout=5, check=True,
                )
                copy = stage / "out" / rebuilt.stdout.decode().strip()
                self.assertEqual((copy / archive).read_bytes(), (release / archive).read_bytes())

    def test_reference_contracts(self):
        paths = {name: self.package(name) / "component.json" for name in COMPONENTS}
        meta = {name: json.loads(path.read_bytes()) for name, path in paths.items()}
        cargo = tomllib.loads((ROOT / "Cargo.toml").read_text())
        self.assertEqual(meta["cli"]["version"], cargo["package"]["version"])
        plugin = json.loads((ROOT / "integrations/bb/package.json").read_bytes())
        self.assertEqual(meta["bb"]["version"], plugin["version"])
        self.assertEqual(meta["bb"]["requires"], {"cli": 1, "strategy": 1, "vault": 1})
        self.assertEqual(meta["apple-reader"]["requires"], {"reader": 1})
        self.assertEqual(meta["cli"]["optional"], {
            "configuration": 1, "selection": 1, "storage": 1, "worker": 1,
        })
        for names, valid in [(COMPONENTS, True), (["cli"], True), (["bb"], False),
                             (["worker", "model-kordon"], True), (["apple-reader"], False)]:
            check = subprocess.run([sys.executable, CHECK, *(paths[k] for k in names)],
                                   capture_output=True, timeout=5)
            self.assertEqual(check.returncode == 0, valid, check.stderr)

    def test_local_cli_assets_and_atomic_failure(self):
        target = "x86_64-unknown-linux-musl"
        self.package("cli", "--target", "../bad", success=False)
        self.package("bb", "--target", target, success=False)
        self.package("absent", success=False)
        cargo = self.out / "cargo"
        cargo.write_text("#!/bin/sh\nexit 1\n")
        cargo.chmod(0o700)
        path = f"{self.out}:/usr/bin:/bin"
        self.package("cli", "--target", target, PATH=path, success=False)
        self.assertEqual(list(self.out.iterdir()), [cargo])
        cargo.write_text(f"""#!/bin/sh
set -eu
[ "$*" = "build --locked --release --target {target}" ]
[ ! -e integrations/bb ]
mkdir -p target/{target}/release
echo synthetic > target/{target}/release/privacy-guard
""")
        release = self.package("cli", "--target", target, PATH=path)
        asset = release / f"privacy-guard-{target}"
        self.assertEqual(asset.read_text(), "synthetic\n")
        self.package("cli", success=False)
        self.assertEqual(asset.read_text(), "synthetic\n")
