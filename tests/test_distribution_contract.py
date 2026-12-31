"""Run directly with a checker executable argument to test another implementation."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


CHECKER = Path(__file__).resolve().parents[1] / "contracts/installation/check.py"


def manifest(**overrides):
    data = dict(schema=1, component="custom-model", version="8.1.0-alpha.2+cpu.01",
                provides={"model": 1}, requires={}, optional={})
    data.update(overrides)
    return json.dumps(data).encode()


class ComponentContract(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)

    def verify(self, *files, valid):
        paths = []
        for index, content in enumerate(files):
            if isinstance(content, Path):
                paths.append(content)
            else:
                path = self.directory / f"component-{index}.json"
                path.write_bytes(content)
                paths.append(path)
        result = subprocess.run([CHECKER, *paths], capture_output=True, timeout=5,
                                cwd=self.directory)
        self.assertEqual(result.returncode == 0, valid)
        self.assertNotIn(b"UNDISCLOSED", result.stdout + result.stderr)

    def test_select_independent_providers(self):
        client = manifest(component="sample", version="1.0.0", provides={},
                          optional={"worker": 1, "configuration": 1})
        worker = manifest(component="my-filter", provides={"worker": 1}, requires={"model": 1})
        self.verify(client, valid=True)
        self.verify(worker, client, valid=False)
        self.verify(worker, client, manifest(), valid=True)
        self.verify(client, worker, manifest(), manifest(component="another"), valid=True)
        self.verify(client, worker, manifest(provides={"model": 2}), valid=False)
        self.verify(client, manifest(provides={"configuration": 2}), valid=False)
        self.verify(manifest(), manifest(component="another", provides={"model": 2}), valid=False)
        self.verify(manifest(), manifest(version="1.0.0"), valid=False)

    def test_manifest_validation(self):
        maximum = manifest(component="a" * 63, provides={"a" * 63: 65535},
                           version="1.2.3+" + "a" * 94).ljust(16384)
        self.verify(maximum, valid=True)
        bad = [
            maximum + b" ", b"{}", b"[]", b"null", b"\xff", manifest() * 2,
            b'{"schema": 1,' + manifest()[1:],
            manifest().replace(b'"model": 1', b'"model": 2, "model": 1'),
            manifest(schema=2), manifest(schema=True), manifest(invalid="UNDISCLOSED"),
            manifest(component="A"), manifest(component="b" * 64), manifest(optional=[]),
            manifest(optional={"storage": 1}, requires={"storage": 1}),
            manifest(provides={"": 1}), manifest(requires=None),
            *(manifest(provides={"model": value}) for value in (0, -1, 65536, 1.0, False, "1")),
            *(manifest(version=v) for v in ("1", "1.0", "v1.2.3", "01.2.3", "1.2.3-00",
                                             "1.2.3+a..b", "1.2.3+" + "x" * 95, "1.2.3\n", 4)),
        ]
        for index, content in enumerate(bad):
            with self.subTest(case=index):
                self.verify(content, valid=False)
        self.verify(manifest(), valid=True)

    def test_input_boundaries(self):
        files = [manifest(component=f"p-{i}") for i in range(65)]
        self.verify(valid=False)
        self.verify(*files[:64], valid=True)
        self.verify(*files, valid=False)
        link = self.directory / "linked"
        link.symlink_to(self.directory / "component-0.json")
        self.verify(link, valid=False)
        self.verify(self.directory, valid=False)


if __name__ == "__main__":
    if len(sys.argv) > 1 and not sys.argv[1].startswith("-"):
        CHECKER = Path(sys.argv.pop(1)).resolve()
    unittest.main()
