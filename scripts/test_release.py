"""Local release packaging tests (no network or Rust build required)."""
import hashlib
import pathlib
import tempfile
import unittest
import zipfile
from unittest.mock import patch

import release


class ReleaseTests(unittest.TestCase):
    def test_strict_version(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            with patch.object(release, "ROOT", root):
                for raw in [b"0.1.0", b"12.3.4\n", b"1.2.3\r\n"]:
                    (root / "TUKI_VERSION.txt").write_bytes(raw)
                    self.assertEqual(release.version(), raw.decode().strip())
                for raw in [b"", b"v1.2.3", b"01.2.3", b"1.2.3\n\n",
                            b"1.2.3-beta", b"1.2.3 ", b"18446744073709551616.0.0"]:
                    (root / "TUKI_VERSION.txt").write_bytes(raw)
                    with self.assertRaises(SystemExit):
                        release.version()

    def test_checksum_manifest_requires_all_targets(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            with self.assertRaises(SystemExit):
                release.checksums(root)
            for target in release.TARGETS:
                suffix = ".zip" if target.endswith("windows-msvc") else ".tar.gz"
                (root / ("tuki-" + target + suffix)).write_bytes(b"fixture")
            release.checksums(root)
            lines = (root / "SHA256SUMS").read_text().splitlines()
            self.assertEqual(len(lines), len(release.TARGETS))
            for line in lines:
                digest, name = line.split("  ")
                self.assertEqual(digest, hashlib.sha256((root / name).read_bytes()).hexdigest())
            (root / "unexpected").write_bytes(b"fixture")
            with self.assertRaises(SystemExit):
                release.checksums(root)

    def test_zip_layout(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            (root / "TUKI_VERSION.txt").write_text("0.1.0")
            (root / "LICENSE").write_text("license")
            (root / "THIRD_PARTY_NOTICES.md").write_text("notices")
            binary = root / "tuki.exe"
            binary.write_bytes(b"fixture")
            dest = root / "dist"
            with patch.object(release, "ROOT", root), patch.object(
                release.subprocess, "check_output", return_value="tuki 0.1.0\n"
            ):
                release.package("x86_64-pc-windows-msvc", binary, dest)
            with zipfile.ZipFile(dest / "tuki-x86_64-pc-windows-msvc.zip") as archive:
                self.assertEqual(set(archive.namelist()), {"tuki.exe", "LICENSE", "THIRD_PARTY_NOTICES.md"})
                self.assertEqual(archive.read("tuki.exe"), b"fixture")


if __name__ == "__main__":
    unittest.main()
