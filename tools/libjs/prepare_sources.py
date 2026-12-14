#!/usr/bin/env python3
"""Prepare the pinned Rust engine with Tuki's typed native-call patch.

The native libjs-sys archives remain unchanged. Never reset an existing checkout
or overwrite edits when the patch cannot be applied cleanly.
"""

from pathlib import Path
import subprocess
import sys
import tempfile
import time


REVISION = "6a723286c2e4fe07ae6b2029812530e47e8799e7"
PATCHED_REVISION = "b68110292164a1094b324ea1b201d3b4aebef138"
REMOTE = "https://github.com/LadybirdBrowser/ladybird"
ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "third_party" / "ladybird"
PATCH = Path(__file__).with_name("fast-native.patch")
FETCH_ATTEMPTS = 5


def git(*arguments, source=None, capture=False, check=True):
    return subprocess.run(
        ["git", "-C", str(SOURCE if source is None else source), *arguments],
        check=check,
        capture_output=capture,
        text=True,
    )


def fetch_revision(checkout):
    # GitHub sometimes rejects anonymous fetches from shared CI runners for a short time.
    arguments = ("fetch", "--quiet", "--depth=1", "origin", REVISION)
    for attempt in range(1, FETCH_ATTEMPTS):
        if git(*arguments, source=checkout, check=False).returncode == 0:
            return
        delay = 15 * attempt
        print(f"Fetching LibJS failed; retrying in {delay} seconds", file=sys.stderr)
        time.sleep(delay)
    git(*arguments, source=checkout)


def prepare():
    if SOURCE.is_symlink():
        raise RuntimeError(f"Refusing to modify symlink {SOURCE}")
    if not SOURCE.exists():
        SOURCE.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="tuki-engine-source-", dir=SOURCE.parent) as directory:
            checkout = Path(directory) / "checkout"
            checkout.mkdir()
            git("init", "--quiet", source=checkout)
            git("config", "core.longpaths", "true", source=checkout)
            git("remote", "add", "origin", REMOTE, source=checkout)
            fetch_revision(checkout)
            git("checkout", "--quiet", "--detach", "FETCH_HEAD", source=checkout)
            if SOURCE.exists():
                raise RuntimeError(f"Source appeared at {SOURCE}; leaving it unchanged")
            checkout.rename(SOURCE)
    if not (SOURCE / ".git").exists():
        raise RuntimeError(f"Expected a Git checkout at {SOURCE}")

    head = git("rev-parse", "HEAD", capture=True).stdout.strip()
    if head not in (REVISION, PATCHED_REVISION):
        raise RuntimeError(f"Unexpected LibJS revision {head}; preserving the checkout")
    # Check the base even when patch hunks match, since another upstream revision
    # can retain those hunks while changing the ABI of the native archives.
    if git("apply", "--reverse", "--check", str(PATCH), capture=True, check=False).returncode == 0:
        print("LibJS typed native-call patch is already applied")
        return
    if head != REVISION:
        raise RuntimeError(f"Expected the recorded LibJS patch at {head}; preserving edits")
    result = git("apply", "--check", str(PATCH), capture=True, check=False)
    if result.returncode:
        raise RuntimeError(f"LibJS patch conflicts with existing source; preserving edits:\n{result.stderr}")
    git("apply", str(PATCH))
    print("Applied LibJS typed native-call patch")


if __name__ == "__main__":
    try:
        prepare()
    except (OSError, RuntimeError, subprocess.CalledProcessError) as error:
        print(error, file=sys.stderr)
        sys.exit(1)
