"""Run native load generators locally or on an SSH client machine."""
import base64
import json
import os
import pathlib
import shlex
import shutil
import subprocess
import sys
import tempfile
import threading

from .processes import ManagedProcess, descriptor_limit, machine


BOOTSTRAP = """
import base64, importlib, json, pathlib, sys, tempfile
payload = json.loads(sys.stdin.readline())
with tempfile.TemporaryDirectory(prefix='tuki-http-client-') as directory:
    root = pathlib.Path(directory)
    package = root / 'http_benchmark'
    package.mkdir()
    for name, content in payload.pop('package').items():
        if name not in ('__init__.py', 'processes.py', 'client.py'):
            raise ValueError('Unexpected client helper file')
        (package / name).write_bytes(base64.b64decode(content))
    sys.path.insert(0, directory)
    client = importlib.import_module('http_benchmark.client')
    print(json.dumps(client.agent(payload)), flush=True)
"""


def tool_metadata(name):
    executable = shutil.which(name)
    if executable is None:
        raise RuntimeError(f"Missing load generator: {name}")
    executable = str(pathlib.Path(executable).resolve())
    # wrk prints usage and returns nonzero even for its version flag.
    version = subprocess.run([executable, "--version"], capture_output=True, text=True)
    lines = (version.stdout + version.stderr).splitlines()
    if not lines:
        raise RuntimeError(f"Cannot detect version of {name}")
    return {"executable": executable, "version": lines[0]}


def metadata(wrk, oha, connections):
    return {
        "machine": machine(),
        "fileDescriptors": descriptor_limit(connections),
        "wrk": tool_metadata(wrk),
        "oha": tool_metadata(oha),
    }


def run_native(command, directory, timeout, cancel_on_eof=False):
    stdout = directory / "stdout.txt"
    stderr = directory / "stderr.txt"
    child = ManagedProcess(command, stdout, stderr)
    disconnected = threading.Event()

    if cancel_on_eof:
        def watch_connection():
            # The controller leaves stdin open until the native generator finishes.
            # A disconnected SSH session must not leave an orphaned load generator.
            while os.read(sys.stdin.fileno(), 4096):
                pass
            disconnected.set()

        threading.Thread(target=watch_connection, daemon=True).start()
    try:
        import time
        deadline = time.monotonic() + timeout
        while child.poll() is None:
            if disconnected.is_set():
                raise RuntimeError("Benchmark controller disconnected")
            if time.monotonic() >= deadline:
                raise TimeoutError("Load generator exceeded its deadline")
            time.sleep(0.02)
        usage = child.result
        return {
            "resources": {
                **usage,
                "cpuPercent": usage["cpuSeconds"] / usage["wallSeconds"] * 100,
                "source": "wait4/getrusage; 100 percent is one logical CPU",
            },
            "command": command,
            "stdout": stdout.read_text(errors="replace"),
            "stderr": stderr.read_text(errors="replace"),
        }
    finally:
        child.stop()


def agent(payload):
    if payload["task"] == "metadata":
        return metadata(payload["wrk"], payload["oha"], payload["connections"])
    with tempfile.TemporaryDirectory(prefix="tuki-http-load-") as temporary:
        directory = pathlib.Path(temporary)
        script = directory / "wrk.lua"
        script.write_text(payload["lua"])
        command = [str(script) if value == "__WRK_SCRIPT__" else value for value in payload["command"]]
        return run_native(command, directory, payload["timeout"], cancel_on_eof=True)


class Client:
    def __init__(self, wrk, oha, connections, ssh=None, python="python3"):
        self.ssh = ssh
        self.python = python
        self.lua = (pathlib.Path(__file__).parents[1] / "http/wrk.lua").read_text()
        payload = {"task": "metadata", "wrk": wrk, "oha": oha, "connections": connections}
        self.metadata = self._remote(payload, 20) if ssh else metadata(wrk, oha, connections)
        self.metadata["placement"] = "ssh" if ssh else "same host as server"

    def _remote(self, payload, timeout):
        source = pathlib.Path(__file__).parent
        payload = {
            **payload,
            "package": {
                name: base64.b64encode((source / name).read_bytes()).decode()
                for name in ("__init__.py", "processes.py", "client.py")
            },
        }
        command = [
            "ssh", "-T", "-o", "BatchMode=yes", "-o", "ServerAliveInterval=5",
            "-o", "ServerAliveCountMax=3", self.ssh,
            shlex.join([self.python, "-u", "-c", BOOTSTRAP]),
        ]
        with tempfile.TemporaryDirectory(prefix="tuki-http-ssh-") as temporary:
            directory = pathlib.Path(temporary)
            child = ManagedProcess(command, directory / "out", directory / "err", input_pipe=True)
            try:
                child.process.stdin.write((json.dumps(payload) + "\n").encode())
                child.process.stdin.flush()
                result = child.wait(timeout + 20)
                if result["exitCode"] != 0:
                    raise RuntimeError((directory / "err").read_text(errors="replace"))
                return json.loads((directory / "out").read_text())
            finally:
                child.stop()

    def run(self, command, directory, timeout):
        if self.ssh:
            result = self._remote({
                "task": "load", "lua": self.lua, "command": command, "timeout": timeout,
            }, timeout)
            (directory / "stdout.txt").write_text(result["stdout"])
            (directory / "stderr.txt").write_text(result["stderr"])
            return result
        script = pathlib.Path(__file__).parents[1] / "http/wrk.lua"
        command = [str(script) if value == "__WRK_SCRIPT__" else value for value in command]
        return run_native(command, directory, timeout)
