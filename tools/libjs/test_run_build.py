import unittest
import ctypes
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

import run_build


class ResourceCutoffTests(unittest.TestCase):
    def test_physical_and_commit_cutoffs(self):
        self.assertFalse(run_build.critical({"physical_percent": 84, "commit_percent": 89}))
        self.assertTrue(run_build.critical({"physical_percent": 85, "commit_percent": 40}))
        self.assertTrue(run_build.critical({"physical_percent": 40, "commit_percent": 90}))

    @unittest.skipUnless(os.name == "nt", "Windows build locking")
    def test_second_supervisor_is_rejected(self):
        source = """
import sys
from pathlib import Path
import run_build
root = Path(sys.argv[1])
sys.argv = ['run_build.py', sys.executable, '-c', 'import time; time.sleep(1)']
sys.exit(run_build.main(root))
"""
        with tempfile.TemporaryDirectory(prefix="tuki-lock-test-") as directory:
            command = [sys.executable, "-c", source, directory]
            first = subprocess.Popen(command, cwd=Path(__file__).parent,
                                     stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            try:
                self.assertIn("Build supervisor", first.stdout.readline())
                second = subprocess.run(command, cwd=Path(__file__).parent,
                                        capture_output=True, text=True, timeout=5)
                self.assertNotEqual(second.returncode, 0)
                self.assertIn("Another supervised build is running", second.stderr)
                first.communicate(timeout=5)
                self.assertEqual(first.returncode, 0)
            finally:
                if first.poll() is None:
                    first.kill()
                    first.communicate(timeout=5)

    @unittest.skipUnless(os.name == "nt", "Windows Job Object containment")
    def test_cutoff_terminates_supervisor_and_descendants(self):
        # Simulate critical memory inside a dedicated supervisor. No memory is
        # allocated to reach the threshold and no compiler is launched.
        source = """
import sys
from pathlib import Path
import run_build
root = Path(sys.argv[1])
samples = iter([84, 85])
run_build.windows_memory = lambda: {"physical_percent": next(samples), "commit_percent": 40}
sys.argv = ['run_build.py', sys.executable, '-c', 'import time; time.sleep(30)']
sys.exit(run_build.main(root))
"""
        with tempfile.TemporaryDirectory(prefix="tuki-job-test-") as directory:
            output = subprocess.run([sys.executable, "-c", source, directory], cwd=Path(__file__).parent,
                                    capture_output=True, text=True, timeout=10)
            self.assertEqual(output.returncode, 125, output.stderr)
            self.assertIn("Aborting build at memory cutoff", output.stderr)
            telemetry = Path(directory) / "target/build-resources.jsonl"
            child = json.loads(telemetry.read_text().splitlines()[-1])["pid"]
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.OpenProcess.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
        kernel.OpenProcess.restype = ctypes.c_void_p
        kernel.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
        kernel.CloseHandle.argtypes = [ctypes.c_void_p]
        handle = kernel.OpenProcess(0x100000, False, child)
        if handle:
            try:
                self.assertEqual(kernel.WaitForSingleObject(handle, 5000), 0)
            finally:
                kernel.CloseHandle(handle)
