"""Regression tests for release retry and untagged draft handling."""
import json
import os
import pathlib
import shutil
import subprocess
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
SHA = "a" * 64
OTHER = "b" * 64
NAMES = [
    "binary-aarch64-apple-darwin",
    "binary-aarch64-unknown-linux-gnu",
    "binary-x86_64-apple-darwin",
    "binary-x86_64-pc-windows-msvc",
    "binary-x86_64-unknown-linux-gnu",
]

# The fake API returns a real-world GitHub draft shape where the desired
# version appears in the title, while tag_name is a placeholder.
MOCK = r'''#!/usr/bin/env python3
import json, os, pathlib, sys
args = sys.argv[1:]
tool = pathlib.Path(sys.argv[0]).name
with open(os.environ["CALLS"], "a") as f:
    f.write(json.dumps([tool, *args]) + "\n")
sha = "a" * 64
draft = {"id": 42, "draft": True, "name": "v0.1.0",
         "tag_name": "untagged-example", "target_commitish": sha}
if tool == "git":
    if args[0] == "ls-remote":
        if os.environ.get("CONFLICT") == "1":
            print("b" * 64 + "\trefs/tags/v0.1.0")
    elif args[0] == "show":
        print("  build:\n    needs: prepare\n  draft:")
    elif args[0] == "diff" and os.environ.get("CHANGED") == "1":
        sys.exit(1)
elif tool == "curl":
    print(json.dumps({"state": "uploaded", "name": args[-1].split("name=")[-1]}))
else:
    endpoint = next((x for x in args if x.startswith("repos/")), "")
    if endpoint.endswith("/actions/workflows/release.yml"):
        print(7)
    elif "/actions/runs/" in endpoint and "/artifacts" not in endpoint:
        print(json.dumps({"id": 123, "head_sha": sha, "head_branch": "main",
                          "workflow_id": 7, "event": "workflow_dispatch", "status": "completed"}))
    elif endpoint.endswith("/artifacts?per_page=100"):
        names = json.loads(os.environ["NAMES"])
        if os.environ.get("INCOMPLETE") == "1": names.pop()
        print(json.dumps([{"artifacts": [{"name": n, "expired": False, "size_in_bytes": 1} for n in names]}]))
    elif endpoint.endswith("/releases?per_page=100"):
        print(json.dumps([[draft]]))
    elif endpoint.endswith("/releases/42/assets?per_page=100"):
        print(json.dumps([[]]))
    elif endpoint.endswith("/releases/42"):
        print(json.dumps(draft))
    else:
        sys.exit("Unexpected endpoint: " + endpoint)
'''

@unittest.skipUnless(shutil.which("bash") and shutil.which("jq"), "requires bash and jq")
class ReleaseStateTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = pathlib.Path(self.temp.name)
        for name in ["gh", "git", "curl"]:
            binary = self.root / name
            binary.write_text(MOCK)
            binary.chmod(0o755)
        self.env = dict(os.environ, PATH=str(self.root) + os.pathsep + os.environ["PATH"],
                        GH_REPO="tukijs/tuki", TAG="v0.1.0", GH_TOKEN="fixture",
                        GITHUB_SHA=OTHER, RELEASE_SHA=SHA, GITHUB_RUN_ID="456",
                        GITHUB_REF="refs/heads/main", DEFAULT_BRANCH="main",
                        GITHUB_OUTPUT=str(self.root / "output"),
                        CALLS=str(self.root / "calls"), NAMES=json.dumps(NAMES),
                        REUSE="true", REUSE_RUN_ID="123")

    def run_script(self, name, *args, **env):
        return subprocess.run(["bash", str(ROOT / "scripts" / name), *args],
                              cwd=ROOT, env=dict(self.env, **env),
                              capture_output=True, text=True)

    def test_existing_untagged_draft_upload_uses_numeric_id(self):
        assets = self.root / "assets"
        assets.mkdir()
        (assets / "SHA256SUMS").write_text("fixture")
        result = self.run_script("release-state.sh", "draft", str(assets))
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = (self.root / "calls").read_text()
        self.assertIn("releases/42/assets?name=SHA256SUMS", calls)
        self.assertNotIn('release", "create', calls)
        self.assertIn("tuki-binary-source: " + SHA, calls)

    def test_reused_binary_source_is_recorded_when_tagging_current(self):
        assets = self.root / "assets"
        assets.mkdir()
        (assets / "SHA256SUMS").write_text("fixture")
        result = self.run_script("release-state.sh", "draft", str(assets),
                                 RELEASE_SHA=OTHER, SOURCE_SHA=SHA)
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = (self.root / "calls").read_text()
        self.assertIn("target_commitish=" + OTHER, calls)
        self.assertIn("Native binaries built from commit `" + SHA + "`.", calls)

    def test_conflicting_tag_fails(self):
        result = self.run_script("release-state.sh", "check", CONFLICT="1")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("different commit", result.stderr)

    def test_reuse_complete_set(self):
        result = self.run_script("reuse-release.sh")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.root / "output").read_text(),
                         f"run_id=123\nsource_sha={SHA}\nreused=true\n")

    def test_reject_incompatible_or_incomplete_explicit_run(self):
        for env in [{"CHANGED": "1"}, {"INCOMPLETE": "1"}]:
            with self.subTest(env=env):
                result = self.run_script("reuse-release.sh", **env)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("no complete compatible artifact set", result.stderr)

if __name__ == "__main__":
    unittest.main()
