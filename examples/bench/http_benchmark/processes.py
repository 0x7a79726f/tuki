"""POSIX process ownership and resource measurements for the HTTP benchmark."""
import ctypes
import os
import pathlib
import platform
import resource
import signal
import subprocess
import threading
import time


class MacUsage(ctypes.Structure):
    _fields_ = [("uuid", ctypes.c_ubyte * 16)] + [
        (name, ctypes.c_uint64)
        for name in (
            "user_time", "system_time", "idle_wakeups", "interrupt_wakeups", "pageins",
            "wired_size", "resident_size", "physical_footprint", "start_time", "exit_time",
        )
    ]


if platform.system() == "Darwin":
    _libproc = ctypes.CDLL("/usr/lib/libproc.dylib", use_errno=True)
    _libproc.proc_pid_rusage.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_void_p]
    _libproc.proc_pid_rusage.restype = ctypes.c_int
else:
    _libproc = None


def snapshot(pid):
    """Read cumulative CPU seconds and current resident bytes without spawning ps."""
    if _libproc is not None:
        usage = MacUsage()
        if _libproc.proc_pid_rusage(pid, 0, ctypes.byref(usage)) != 0:
            return None
        return {
            "cpuSeconds": (usage.user_time + usage.system_time) / 1e9,
            "rssBytes": usage.resident_size,
        }
    try:
        directory = pathlib.Path(f"/proc/{pid}")
        fields = (directory / "stat").read_text().rsplit(") ", 1)[1].split()
        rss = int(fields[21]) * os.sysconf("SC_PAGE_SIZE")
        return {
            "cpuSeconds": (int(fields[11]) + int(fields[12])) / os.sysconf("SC_CLK_TCK"),
            "rssBytes": rss,
        }
    except FileNotFoundError:
        return None


class ManagedProcess:
    def __init__(self, command, stdout, stderr, cwd=None, input_pipe=False):
        self.command = command
        self.stdout_path = pathlib.Path(stdout)
        self.stderr_path = pathlib.Path(stderr)
        self.started = time.monotonic()
        self.result = None
        self.output = self.stdout_path.open("wb")
        self.errors = self.stderr_path.open("wb")
        try:
            self.process = subprocess.Popen(
                command,
                cwd=cwd,
                stdin=subprocess.PIPE if input_pipe else subprocess.DEVNULL,
                stdout=self.output,
                stderr=self.errors,
                start_new_session=True,
            )
        except BaseException:
            self.output.close()
            self.errors.close()
            raise

    @property
    def pid(self):
        return self.process.pid

    def poll(self):
        if self.result is not None:
            return self.result
        pid, status, usage = os.wait4(self.pid, os.WNOHANG)
        if pid == 0:
            return None
        code = os.waitstatus_to_exitcode(status)
        self.process.returncode = code
        elapsed = time.monotonic() - self.started
        self.result = {
            "exitCode": code,
            "wallSeconds": elapsed,
            "cpuSeconds": usage.ru_utime + usage.ru_stime,
            "peakRssBytes": usage.ru_maxrss * (1 if platform.system() == "Darwin" else 1024),
        }
        self.output.close()
        self.errors.close()
        if self.process.stdin is not None:
            self.process.stdin.close()
        return self.result

    def wait(self, timeout):
        deadline = time.monotonic() + timeout
        while self.poll() is None:
            if time.monotonic() >= deadline:
                raise TimeoutError(f"Process did not finish within {timeout}s: {self.command[0]}")
            time.sleep(0.02)
        return self.result

    def stop(self):
        if self.poll() is not None:
            return self.result
        try:
            os.killpg(self.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            return self.wait(3)
        except TimeoutError:
            try:
                os.killpg(self.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            return self.wait(3)


class Monitor:
    def __init__(self, pid, interval=0.25):
        self.pid = pid
        self.interval = interval
        self.samples = []
        self.failure = None
        self.stop_event = threading.Event()
        self.thread = threading.Thread(target=self._run, daemon=True)

    def _sample(self):
        value = snapshot(self.pid)
        if value is not None:
            self.samples.append({"time": time.monotonic(), **value})

    def _run(self):
        try:
            self._sample()
            while not self.stop_event.wait(self.interval):
                self._sample()
        except Exception as error:
            self.failure = str(error)

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *_):
        self.stop_event.set()
        self.thread.join()
        self._sample()

    def summary(self):
        if self.failure:
            raise RuntimeError(f"Resource sampling failed: {self.failure}")
        if len(self.samples) < 2:
            raise RuntimeError("Not enough server resource samples")
        first, last = self.samples[0], self.samples[-1]
        elapsed = last["time"] - first["time"]
        return {
            "wallSeconds": elapsed,
            "cpuSeconds": last["cpuSeconds"] - first["cpuSeconds"],
            "cpuPercent": (last["cpuSeconds"] - first["cpuSeconds"]) / elapsed * 100,
            "meanRssBytes": sum(sample["rssBytes"] for sample in self.samples) / len(self.samples),
            "sampledPeakRssBytes": max(sample["rssBytes"] for sample in self.samples),
            "sampleCount": len(self.samples),
            "intervalSeconds": self.interval,
            "source": "proc_pid_rusage" if _libproc is not None else "/proc/PID/stat",
            "samples": [
                {**sample, "time": sample["time"] - first["time"]} for sample in self.samples
            ],
        }


def descriptor_limit(connections):
    soft, hard = resource.getrlimit(resource.RLIMIT_NOFILE)
    required = 2 * connections + 128
    if soft != resource.RLIM_INFINITY and soft < required:
        raise RuntimeError(f"Open-file limit {soft} is below {required}; raise ulimit -n")
    return {"soft": soft, "hard": hard, "required": required}


def machine():
    details = {}
    if platform.system() == "Darwin":
        for key in ("hw.model", "hw.memsize", "machdep.cpu.brand_string", "hw.physicalcpu"):
            result = subprocess.run(["sysctl", "-n", key], capture_output=True, text=True)
            details[key] = result.stdout.strip() if result.returncode == 0 else None
        version = subprocess.run(["sw_vers"], capture_output=True, text=True, check=True)
        details["osVersion"] = version.stdout.strip()
    elif platform.system() == "Linux":
        details["cpuInfo"] = pathlib.Path("/proc/cpuinfo").read_text()
        details["memoryInfo"] = pathlib.Path("/proc/meminfo").read_text()
    return {
        "system": platform.system(),
        "release": platform.release(),
        "architecture": platform.machine(),
        "logicalCores": os.cpu_count(),
        "loadAverage": list(os.getloadavg()),
        "details": details,
    }
