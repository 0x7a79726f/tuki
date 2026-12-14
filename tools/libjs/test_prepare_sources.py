import contextlib
import io
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import prepare_sources


class PrepareSourcesTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix="tuki-engine-patch-test-")
        self.addCleanup(self.directory.cleanup)
        self.source = Path(self.directory.name) / "source"
        self.source.mkdir()
        self.run_git("init", "-q")
        self.file = self.source / "engine.rs"
        self.file.write_text("ordinary\n")
        self.run_git("add", "engine.rs")
        self.run_git(
            "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
            "commit", "-qm", "initial",
        )
        revision = self.run_git("rev-parse", "HEAD").stdout.strip()
        self.file.write_text("fast\n")
        self.patch_file = Path(self.directory.name) / "engine.patch"
        self.patch_file.write_text(self.run_git("diff").stdout)
        self.file.write_text("ordinary\n")
        for name, value in [
            ("SOURCE", self.source),
            ("PATCH", self.patch_file),
            ("REVISION", revision),
        ]:
            override = patch.object(prepare_sources, name, value)
            override.start()
            self.addCleanup(override.stop)

    def run_git(self, *arguments):
        return subprocess.run(
            ["git", "-C", str(self.source), *arguments],
            check=True,
            capture_output=True,
            text=True,
        )

    def prepare(self):
        with contextlib.redirect_stdout(io.StringIO()):
            prepare_sources.prepare()

    def test_applies_once_and_preserves_unrelated_edits(self):
        unrelated = self.source / "unrelated.rs"
        unrelated.write_text("keep\n")
        self.prepare()
        self.prepare()
        self.assertEqual(self.file.read_text(), "fast\n")
        self.assertEqual(unrelated.read_text(), "keep\n")

    def test_conflict_preserves_existing_content(self):
        self.file.write_text("different\n")
        with self.assertRaisesRegex(RuntimeError, "conflicts"):
            self.prepare()
        self.assertEqual(self.file.read_text(), "different\n")

    def test_wrong_revision_is_rejected(self):
        with patch.object(prepare_sources, "REVISION", "0" * 40):
            with self.assertRaisesRegex(RuntimeError, "preserving the checkout"):
                self.prepare()
        self.assertEqual(self.file.read_text(), "ordinary\n")

    def test_committed_patch_is_recognized(self):
        self.prepare()
        self.run_git("add", "engine.rs")
        self.run_git(
            "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
            "commit", "-qm", "patched",
        )
        committed = self.run_git("rev-parse", "HEAD").stdout.strip()
        with patch.object(prepare_sources, "PATCHED_REVISION", committed):
            self.prepare()
        self.assertEqual(self.file.read_text(), "fast\n")

    def test_applied_patch_does_not_authorize_an_unexpected_base(self):
        self.prepare()
        with patch.object(prepare_sources, "REVISION", "0" * 40):
            with self.assertRaisesRegex(RuntimeError, "preserving the checkout"):
                self.prepare()
        self.assertEqual(self.file.read_text(), "fast\n")

    def test_fresh_checkout_is_prepared_from_a_local_remote(self):
        fresh = self.source.parent / "fresh"
        with patch.object(prepare_sources, "SOURCE", fresh):
            with patch.object(prepare_sources, "REMOTE", str(self.source)):
                self.prepare()
                self.prepare()
        self.assertEqual((fresh / "engine.rs").read_text(), "fast\n")
        self.assertEqual(list(fresh.parent.glob("tuki-engine-source-*")), [])

    def test_rejected_fetch_is_retried(self):
        fresh = self.source.parent / "retried"
        original_git = prepare_sources.git
        rejections = [subprocess.CompletedProcess([], 128)]

        def reject_once(*arguments, **keywords):
            if arguments[0] == "fetch" and rejections:
                return rejections.pop()
            return original_git(*arguments, **keywords)

        with patch.object(prepare_sources, "SOURCE", fresh):
            with patch.object(prepare_sources, "REMOTE", str(self.source)):
                with patch.object(prepare_sources, "git", side_effect=reject_once):
                    with patch.object(prepare_sources.time, "sleep") as sleep:
                        with contextlib.redirect_stderr(io.StringIO()):
                            self.prepare()
        sleep.assert_called_once_with(15)
        self.assertEqual((fresh / "engine.rs").read_text(), "fast\n")

    def test_failed_download_leaves_no_partial_checkout(self):
        fresh = self.source.parent / "failed"
        original_git = prepare_sources.git

        def fail_fetch(*arguments, **keywords):
            if arguments[0] == "fetch":
                raise subprocess.CalledProcessError(1, "git fetch")
            return original_git(*arguments, **keywords)

        with patch.object(prepare_sources, "SOURCE", fresh):
            with patch.object(prepare_sources, "git", side_effect=fail_fetch):
                with self.assertRaises(subprocess.CalledProcessError):
                    self.prepare()
        self.assertFalse(fresh.exists())
        self.assertEqual(list(fresh.parent.glob("tuki-engine-source-*")), [])


if __name__ == "__main__":
    unittest.main()
