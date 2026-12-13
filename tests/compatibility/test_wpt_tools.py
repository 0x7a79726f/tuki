import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("wpt_tools", Path(__file__).with_name("wpt-tools.py"))
wpt_tools = importlib.util.module_from_spec(spec)
spec.loader.exec_module(wpt_tools)


class WptToolArchiveTests(unittest.TestCase):
    def archive(self, directory, files):
        filename = directory / "source.tar.gz"
        with tarfile.open(filename, "w:gz") as archive:
            for name, contents in files.items():
                member = tarfile.TarInfo(name)
                member.size = len(contents)
                archive.addfile(member, io.BytesIO(contents))
        return filename

    def test_extracts_python_sources_and_license_without_build_files(self):
        with tempfile.TemporaryDirectory(prefix="tuki-wpt-tools-test-") as temporary:
            directory = Path(temporary)
            archive = self.archive(directory, {
                "PyYAML-6.0.1/LICENSE": b"upstream license",
                "PyYAML-6.0.1/lib/yaml/__init__.py": b"original source",
                "PyYAML-6.0.1/setup.py": b"must not run",
            })
            output = directory / "output"

            wpt_tools.extract(archive, output)

            files = json.loads((output / "files.json").read_text())
            self.assertEqual((output / "LICENSE").read_bytes(), b"upstream license")
            self.assertEqual(files["lib/yaml/__init__.py"], hashlib.sha256(b"original source").hexdigest())
            self.assertFalse((output / "setup.py").exists())

    def test_rejects_paths_outside_the_dependency_cache(self):
        with tempfile.TemporaryDirectory(prefix="tuki-wpt-tools-test-") as temporary:
            directory = Path(temporary)
            archive = self.archive(directory, {"PyYAML-6.0.1/../outside": b"invalid"})

            with self.assertRaisesRegex(ValueError, "Unsafe dependency archive path"):
                wpt_tools.extract(archive, directory / "output")

    def test_requires_both_the_package_and_its_license(self):
        with tempfile.TemporaryDirectory(prefix="tuki-wpt-tools-test-") as temporary:
            directory = Path(temporary)
            archive = self.archive(directory, {"PyYAML-6.0.1/lib/yaml/__init__.py": b"source"})

            with self.assertRaisesRegex(ValueError, "Incomplete YAML dependency archive"):
                wpt_tools.extract(archive, directory / "output")


if __name__ == "__main__":
    unittest.main()
